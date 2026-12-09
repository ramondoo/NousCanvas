// SQLite data access layer: schema, forward migrations and the few queries that
// several layers share. Everything else keeps its SQL in the service that owns
// the domain (documents, versions, uploads, ...).
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './config.js';

export const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));

db.exec(`CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);`);
const cols = db.prepare('PRAGMA table_info(documents)').all();
if (!cols.some((c) => c.name === 'revision')) db.exec('ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');

db.exec(`CREATE TABLE IF NOT EXISTS versions (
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
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_versions_doc_seq ON versions(document_id, seq)');
db.exec('CREATE INDEX IF NOT EXISTS idx_versions_seq ON versions(document_id, seq DESC)');

db.exec(`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  email_verified_at INTEGER
);`);
const userCols = db.prepare('PRAGMA table_info(users)').all();
if (!userCols.some((c) => c.name === 'email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER');
  // Grandfather accounts that existed before email verification was introduced.
  db.exec('UPDATE users SET email_verified = 1, email_verified_at = created_at');
}
// Account roles are derived, not stored: a row is a guest (is_guest=1), an
// admin (is_admin=1), a verified account, or an unverified email registration.
if (!userCols.some((c) => c.name === 'is_admin')) {
  db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
}
// Unverified email registrations expire (default 2 days): the sweep deletes the
// account together with every document it owns. Third-party sign-ins and guests
// never have a value here.
if (!userCols.some((c) => c.name === 'unverified_expires_at')) {
  db.exec('ALTER TABLE users ADD COLUMN unverified_expires_at INTEGER');
  db.exec('UPDATE users SET unverified_expires_at = ? WHERE email_verified = 0',
    [Date.now() + 48 * 3600 * 1000]);
}
// OAuth-created accounts have no usable password; the column also tells
// /api/auth/login to point the visitor at the third-party button instead of
// reporting a generic bad-password error.
if (!userCols.some((c) => c.name === 'password_set')) {
  db.exec('ALTER TABLE users ADD COLUMN password_set INTEGER NOT NULL DEFAULT 1');
}
// Guest sandbox accounts (/try): a real row in `users` so every existing
// permission check keeps working unchanged, flagged with is_guest and an
// expiry. `guest_expires_at` drives both the lazy check on each request and the
// periodic sweep that deletes the sandbox and all of its documents.
if (!userCols.some((c) => c.name === 'is_guest')) {
  db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0');
}
if (!userCols.some((c) => c.name === 'guest_expires_at')) {
  db.exec('ALTER TABLE users ADD COLUMN guest_expires_at INTEGER');
}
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
  PRIMARY KEY (document_id, email)
);`);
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

const docCols = db.prepare('PRAGMA table_info(documents)').all();
if (!docCols.some((c) => c.name === 'owner_id')) db.exec('ALTER TABLE documents ADD COLUMN owner_id TEXT');
if (!docCols.some((c) => c.name === 'title')) db.exec('ALTER TABLE documents ADD COLUMN title TEXT');

// ---- shared document queries --------------------------------------------
/** Current revision counter of a document (0 when it does not exist). */
export function currentRevision(docId) {
  const row = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId || 'shared');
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
