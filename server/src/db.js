// SQLite data access layer: schema and the few queries that several layers
// share. There is no migration layer: the project has not shipped yet, so a
// fresh data directory is always expected. Everything else keeps its SQL in the
// service that owns the domain (documents, snapshots, uploads, ...).
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './config.js';

export const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));

/**
 * Additive column for databases created before the column existed. There is no
 * general migration layer (see the header), but new optional columns can be
 * added in place without losing rows.
 */
function ensureColumn(table, name, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

db.exec(`CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  owner_id TEXT,
  title TEXT
);`);

db.exec(`CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_id TEXT,
  hash TEXT NOT NULL,
  message TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  created_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  doc_json BLOB NOT NULL,
  stats_json TEXT
);`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshots_doc_seq ON snapshots(document_id, seq)');
db.exec('CREATE INDEX IF NOT EXISTS idx_snapshots_seq ON snapshots(document_id, seq DESC)');

// Account roles are derived, not stored: a row is a guest (is_guest=1), an
// admin (is_admin=1), a verified account, or an unverified email registration.
// Unverified registrations carry an expiry; guests carry a sandbox expiry.
db.exec(`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  email_verified_at INTEGER,
  is_admin INTEGER NOT NULL DEFAULT 0,
  unverified_expires_at INTEGER,
  password_set INTEGER NOT NULL DEFAULT 1,
  is_guest INTEGER NOT NULL DEFAULT 0,
  guest_expires_at INTEGER,
  lang TEXT
);`);
ensureColumn('users', 'lang', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_users_guest ON users(is_guest, guest_expires_at)');
// A guest upgrading while email verification is ON cannot take the address yet
// (unverified accounts must not squat someone else's email), so the credentials
// wait here until the confirmation link is clicked.
db.exec(`CREATE TABLE IF NOT EXISTS guest_upgrades (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  username TEXT NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at INTEGER NOT NULL
);`);
// Third-party identities. One `users` row can carry several providers: an email
// registration and a Google sign-in with the same address resolve to a single
// account (requirement: linking must not create duplicates).
db.exec(`CREATE TABLE IF NOT EXISTS oauth_accounts (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_oauth_user ON oauth_accounts(user_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_oauth_email ON oauth_accounts(email)');
// Short-lived CSRF state for the OAuth redirect round-trip. Only the hash is
// stored; the raw value also lives in an HttpOnly cookie for the callback.
db.exec(`CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  redirect_to TEXT,
  expires_at INTEGER NOT NULL
);`);
db.exec(`CREATE TABLE IF NOT EXISTS email_verification_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_email_verify_user ON email_verification_tokens(user_id)');
db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)');
// Expired sessions are swept periodically; without this index every sweep would
// scan the whole table.
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)');
db.exec(`CREATE TABLE IF NOT EXISTS document_members (
  document_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (document_id, user_id)
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_members_user ON document_members(user_id)');
db.exec(`CREATE TABLE IF NOT EXISTS document_invites (
  document_id TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL,
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  token TEXT,
  PRIMARY KEY (document_id, email)
);`);
ensureColumn('document_invites', 'token', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_invite_token ON document_invites(token)');
db.exec(`CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  user_id TEXT,
  created_at INTEGER NOT NULL
);`);
db.exec(`CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  email TEXT,
  doc_id TEXT,
  doc_title TEXT,
  page TEXT,
  user_agent TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);`);

// One row per AI provider attempt. Rate limiting lives in memory only, so this
// table is the single history of AI spend: who asked, which feature, how many
// tokens the provider reported and how long it took. `ok` means "the provider
// returned usable text"; empty replies and upstream errors count as failures.
db.exec(`CREATE TABLE IF NOT EXISTS ai_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  kind TEXT NOT NULL,
  style TEXT,
  model TEXT,
  ok INTEGER NOT NULL,
  status INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  duration_ms INTEGER NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_ai_calls_created ON ai_calls(created_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_ai_calls_user ON ai_calls(user_id, created_at)');

// One row per HTML entry page opened (the admin dashboard's visit counter).
// `visitor_hash` = SHA-256 of the first-party visitor cookie, used for the UV
// (daily unique visitors) count; the raw cookie value never reaches the file.
db.exec(`CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  is_guest INTEGER NOT NULL DEFAULT 0,
  visitor_hash TEXT,
  created_at INTEGER NOT NULL
);`);
// Databases created by an earlier build have no visitor_hash column.
ensureColumn('visits', 'visitor_hash', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_visits_created ON visits(created_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_visits_visitor ON visits(visitor_hash, created_at)');

// ---- shared document queries --------------------------------------------
/** Current revision counter of a document (0 when it does not exist). */
export function currentRevision(docId) {
  if (!docId) return 0;
  const row = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId);
  return row ? row.revision : 0;
}

/** Read the stored JSON projection of a document. */
export function readDocument(docId) {
  const row = db.prepare('SELECT schema_version, content, revision, updated_at FROM documents WHERE id = ?').get(docId);
  if (!row) return { schemaVersion: 1, revision: 0, updatedAt: 0, content: null };
  try {
    return { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at, content: JSON.parse(row.content) };
  } catch {
    return { schemaVersion: 1, revision: row.revision, updatedAt: row.updated_at, content: null };
  }
}
