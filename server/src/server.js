import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { createYDoc, projectYDoc, syncDocToY } from '../../shared/yjs-model.js';
import nodemailer from 'nodemailer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
// Every option is read through env(), which prefers the NOUSCANVAS_* name and
// falls back to the pre-rename MYMIND_* one. That keeps existing deployments
// (config/env, docker-compose, systemd units) working after the rebrand.
function env(name) {
  const next = process.env['NOUSCANVAS_' + name];
  if (next !== undefined) return next;
  return process.env['MYMIND_' + name];
}
// Load local config from <repo>/config/env. Keep this file out of git; only
// config/env.example is committed.
// Precedence: process environment (shell / docker compose) > this file > code
// defaults. loadEnvFile() never overrides a variable that is already set, which
// is exactly the ordering above. NOUSCANVAS_CONFIG_FILE (or the legacy
// MYMIND_CONFIG_FILE) can point at another file (bootstrap setting, read from
// the environment only).
const configFile = env('CONFIG_FILE')
  ? path.resolve(env('CONFIG_FILE'))
  : path.join(rootDir, 'config', 'env');
try {
  process.loadEnvFile(configFile);
} catch (e) {
  // A missing file is normal: everything is optional unless its feature is on.
  // A file that exists but cannot be read or parsed must fail loudly, otherwise
  // the failure looks like "required value missing" and points at the wrong fix.
  if (fs.existsSync(configFile)) {
    console.error('[nouscanvas] cannot load config file: ' + configFile);
    console.error('  cause: ' + (e && e.message ? e.message : e));
    process.exit(1);
  }
}
// hostname / IPv4 / bracketed IPv6, each with an optional port. Shared by the
// config validator and the request-time host checks below.
const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$|^\[[0-9a-f:.]+\](?::\d{1,5})?$|^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$/;

// Validate before touching the filesystem or opening SQLite. A missing required
// value must fail loudly; a missing optional value must only fall back to its
// default, so an empty or partial config never blocks startup by itself.
validateConfig();
const webDir = path.join(rootDir, 'spike');
const dataDir = env('DATA_DIR') ? path.resolve(env('DATA_DIR')) : path.join(rootDir, 'server', 'data');
// An empty (or missing) data directory is expected on first deploy: everything
// below creates itself. Only fail early with a clear hint when it is not writable.
try {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.accessSync(dataDir, fs.constants.W_OK);
} catch (e) {
  console.error('[nouscanvas] data directory is not writable: ' + dataDir);
  console.error('  hint: the container runs as uid 1000 (node). On Linux bind mounts, run:');
  console.error('        mkdir -p <host-dir> && sudo chown -R 1000:1000 <host-dir>');
  console.error('  cause: ' + (e && e.message ? e.message : e));
  process.exit(1);
}
const uploadsDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

// The database file was renamed with the rebrand. Move a legacy mymind.db (plus
// its journal files) to nouscanvas.db once, on first start, so existing data
// keeps working; if the rename fails, keep using the legacy path instead of
// silently starting with an empty database.
const DB_FILE = 'nouscanvas.db';
const LEGACY_DB_FILE = 'mymind.db';
function resolveDbPath(dir) {
  const target = path.join(dir, DB_FILE);
  const legacy = path.join(dir, LEGACY_DB_FILE);
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return target;
  try {
    fs.renameSync(legacy, target);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (fs.existsSync(legacy + suffix)) fs.renameSync(legacy + suffix, target + suffix);
    }
    console.log('[nouscanvas] migrated database: ' + legacy + ' -> ' + target);
    return target;
  } catch (e) {
    console.error('[nouscanvas] could not rename ' + legacy + ', keeping the legacy file name');
    console.error('  cause: ' + (e && e.message ? e.message : e));
    return legacy;
  }
}
const db = new DatabaseSync(resolveDbPath(dataDir));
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

// ---- P4 accounts / documents / sharing ----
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

function currentRevision(docId) {
  const row = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId || 'shared');
  return row ? row.revision : 0;
}
function readDocument(docId) {
  const row = db.prepare('SELECT schema_version, content, revision, updated_at FROM documents WHERE id = ?').get(docId);
  if (!row) return { schemaVersion: 1, revision: 0, updatedAt: 0, content: null };
  try {
    return { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at, content: JSON.parse(row.content) };
  } catch {
    return { schemaVersion: 1, revision: row.revision, updatedAt: row.updated_at, content: null };
  }
}

// ---- auth / permissions helpers ----
function newId(prefix) { return prefix + crypto.randomBytes(12).toString('hex'); }
function normalizeEmail(s) { return String(s || '').trim().toLowerCase(); }
function normalizeUsername(s) { return String(s || '').trim(); }
function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}
function checkPassword(password, salt, expected) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 64);
    const exp = Buffer.from(expected, 'hex');
    return actual.length === exp.length && crypto.timingSafeEqual(actual, exp);
  } catch { return false; }
}
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  });
  return out;
}
const SESSION_COOKIE = 'nouscanvas_session';
const LEGACY_SESSION_COOKIE = 'mymind_session';
function sessionFromCookies(header) {
  const jar = parseCookies(header);
  if (jar[SESSION_COOKIE]) return { token: jar[SESSION_COOKIE], legacy: false };
  if (jar[LEGACY_SESSION_COOKIE]) return { token: jar[LEGACY_SESSION_COOKIE], legacy: true };
  return null;
}
function userFromCookie(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(
    `SELECT u.id, u.email, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
  ).get(tokenHash);
  if (!row || row.expires_at <= Date.now()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return { id: row.id, email: row.email, username: row.username };
}
function currentUser(req) {
  if (req._nouscanvasUser !== undefined) return req._nouscanvasUser;
  const found = sessionFromCookies(req.headers && req.headers.cookie);
  req._nouscanvasUser = found ? userFromCookie(found.token) : null;
  // A session created before the rename still sits in the legacy cookie; keep
  // the token around so requireUser() can move the browser to the new name.
  req._nouscanvasLegacyToken = (found && found.legacy && req._nouscanvasUser) ? found.token : null;
  return req._nouscanvasUser;
}
function cookieSecureSuffix() {
  if (env('COOKIE_SECURE') === '1') return '; Secure';
  if (env('COOKIE_SECURE') === '0') return '';
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}
function sessionCookie(name, token) {
  const value = token ? encodeURIComponent(token) : '';
  const maxAge = token ? (30 * 86400) : 0;
  return name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + cookieSecureSuffix();
}
function setSessionCookie(reply, token) {
  reply.header('Set-Cookie', sessionCookie(SESSION_COOKIE, token));
}
function clearSessionCookie(reply) {
  // Clear both names so a browser that still holds the legacy cookie is logged
  // out as well.
  reply.header('Set-Cookie', [sessionCookie(SESSION_COOKIE, ''), sessionCookie(LEGACY_SESSION_COOKIE, '')]);
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + 30 * 86400 * 1000, now);
  return token;
}
// ---- public URL / host trust ----
// Verification emails and redirects must never embed a host that the caller
// controls: with an unset NOUSCANVAS_PUBLIC_URL, `Host` / `X-Forwarded-Host` would
// otherwise let anyone point the link at their own server and steal the token.
const publicUrl = (() => {
  const raw = String(env('PUBLIC_URL') || '').trim();
  return raw ? raw.replace(/\/+$/, '') : '';
})();
const allowedHosts = (() => {
  const set = new Set();
  const add = (value) => {
    const host = String(value || '').trim().toLowerCase();
    if (host) set.add(host);
  };
  try { if (publicUrl) add(new URL(publicUrl).host); } catch {}
  for (const item of String(env('ALLOWED_HOSTS') || '').split(',')) add(item);
  return set;
})();
// hostname / IPv4 / bracketed IPv6, each with an optional port.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
function hostNameOf(host) {
  const value = String(host || '');
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0];
}
function hostIsLocal(host) {
  const name = hostNameOf(host).toLowerCase();
  if (LOOPBACK_HOSTS.has(name)) return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
}
function requestHost(req) {
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  return HOST_PATTERN.test(raw) ? raw : '';
}
function hostIsTrusted(host) {
  if (!host) return false;
  // An explicit allowlist always wins; without one only loopback is trusted, so
  // a source checkout keeps working while any other host must be opted in via
  // NOUSCANVAS_ALLOWED_HOSTS (or NOUSCANVAS_PUBLIC_URL).
  if (allowedHosts.size) return allowedHosts.has(host);
  return hostIsLocal(host);
}
function untrustedHostError() {
  const err = new Error('public URL is not configured for this host');
  err.code = 'UNTRUSTED_HOST';
  return err;
}
function publicBase(req) {
  if (publicUrl) return publicUrl;
  const host = requestHost(req);
  if (!hostIsTrusted(host)) throw untrustedHostError();
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0].trim().toLowerCase();
  return (protoHeader === 'https' ? 'https' : 'http') + '://' + host;
}
function mailConfigured() {
  return !!(env('SMTP_HOST') && (env('SMTP_FROM') || env('SMTP_USER')));
}
// Email verification is opt-in: off unless NOUSCANVAS_EMAIL_VERIFICATION is truthy.
// When off, registration activates the account and signs the user in directly.
function emailVerificationEnabled() {
  const v = String(env('EMAIL_VERIFICATION') || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}
let mailTransport = null;
function getMailTransport() {
  if (!mailConfigured()) return null;
  if (mailTransport) return mailTransport;
  const port = Number(env('SMTP_PORT') || 587);
  mailTransport = nodemailer.createTransport({
    host: env('SMTP_HOST'),
    port,
    secure: String(env('SMTP_SECURE') || '') === '1' || port === 465,
    auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASS') || '' } : undefined
  });
  return mailTransport;
}
async function sendVerificationEmail(email, username, link) {
  if (!mailConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      const err = new Error('SMTP is not configured'); err.code = 'SMTP_NOT_CONFIGURED'; throw err;
    }
    try {
      const outbox = path.join(dataDir, 'outbox');
      fs.mkdirSync(outbox, { recursive: true });
      fs.writeFileSync(path.join(outbox, 'verify-' + Date.now() + '.txt'), 'to=' + email + '\nlink=' + link + '\n');
    } catch {}
    console.log('[email-verification] ' + email + ' -> ' + link);
    return { sent: false, devUrl: link };
  }
  const from = env('SMTP_FROM') || env('SMTP_USER');
  const text = '你好 ' + username + '，\n\n请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：\n' + link + '\n\n如果不是你注册的，请忽略这封邮件。';
  await getMailTransport().sendMail({
    from,
    to: email,
    subject: 'Nous Canvas 邮箱确认',
    text,
    html: '<p>你好 ' + escapeHtml(username) + '，</p><p>请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>如果不是你注册的，请忽略这封邮件。</p>'
  });
  return { sent: true };
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function createVerificationToken(userId) {
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(userId);
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO email_verification_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + 24 * 3600 * 1000, now);
  return token;
}
function activateUser(user) {
  const now = Date.now();
  db.prepare('UPDATE users SET email_verified = 1, email_verified_at = ? WHERE id = ?').run(now, user.id);
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(user.id);
  acceptPendingInvites(user);
  claimLegacyShared(user.id);
  if (!listDocuments(user.id).length) createDocument(user.id, '我的思维导图');
}
function requireUser(req, reply) {
  const user = currentUser(req);
  if (!user) { reply.code(401).send({ error: 'authentication required' }); return null; }
  // A session created before the rename still lives in the legacy cookie; move
  // the browser over to the new name once instead of logging everyone out.
  if (req._nouscanvasLegacyToken) {
    const token = req._nouscanvasLegacyToken;
    req._nouscanvasLegacyToken = null;
    reply.header('Set-Cookie', [sessionCookie(SESSION_COOKIE, token), sessionCookie(LEGACY_SESSION_COOKIE, '')]);
  }
  return user;
}

// ---- resource limits ----
// Every value below is enforced per request; they exist to stop an authenticated
// account from turning the server into a memory/disk amplifier.
const MAX_DOC_NODES = 10000;
const MAX_DOC_JSON_BYTES = 8 * 1024 * 1024;
const MAX_DOCUMENTS_PER_USER = 200;
const MAX_VERSIONS_PER_DOC = 500;
const MAX_WS_PAYLOAD = 1024 * 1024;
const MAX_YJS_UPDATE_B64 = 1400000;

function isReservedKey(key) {
  const k = String(key);
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

// ---- lightweight in-process rate limiting ----
// The server is a single process (one SQLite writer, one in-memory Y.Doc map),
// so a fixed-window counter in a Map is enough; it is not shared across
// instances. Buckets are swept lazily to keep the map bounded.
const rateBuckets = new Map();
let rateSweepAt = Date.now() + 60000;
function rateLimited(bucket, max, windowMs) {
  const now = Date.now();
  if (now >= rateSweepAt) {
    for (const [key, entry] of rateBuckets) if (entry.reset <= now) rateBuckets.delete(key);
    rateSweepAt = now + 60000;
  }
  let entry = rateBuckets.get(bucket);
  if (!entry || entry.reset <= now) {
    entry = { count: 0, reset: now + windowMs };
    rateBuckets.set(bucket, entry);
  }
  entry.count++;
  if (entry.count > max) {
    return { limited: true, retryAfter: Math.max(1, Math.ceil((entry.reset - now) / 1000)) };
  }
  return { limited: false, retryAfter: 0 };
}
function tooMany(reply, retryAfter) {
  reply.header('Retry-After', String(retryAfter || 60));
  return reply.code(429).send({ error: 'too many requests, please retry later' });
}
function clientIp(req) {
  // req.ip honours Fastify's trustProxy option, so enable NOUSCANVAS_TRUST_PROXY=1
  // when the server sits behind a reverse proxy.
  return String((req && req.ip) || 'unknown');
}
// Applies every login guard at once: per account and per source address.
function loginRateLimited(req, reply, email) {
  const account = rateLimited('login:acct:' + String(email || '').slice(0, 200), 10, 5 * 60 * 1000);
  const byIp = rateLimited('login:ip:' + clientIp(req), 60, 5 * 60 * 1000);
  if (!account.limited && !byIp.limited) return false;
  tooMany(reply, Math.max(account.retryAfter, byIp.retryAfter));
  return true;
}
// AI calls cost money and hit a shared upstream quota, so every account gets a
// fixed budget instead of an unlimited proxy to the configured provider.
function aiRateLimited(reply, user) {
  const limit = rateLimited('ai:' + user.id, 30, 5 * 60 * 1000);
  if (!limit.limited) return false;
  tooMany(reply, limit.retryAfter);
  return true;
}
function docAccessFor(userId, docId) {
  if (!userId || !docId) return null;
  return db.prepare(
    `SELECT d.id, d.title, d.owner_id, d.revision, d.updated_at, m.role
     FROM documents d JOIN document_members m ON m.document_id = d.id
     WHERE d.id = ? AND m.user_id = ?`
  ).get(docId, userId) || null;
}
function requireDoc(req, reply, docId, ownerOnly) {
  const user = requireUser(req, reply);
  if (!user) return null;
  const row = docAccessFor(user.id, docId);
  if (!row) { reply.code(403).send({ error: 'no access to this document' }); return null; }
  if (ownerOnly && row.role !== 'owner') { reply.code(403).send({ error: 'owner only' }); return null; }
  return { user, doc: row, role: row.role };
}
function defaultContent(title) {
  const t = String(title || '新文档').slice(0, 120);
  return { rootId: 'root', nodes: { root: { id: 'root', parentId: null, text: t, children: [], refs: [], collapsed: false, post: '' } } };
}
function createDocument(userId, title) {
  const id = newId('d_');
  const t = String(title || '新文档').trim().slice(0, 120) || '新文档';
  const now = Date.now();
  const content = defaultContent(t);
  db.prepare('INSERT INTO documents (id, schema_version, content, revision, updated_at, owner_id, title) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 1, JSON.stringify(content), 1, now, userId, t);
  db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .run(id, userId, 'owner', now);
  return { id, title: t, revision: 1, updatedAt: now, role: 'owner' };
}
function claimLegacyShared(userId) {
  const row = db.prepare("SELECT id, owner_id, title FROM documents WHERE id = 'shared'").get();
  if (!row || row.owner_id) return false;
  const now = Date.now();
  db.prepare("UPDATE documents SET owner_id = ?, title = COALESCE(title, '我的思维导图') WHERE id = 'shared' AND owner_id IS NULL").run(userId);
  db.prepare("INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES ('shared', ?, 'owner', ?)").run(userId, now);
  return true;
}
function acceptPendingInvites(user) {
  const rows = db.prepare('SELECT document_id, role FROM document_invites WHERE lower(email) = lower(?) AND accepted_at IS NULL').all(user.email);
  const now = Date.now();
  for (const r of rows) {
    db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(r.document_id, user.id, r.role || 'editor', now);
    db.prepare('UPDATE document_invites SET accepted_at = ? WHERE document_id = ? AND lower(email) = lower(?)').run(now, r.document_id, user.email);
  }
}
function ensureLegacyUploadRows() {
  for (const ent of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const exists = db.prepare('SELECT id FROM uploads WHERE id = ?').get(ent.name);
    if (!exists) {
      db.prepare("INSERT OR IGNORE INTO uploads (id, document_id, user_id, created_at) VALUES (?, 'shared', NULL, ?)")
        .run(ent.name, Date.now());
    }
  }
}
ensureLegacyUploadRows();
function rootTitleFromContent(content) {
  try {
    const d = JSON.parse(content || 'null');
    const root = d && d.nodes && d.nodes[d.rootId];
    const text = root && String(root.text == null ? '' : root.text).trim();
    return text ? text.slice(0, 120) : '';
  } catch {
    return '';
  }
}
function listDocuments(userId) {
  const rows = db.prepare(
    `SELECT d.id, COALESCE(d.title, '未命名') AS title, d.content,
            d.owner_id AS ownerId, d.revision, d.updated_at AS updatedAt, m.role
     FROM documents d JOIN document_members m ON m.document_id = d.id
     WHERE m.user_id = ? ORDER BY d.updated_at DESC`
  ).all(userId);
  return rows.map((row) => ({
    id: row.id,
    // The root node is the user-visible document name. db.title is only a
    // fallback for legacy/empty documents.
    title: rootTitleFromContent(row.content) || row.title,
    ownerId: row.ownerId,
    revision: row.revision,
    updatedAt: row.updatedAt,
    role: row.role
  }));
}

function deleteDocumentData(docId) {
  const timer = ydocTimers.get(docId);
  if (timer) { clearTimeout(timer); ydocTimers.delete(docId); }
  const y = ydocs.get(docId);
  if (y) { ydocs.delete(docId); try { y.destroy(); } catch {} }

  const uploads = db.prepare('SELECT id FROM uploads WHERE document_id = ?').all(docId);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM versions WHERE document_id = ?').run(docId);
    db.prepare('DELETE FROM document_invites WHERE document_id = ?').run(docId);
    db.prepare('DELETE FROM document_members WHERE document_id = ?').run(docId);
    db.prepare('DELETE FROM uploads WHERE document_id = ?').run(docId);
    db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  for (const upload of uploads) {
    try { fs.unlinkSync(path.join(uploadsDir, upload.id)); } catch {}
  }

  // Tell clients in the room and close their sockets. Closing avoids a deleted
  // document being resurrected by a late Yjs update from an old tab.
  const room = rooms.get(docId);
  if (room) {
    for (const user of room.values()) {
      for (const socket of user.sockets) {
        try { wsSend(socket, { type: 'doc-deleted', docId }); } catch {}
        try { socket.close(); } catch {}
      }
    }
    rooms.delete(docId);
  }
  return { uploads: uploads.length };
}

// ---- configuration validation ----
// Optional values all have defaults, so leaving them unset never blocks startup.
// Required values are conditional: one only becomes mandatory when the feature
// it belongs to is switched on. Every problem is reported at once, then the
// process exits before the data directory or database is touched.
function isPortNumber(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function validateConfig() {
  const errors = [];
  const aiDisabled = process.env.AI_DISABLED === '1' || env('AI_DISABLED') === '1';

  // Required: AI cannot work without a key, so enabling AI without one is a
  // configuration error rather than a silent downgrade to the local fallback.
  if (!aiDisabled && !String(process.env.AI_API_KEY || '').trim()) {
    errors.push('AI_API_KEY is required while AI is enabled; set AI_API_KEY, ' +
      'or set AI_DISABLED=1 to run without AI');
  }

  // Required: in production the confirmation mail is the only way to activate an
  // account, so SMTP must exist when verification is on. In development the
  // outbox file keeps working without SMTP.
  if (emailVerificationEnabled() && process.env.NODE_ENV === 'production' && !mailConfigured()) {
    errors.push('NOUSCANVAS_SMTP_HOST and (NOUSCANVAS_SMTP_FROM or NOUSCANVAS_SMTP_USER) are required ' +
      'while NOUSCANVAS_EMAIL_VERIFICATION is on in production; configure SMTP, ' +
      'or set NOUSCANVAS_EMAIL_VERIFICATION=0');
  }

  // Optional but validated when present: a typo here would otherwise surface as
  // a confusing runtime failure (or be silently ignored).
  const style = String(process.env.AI_API_STYLE || '').trim().toLowerCase();
  if (style && style !== 'openai' && style !== 'anthropic') {
    errors.push('AI_API_STYLE="' + style + '" is not supported; use "openai" or "anthropic"');
  }
  const baseUrl = String(process.env.AI_BASE_URL || '').trim();
  if (baseUrl) {
    let parsed = null;
    try { parsed = new URL(baseUrl); } catch {}
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      errors.push('AI_BASE_URL="' + baseUrl + '" must be an absolute http:// or https:// URL');
    }
  }
  const port = String(process.env.PORT || '').trim();
  if (port && !isPortNumber(port)) {
    errors.push('PORT="' + port + '" must be an integer between 1 and 65535');
  }
  const smtpPort = String(env('SMTP_PORT') || '').trim();
  if (smtpPort && !isPortNumber(smtpPort)) {
    errors.push('NOUSCANVAS_SMTP_PORT="' + smtpPort + '" must be an integer between 1 and 65535');
  }
  for (const name of ['AI_DISABLED', 'NOUSCANVAS_AI_DISABLED', 'MYMIND_AI_DISABLED',
    'NOUSCANVAS_COOKIE_SECURE', 'MYMIND_COOKIE_SECURE', 'NOUSCANVAS_TRUST_PROXY', 'MYMIND_TRUST_PROXY']) {
    const value = String(process.env[name] || '').trim();
    if (value && value !== '0' && value !== '1') {
      errors.push(name + '="' + value + '" must be 0 or 1');
    }
  }

  // NOUSCANVAS_PUBLIC_URL is what verification mails and redirects are built from.
  // It must be absolute, and in production it (or NOUSCANVAS_ALLOWED_HOSTS) has to
  // be set explicitly once email verification is on: otherwise the link host
  // would come from the caller's Host header.
  const publicUrlRaw = String(env('PUBLIC_URL') || '').trim();
  if (publicUrlRaw) {
    let parsed = null;
    try { parsed = new URL(publicUrlRaw); } catch {}
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      errors.push('NOUSCANVAS_PUBLIC_URL="' + publicUrlRaw + '" must be an absolute http:// or https:// URL');
    }
  }
  const allowedHostsRaw = String(env('ALLOWED_HOSTS') || '').trim();
  if (allowedHostsRaw) {
    for (const entry of allowedHostsRaw.split(',')) {
      const host = entry.trim().toLowerCase();
      if (host && !HOST_PATTERN.test(host)) {
        errors.push('NOUSCANVAS_ALLOWED_HOSTS entry "' + entry.trim() + '" is not a valid host[:port]');
      }
    }
  }
  if (emailVerificationEnabled() && process.env.NODE_ENV === 'production' && !publicUrlRaw && !allowedHostsRaw) {
    errors.push('NOUSCANVAS_PUBLIC_URL (or NOUSCANVAS_ALLOWED_HOSTS) is required while email verification is on ' +
      'in production, so verification links cannot be pointed at an attacker-controlled host');
  }

  if (!errors.length) return;
  console.error('[nouscanvas] configuration error, refusing to start:');
  for (const message of errors) console.error('  - ' + message);
  console.error('  config file: ' + configFile + (fs.existsSync(configFile) ? '' : ' (not found, which is fine)'));
  console.error('  hint: environment variables win over the file; every option, its default and whether it is required are listed in config/env.example');
  process.exit(1);
}

// ---- optional AI API + local fallback ----
// AI_API_STYLE selects which API dialect to speak, not which company serves it:
// the actual backend is whatever AI_BASE_URL points at (DeepSeek, OpenAI,
// Ollama, vLLM, a gateway, a proxy, ...). All three of base URL, model and API
// key are configurable for both styles:
//   openai    -> POST {base}/chat/completions  (OpenAI-compatible APIs)
//   anthropic -> POST {base}/v1/messages       (Anthropic Messages API)
const AI_DISABLED = process.env.AI_DISABLED === '1' || env('AI_DISABLED') === '1';

const AI_API_STYLES = {
  openai: {
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    endpoint: (baseUrl) => baseUrl + '/chat/completions',
    headers: (apiKey) => ({ Authorization: 'Bearer ' + apiKey }),
    payload: ({ model, system, user, maxTokens }) => ({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.2,
      max_tokens: maxTokens
    }),
    readText: (json) => {
      const message = json && json.choices && json.choices[0] && json.choices[0].message;
      return message && typeof message.content === 'string' ? message.content : '';
    }
  },
  anthropic: {
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    // Accept both https://api.anthropic.com and .../v1 as the configured base.
    endpoint: (baseUrl) => (/\/v\d+$/.test(baseUrl) ? baseUrl : baseUrl + '/v1') + '/messages',
    headers: (apiKey) => ({
      'x-api-key': apiKey,
      'anthropic-version': process.env.ANTHROPIC_VERSION || '2023-06-01'
    }),
    payload: ({ model, system, user, maxTokens }) => ({
      model,
      max_tokens: maxTokens,
      temperature: 0.2,
      system,
      messages: [{ role: 'user', content: user }]
    }),
    readText: (json) => (json && Array.isArray(json.content)
      ? json.content.filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text).join('')
      : '')
  }
};

function resolveAiApiStyle() {
  const explicit = String(process.env.AI_API_STYLE || '').trim().toLowerCase();
  // Unknown values are rejected by validateConfig(), so this is only a fallback.
  if (explicit && AI_API_STYLES[explicit]) return explicit;
  const configuredUrl = String(process.env.AI_BASE_URL || '');
  return /anthropic/i.test(configuredUrl) ? 'anthropic' : 'openai';
}

const aiApiStyle = resolveAiApiStyle();
const aiApi = AI_API_STYLES[aiApiStyle];
const aiBaseUrl = (process.env.AI_BASE_URL || aiApi.defaultBaseUrl).replace(/\/+$/, '');
// One key for every backend: vendor-specific key names are intentionally not
// read, so AI_API_KEY is the single source of truth. validateConfig() has
// already rejected "AI enabled but no key", so no fallback warning is needed.
const aiApiKey = AI_DISABLED ? '' : (process.env.AI_API_KEY || '');
const aiModel = process.env.AI_MODEL || aiApi.defaultModel;
const aiTlsInsecure = process.env.AI_TLS_INSECURE === '1' || process.env.AI_TLS_INSECURE === 'true' ||
  (process.env.NODE_ENV !== 'production' && process.env.AI_TLS_INSECURE !== '0');

function postJson(url, payload, timeout, extraHeaders) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (e) { reject(e); return; }
    // http:// is allowed so local OpenAI-compatible servers (Ollama, LM Studio,
    // vLLM, one-api) work without a TLS terminator in front of them.
    const transport = target.protocol === 'http:' ? http : https;
    const body = JSON.stringify(payload);
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      path: target.pathname + target.search,
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }, extraHeaders || {}),
      rejectUnauthorized: !aiTlsInsecure
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('AI http ' + res.statusCode + (data ? ': ' + data.replace(/\s+/g, ' ').slice(0, 200) : '')));
          return;
        }
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeout || 20000, () => req.destroy(new Error('AI timeout')));
    req.write(body);
    req.end();
  });
}

async function askAI(system, user, maxTokens) {
  if (!aiApiKey) return null;
  try {
    const json = await postJson(
      aiApi.endpoint(aiBaseUrl),
      aiApi.payload({ model: aiModel, system, user, maxTokens: maxTokens || 800 }),
      20000,
      aiApi.headers(aiApiKey)
    );
    const text = aiApi.readText(json);
    return text ? String(text) : null;
  } catch (e) {
    console.warn('[nouscanvas] ai request failed (style=' + aiApiStyle + ' model=' + aiModel + '): ' +
      (e && e.message ? e.message : e));
    return null;
  }
}

function validDocContent(content) {
  if (!content || typeof content !== 'object' || typeof content.rootId !== 'string') return false;
  if (content.rootId.length > 200 || isReservedKey(content.rootId)) return false;
  const nodes = content.nodes;
  if (!nodes || typeof nodes !== 'object') return false;
  const ids = Object.keys(nodes);
  if (!ids.length || ids.length > MAX_DOC_NODES) return false;
  if (!Object.prototype.hasOwnProperty.call(nodes, content.rootId)) return false;
  for (const id of ids) {
    // __proto__ / constructor / prototype as node ids would shadow object
    // internals when the map is rebuilt (server projection or browser state).
    if (id.length > 200 || isReservedKey(id)) return false;
    const node = nodes[id];
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  }
  const root = nodes[content.rootId];
  return !!root && typeof root === 'object';
}

function cleanMindmapText(value) {
  return String(value == null ? '' : value)
    .replace(/\r/g, '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/[*_`~]/g, '')
    .trim()
    .slice(0, 120);
}

// ---- CRDT state (one Y.Doc per document) ----
const ydocs = new Map();
const ydocTimers = new Map();

function localDocSummary(content, title) {
  const nodes = content.nodes;
  const root = nodes[content.rootId];
  let count = 0, posts = 0, maxDepth = 0;
  const postNodes = [];
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 20) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id); count++; maxDepth = Math.max(maxDepth, depth);
    if (String(n.post || '').trim()) { posts++; if (postNodes.length < 3) postNodes.push(n); }
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  const rootText = String((root && root.text) || title || '当前文档').trim() || '当前文档';
  const branches = ((root && root.children) || []).map((id) => nodes[id]).filter(Boolean);
  const lines = [];
  lines.push('《' + rootText + '》');
  lines.push('共 ' + count + ' 个节点、' + posts + ' 条帖子，最大层级 ' + (maxDepth + 1) + ' 层。');
  if (branches.length) {
    lines.push('主要分支：');
    branches.slice(0, 8).forEach((n) => {
      const kids = (n.children || []).length;
      lines.push('• ' + (n.text || '未命名') + (kids ? '（' + kids + ' 个子节点）' : ''));
    });
    if (branches.length > 8) lines.push('• …还有 ' + (branches.length - 8) + ' 个分支');
  } else {
    lines.push('当前只有中心主题，可以继续添加子节点展开内容。');
  }
  if (postNodes.length) {
    lines.push('帖子摘录：');
    postNodes.forEach((n) => lines.push('• ' + (n.text || '节点') + '：' + String(n.post || '').trim().replace(/\s+/g, ' ').slice(0, 80)));
  }
  return lines.join('\n');
}

function nodePathText(nodes, nodeId) {
  const parts = [];
  let cur = nodes[nodeId], guard = 0;
  while (cur && guard++ < 200) {
    parts.unshift(String(cur.text || '').trim() || '未命名');
    cur = cur.parentId ? nodes[cur.parentId] : null;
  }
  return parts.join(' › ') || '未命名';
}

function nodeTags(node) {
  const raw = node && (node.tags != null ? node.tags : node.labels);
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function nodeExtras(node) {
  const base = new Set(['id', 'parentId', 'text', 'children', 'refs', 'collapsed', 'post', 'tags', 'labels']);
  const out = [];
  for (const key of Object.keys(node || {})) {
    if (base.has(key) || node[key] == null || node[key] === '') continue;
    out.push('- ' + key + '：' + (typeof node[key] === 'string' ? node[key] : JSON.stringify(node[key])));
  }
  return out;
}

function buildDocumentText(content, title) {
  const nodes = content.nodes;
  const root = nodes[content.rootId];
  const rootText = String((root && root.text) || title || '当前文档').trim() || '当前文档';
  const ids = Object.keys(nodes);
  let posts = 0;
  for (const id of ids) if (String(nodes[id].post || '').trim()) posts++;
  const lines = ['# ' + rootText, '', '> 节点 ' + ids.length + ' 个 · 帖子 ' + posts + ' 条'];
  lines.push('', '## 结构总览', '');
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 30) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id);
    lines.push('  '.repeat(depth) + '- ' + (String(n.text || '').trim() || '未命名'));
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  for (const id of ids) if (!seen.has(id)) {
    lines.push('- ' + (String(nodes[id].text || '').trim() || '未命名') + '（未连接到根节点）');
  }
  lines.push('', '## 节点详情', '');
  ids.forEach((id, index) => {
    const n = nodes[id];
    if (!n) return;
    lines.push('### ' + (index + 1) + '. ' + (String(n.text || '').trim() || '未命名'));
    lines.push('- 路径：' + nodePathText(nodes, id));
    if (n.parentId && nodes[n.parentId]) lines.push('- 父节点：' + (nodes[n.parentId].text || nodes[n.parentId].id));
    const refs = Array.isArray(n.refs) ? n.refs.map((refId) => nodes[refId]).filter(Boolean) : [];
    if (refs.length) lines.push('- 引用：' + refs.map((r) => String(r.text || r.id)).join('、'));
    const tags = nodeTags(n);
    if (tags.length) lines.push('- 标签：' + tags.join('、'));
    lines.push(...nodeExtras(n));
    const post = String(n.post || '').trim();
    if (post) {
      lines.push('- 帖子：');
      post.split('\n').forEach((line) => lines.push('  > ' + line));
    }
    lines.push('');
  });
  lines.push('## 引用关系', '');
  let refCount = 0;
  for (const id of ids) {
    const n = nodes[id];
    for (const refId of (Array.isArray(n.refs) ? n.refs : [])) {
      if (!nodes[refId]) continue;
      refCount++;
      lines.push('- ' + (n.text || n.id) + ' → ' + (nodes[refId].text || refId));
    }
  }
  if (!refCount) lines.push('- 暂无引用');
  return lines.join('\n');
}

function localDocReport(content, title, instruction) {
  const text = buildDocumentText(content, title);
  if (!instruction) return text;
  return text + '\n\n## 本次关注\n\n' + String(instruction).slice(0, 1000);
}

function outlineForAI(content) {
  const nodes = content.nodes;
  const lines = [];
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 5 || lines.length > 180) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id);
    lines.push('  '.repeat(depth) + '- ' + String(n.text || '').replace(/\s+/g, ' ').slice(0, 100));
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  return lines.join('\n').slice(0, 14000);
}

function parseAITree(text) {
  const s = String(text || '');
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const tree = JSON.parse(s.slice(start, end + 1));
    if (!tree || typeof tree !== 'object') return null;
    if (!tree.title && !Array.isArray(tree.children)) return null;
    return tree;
  } catch {
    return null;
  }
}

function normalizeAIDoc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw.document || raw.content || raw;
  if (!validDocContent(d)) return null;
  const src = d.nodes;
  const nodes = {};
  const baseKeys = new Set(['id', 'parentId', 'text', 'children', 'refs', 'collapsed', 'post']);
  for (const key of Object.keys(src)) {
    const n = src[key];
    if (!n || typeof n !== 'object') continue;
    const id = String(n.id || key);
    // Never let an AI answer (which is ultimately prompt-influenced) define a
    // node id or metadata key that shadows object internals.
    if (isReservedKey(id) || id.length > 200) continue;
    nodes[id] = {
      id,
      parentId: n.parentId == null ? null : String(n.parentId),
      text: String(n.text == null ? '' : n.text).slice(0, 120),
      children: Array.isArray(n.children) ? n.children.map(String).filter((x) => x !== id) : [],
      refs: Array.isArray(n.refs) ? n.refs.map(String).filter((x) => x !== id) : [],
      collapsed: !!n.collapsed,
      post: String(n.post == null ? '' : n.post)
    };
    // Keep tags and future node metadata when an AI edit returns them.
    for (const extraKey of Object.keys(n)) {
      if (!baseKeys.has(extraKey) && !isReservedKey(extraKey)) nodes[id][extraKey] = n[extraKey];
    }
  }
  const rootId = String(d.rootId);
  if (!nodes[rootId]) return null;
  for (const id of Object.keys(nodes)) {
    nodes[id].children = nodes[id].children.filter((childId) => !!nodes[childId] && childId !== id);
    nodes[id].refs = nodes[id].refs.filter((refId) => !!nodes[refId] && refId !== id);
    if (nodes[id].parentId && !nodes[nodes[id].parentId]) nodes[id].parentId = null;
  }
  // Drop cycles in parent/children links; references are intentionally allowed
  // to form a DAG and are not traversed here.
  const seen = new Set();
  function visit(id, stack) {
    if (!nodes[id] || seen.has(id) || stack.has(id)) return;
    seen.add(id);
    stack.add(id);
    for (const childId of nodes[id].children) visit(childId, stack);
    stack.delete(id);
  }
  visit(rootId, new Set());
  for (const id of Object.keys(nodes)) {
    if (!seen.has(id)) continue;
    nodes[id].children = nodes[id].children.filter((childId) => seen.has(childId));
  }
  return { rootId, nodes };
}

function ensureYDoc(docId) {
  if (ydocs.has(docId)) return ydocs.get(docId);
  // Important: do NOT hydrate from DB here. Clients may also have hydrated the
  // same JSON; two independent hydrations create conflicting Y.Map entries.
  // The first yjs-sync decides: non-empty client update wins, empty update
  // lets the server hydrate from DB (see the WS sync handler).
  const y = createYDoc(Y, null);
  ydocs.set(docId, y);
  return y;
}

function mindmapDocFromTree(title, tree) {
  const rootTitle = String(title || (tree && tree.title) || 'AI 思维图').trim().slice(0, 120) || 'AI 思维图';
  const nodes = {};
  let seq = 0;
  function add(parentId, text) {
    if (seq >= 400) return null;
    const id = parentId ? 'n' + (++seq) : 'root';
    nodes[id] = { id, parentId: parentId || null, text: String(text || '').trim().slice(0, 120) || '（空）', children: [], refs: [], collapsed: false, post: '' };
    if (parentId && nodes[parentId]) nodes[parentId].children.push(id);
    return id;
  }
  const rootId = add(null, rootTitle);
  function walk(items, parentId, depth) {
    if (!Array.isArray(items) || depth > 8) return;
    for (const item of items) {
      if (seq >= 400) return;
      if (!item) continue;
      const text = typeof item === 'string' ? item : item.text;
      if (!text) continue;
      const id = add(parentId, text);
      if (id && item && Array.isArray(item.children)) walk(item.children, id, depth + 1);
    }
  }
  if (tree && Array.isArray(tree.children)) walk(tree.children, rootId, 1);
  return { rootId, nodes };
}

function localMindmap(text) {
  const original = String(text || '').trim().slice(0, 20000);
  let lines = original.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => s.trim());
  let rootTitle = '文字整理';
  const firstHeading = lines.length ? /^#{1,6}\s+(.+)$/.exec(lines[0]) : null;
  if (firstHeading) {
    rootTitle = cleanMindmapText(firstHeading[1]) || rootTitle;
    lines.shift();
  } else if (lines.length > 1 && !/^([-*+]|\d+[.)])\s+/.test(lines[0])) {
    rootTitle = cleanMindmapText(lines.shift()) || rootTitle;
  }
  const tree = { title: rootTitle, children: [] };
  const stack = [{ level: 0, node: tree }];
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const bullet = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    let level, value;
    if (heading) { level = heading[1].length; value = heading[2]; }
    else if (bullet) { level = 2 + Math.floor(bullet[1].length / 2); value = bullet[3]; }
    else { level = 1; value = line; }
    value = cleanMindmapText(value);
    if (!value) continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const node = { text: value, children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
  }
  if (!tree.children.length) {
    const parts = original.split(/[。！？!?；;\n]+/).map(cleanMindmapText).filter(Boolean);
    const list = (parts.length ? parts : [rootTitle]).slice(0, 40);
    tree.children = list.map((t) => ({ text: t, children: [] }));
  }
  return { title: rootTitle, content: mindmapDocFromTree(rootTitle, tree), source: 'local' };
}

function b64(update) { return Buffer.from(update).toString('base64'); }
function updateHasYState(update) {
  if (!update || !update.length) return false;
  try {
    const decoded = Y.decodeUpdate(update);
    if (decoded.structs && decoded.structs.length) return true;
    return !!(decoded.ds && decoded.ds.clients && decoded.ds.clients.size);
  } catch {
    return update.length > 0;
  }
}
function persistYDoc(docId) {
  const timer = ydocTimers.get(docId);
  if (timer) { clearTimeout(timer); ydocTimers.delete(docId); }
  const content = projectYDoc(ensureYDoc(docId));
  const now = Date.now();
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId);
  // Never overwrite a valid document with an empty projection. This can happen
  // if a client sends a content-less Y.Doc before the server has hydrated the
  // document from SQLite.
  if (!prev || !content.rootId || !content.nodes[content.rootId]) {
    return { revision: prev ? prev.revision : 0, updatedAt: now, content };
  }
  const revision = (prev.revision || 0) + 1;
  db.prepare('UPDATE documents SET schema_version = 1, content = ?, revision = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(content), revision, now, docId);
  broadcastToDoc(docId, { type: 'doc', docId, revision, updatedAt: now, crdt: true });
  return { revision, updatedAt: now, content };
}
function schedulePersistY(docId) {
  if (ydocTimers.has(docId)) return;
  const timer = setTimeout(() => {
    ydocTimers.delete(docId);
    try { persistYDoc(docId); } catch (e) { try { app.log.error(e); } catch {} }
  }, 120);
  ydocTimers.set(docId, timer);
}
function readCurrentDocument(docId) {
  if (!ydocs.has(docId)) {
    const row = readDocument(docId);
    return {
      schemaVersion: row.schemaVersion,
      revision: row.revision,
      updatedAt: row.updatedAt,
      content: row.content && row.content.rootId ? row.content : null
    };
  }
  const y = ydocs.get(docId);
  const content = projectYDoc(y);
  const row = db.prepare('SELECT revision, updated_at FROM documents WHERE id = ?').get(docId);
  return {
    schemaVersion: 1,
    revision: row ? row.revision : 0,
    updatedAt: row ? row.updated_at : 0,
    content: content.rootId ? content : null
  };
}
// Payload shared by GET /api/documents/:docId/content and legacy GET /api/document.
function documentPayload(docId, access, fallbackTitle) {
  return { ...readCurrentDocument(docId), docId, title: access.doc.title || fallbackTitle, role: access.role };
}

function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function computeStats(doc, parent) {
  const nodes = (doc && doc.nodes) || {};
  const ids = Object.keys(nodes);
  let posts = 0;
  for (const id of ids) { const n = nodes[id]; if (n && typeof n.post === 'string' && n.post.trim()) posts++; }
  let added = 0, removed = 0, changed = 0;
  if (parent && parent.nodes) {
    const p = parent.nodes;
    added = ids.filter((id) => !p[id]).length;
    removed = Object.keys(p).filter((id) => !nodes[id]).length;
    for (const id of ids) {
      const a = nodes[id], b = p[id];
      if (!b) continue;
      if (a.text !== b.text || (a.post || '') !== (b.post || '') || a.parentId !== b.parentId ||
        JSON.stringify(a.children || []) !== JSON.stringify(b.children || []) ||
        JSON.stringify(a.refs || []) !== JSON.stringify(b.refs || []) ||
        JSON.stringify(a.tags || []) !== JSON.stringify(b.tags || [])) changed++;
    }
  }
  return { nodes: ids.length, posts, added, removed, changed };
}
function rowMeta(row) {
  let stats = {};
  try { stats = JSON.parse(row.stats_json || '{}'); } catch {}
  return { id: row.id, seq: row.seq, parentId: row.parent_id, hash: row.hash, message: row.message, authorId: row.author_id, authorName: row.author_name, createdAt: row.created_at, revision: row.revision, stats };
}

const trustProxy = env('TRUST_PROXY') === '1';
const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024, trustProxy });

// ---- security headers ----
// The SPA only loads same-origin scripts (no inline <script>, no inline event
// handlers) and Milkdown/KaTeX inject inline styles, hence the style exception.
// `ws:`/`wss:` stay in connect-src because the collaboration socket may be
// reached through a different origin than the HTTP API.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

app.addHook('onSend', async (req, reply, payload) => {
  const headers = reply.getHeaders();
  // Routes that need a stricter policy (uploads) set their own header first.
  if (!headers['content-security-policy']) reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  if (!headers['x-content-type-options']) reply.header('X-Content-Type-Options', 'nosniff');
  if (!headers['x-frame-options']) reply.header('X-Frame-Options', 'DENY');
  if (!headers['referrer-policy']) reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!headers['permissions-policy']) reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!headers['strict-transport-security']) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return payload;
});

// ---- per-document presence ----
const rooms = new Map(); // docId -> Map(key -> {clientId,userId,name,color,selection,sockets})
function roomFor(docId) {
  if (!rooms.has(docId)) rooms.set(docId, new Map());
  return rooms.get(docId);
}
function wsSend(socket, obj) { try { socket.send(JSON.stringify(obj)); } catch {} }
function broadcastToDoc(docId, obj) {
  const s = JSON.stringify(obj);
  const room = rooms.get(docId);
  if (!room) return;
  for (const u of room.values()) for (const sock of u.sockets) { try { sock.send(s); } catch {} }
}
function presencePayload(docId) {
  const room = rooms.get(docId);
  return {
    type: 'presence',
    docId,
    users: room ? [...room.values()].map((u) => ({ clientId: u.clientId, userId: u.userId, name: u.name, color: u.color, selection: u.selection || null })) : []
  };
}
function broadcastPresence(docId) { broadcastToDoc(docId, presencePayload(docId)); }

function applyClientYUpdate(docId, update, connId) {
  const y = ensureYDoc(docId);
  const before = Y.encodeStateVector(y);
  Y.applyUpdate(y, update, 'remote');
  const diff = Y.encodeStateAsUpdate(y, before);
  if (diff.length) {
    schedulePersistY(docId);
    broadcastToDoc(docId, { type: 'yjs-update', docId, update: b64(diff), connId });
  }
  return diff;
}

const wss = new WebSocketServer({
  server: app.server,
  path: '/ws',
  // A Yjs update is normally a few KB; 1 MiB is already generous and stops an
  // authenticated client from buffering 100 MiB frames in memory.
  maxPayload: MAX_WS_PAYLOAD,
  perMessageDeflate: false
});
function wsOriginAllowed(origin, req) {
  let parsed;
  try { parsed = new URL(String(origin)); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.host.toLowerCase();
  if (allowedHosts.size) return allowedHosts.has(host);
  if (hostIsLocal(host)) return true;
  const reqHost = requestHost(req);
  return !!reqHost && reqHost === host;
}
wss.on('connection', (socket, req) => {
  const origin = req.headers && req.headers.origin;
  // Browsers always send Origin for WebSockets, so requiring it to match the
  // site defeats cross-site WebSocket hijacking even if the cookie policy
  // changes. Non-browser clients (smoke tests, sync tools) send no Origin.
  if (origin && !wsOriginAllowed(origin, req)) {
    try { socket.close(4403, 'origin not allowed'); } catch {}
    return;
  }
  const wsSession = sessionFromCookies(req.headers && req.headers.cookie);
  const user = wsSession ? userFromCookie(wsSession.token) : null;
  if (!user) { try { socket.close(4401, 'authentication required'); } catch {} return; }
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });
  let cid = null, roomKey = null, currentDoc = null;
  const connId = 'k' + Math.random().toString(36).slice(2, 10);
  function leaveRoom() {
    if (!currentDoc || !roomKey) return;
    const room = rooms.get(currentDoc);
    if (!room) return;
    const u = room.get(roomKey);
    if (u) {
      u.sockets.delete(socket);
      if (u.sockets.size === 0) room.delete(roomKey);
      if (room.size === 0) rooms.delete(currentDoc);
    }
    broadcastPresence(currentDoc);
    currentDoc = null; roomKey = null;
  }
  socket.on('message', (raw) => {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.type === 'join') {
      const docId = String(msg.docId || '');
      const access = docAccessFor(user.id, docId);
      if (!access) { wsSend(socket, { type: 'error', error: 'no access to this document' }); try { socket.close(4403, 'forbidden'); } catch {} return; }
      if (currentDoc && currentDoc !== docId) leaveRoom();
      currentDoc = docId;
      cid = String(msg.clientId || '').slice(0, 64) || ('c' + Math.random().toString(36).slice(2));
      roomKey = user.id + ':' + cid;
      const room = roomFor(docId);
      const existing = room.get(roomKey);
      // Only a hex colour is accepted: the value is rebroadcast and applied to
      // CSS in every member's browser, so arbitrary strings must not pass.
      const rawColor = String(msg.color || '');
      const color = /^#[0-9a-f]{3,8}$/i.test(rawColor) ? rawColor.toLowerCase() : '#2563eb';
      if (existing) { existing.sockets.add(socket); existing.name = user.username; existing.color = color; }
      else room.set(roomKey, { clientId: cid, userId: user.id, name: user.username, color, selection: null, sockets: new Set([socket]) });
      wsSend(socket, { type: 'welcome', clientId: cid, connId, docId, role: access.role, user: { id: user.id, username: user.username, email: user.email }, revision: currentRevision(docId) });
      broadcastPresence(docId);
    } else if (msg.type === 'presence' && currentDoc && roomKey) {
      const room = rooms.get(currentDoc);
      const u = room && room.get(roomKey);
      if (u) {
        const sel = msg.selection;
        u.selection = (sel && sel.nodeId) ? { nodeId: String(sel.nodeId).slice(0, 120), text: String(sel.text || '').slice(0, 80) } : null;
        broadcastPresence(currentDoc);
      }
    } else if ((msg.type === 'yjs-sync' || msg.type === 'yjs-update') && currentDoc) {
      let update;
      const rawUpdate = typeof msg.update === 'string' ? msg.update : '';
      if (rawUpdate.length > MAX_YJS_UPDATE_B64) {
        wsSend(socket, { type: 'error', error: 'update too large' });
        try { socket.close(1009, 'update too large'); } catch {}
        return;
      }
      try { update = Buffer.from(rawUpdate, 'base64'); } catch { return; }
      try {
        // First sync with no local CRDT state: hydrate the server from SQLite.
        // Note: an empty Y.Doc encodes to a non-empty 2-byte update, so inspect
        // the decoded update rather than only checking update.length.
        if (!ydocs.has(currentDoc) && !updateHasYState(update)) {
          const row = readDocument(currentDoc);
          if (row.content && row.content.rootId) ydocs.set(currentDoc, createYDoc(Y, row.content));
        }
        if (update.length) applyClientYUpdate(currentDoc, update, connId);
        const y = ensureYDoc(currentDoc);
        if (msg.type === 'yjs-sync') {
          wsSend(socket, { type: 'yjs-state', docId: currentDoc, update: b64(Y.encodeStateAsUpdate(y)), revision: currentRevision(currentDoc) });
        }
        if (msg.seq != null) wsSend(socket, { type: 'yjs-ack', docId: currentDoc, seq: msg.seq });
      } catch (e) {
        try { app.log.error(e); } catch {}
      }
    }
  });
  socket.on('close', leaveRoom);
  socket.on('error', () => {});
});

// Drop sockets that stopped answering pings so a half-open connection cannot
// keep a presence entry (and its buffers) alive forever.
const wsHeartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) { try { client.terminate(); } catch {} continue; }
    client.isAlive = false;
    try { client.ping(); } catch {}
  }
}, 30000);
if (typeof wsHeartbeat.unref === 'function') wsHeartbeat.unref();
wss.on('close', () => clearInterval(wsHeartbeat));

function saveDocumentContent(docId, content, schemaVersion, clientId, connId) {
  const now = Date.now();
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId);
  const revision = (prev ? prev.revision : 0) + 1;
  db.prepare('UPDATE documents SET schema_version = ?, content = ?, revision = ?, updated_at = ? WHERE id = ?')
    .run(Number(schemaVersion) || 1, JSON.stringify(content), revision, now, docId);
  const y = ensureYDoc(docId);
  const yBefore = Y.encodeStateVector(y);
  syncDocToY(Y, y, content, 'legacy');
  const yDiff = Y.encodeStateAsUpdate(y, yBefore);
  if (yDiff.length) broadcastToDoc(docId, { type: 'yjs-update', docId, update: b64(yDiff), connId: connId || '' });
  broadcastToDoc(docId, { type: 'doc', docId, revision, updatedAt: now, clientId: clientId || '', connId: connId || '' });
  return { ok: true, revision, updatedAt: now };
}
// Shared body for PUT /api/documents/:docId/content and legacy PUT /api/document.
function putDocumentContent(req, reply, docId) {
  const body = req.body || {};
  const content = body.content;
  if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
  let json;
  try { json = JSON.stringify(content); } catch { return reply.code(400).send({ error: 'invalid document' }); }
  if (json.length > MAX_DOC_JSON_BYTES) return reply.code(413).send({ error: 'document too large' });
  return saveDocumentContent(docId, content, body.schemaVersion, req.headers['x-client-id'], req.headers['x-conn-id']);
}
// Uploads are accepted as data URLs, so the declared MIME type is attacker
// controlled: verify the bytes really are the image they claim to be. SVG is
// text and cannot be sniffed, so it gets a conservative shape check plus a
// sandboxed CSP when it is served back (see GET /uploads/:file).
function sniffRasterImage(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}
function looksLikeSafeSvg(text) {
  const s = String(text || '');
  if (!/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(s)) return false;
  if (/<script[\s>]/i.test(s)) return false;
  if (/<foreignObject[\s>]/i.test(s)) return false;
  if (/\son[a-z]+\s*=/i.test(s)) return false;
  if (/(?:xlink:)?href\s*=\s*["']\s*(?:javascript|data):/i.test(s)) return false;
  if (/<!ENTITY|<!DOCTYPE/i.test(s)) return false;
  return true;
}
function storeUpload(docId, userId, body) {
  const m = /^data:(image\/(png|jpeg|jpg|gif|webp|svg\+xml));base64,(.+)$/.exec(String((body && body.dataUrl) || ''));
  if (!m) return { error: 'invalid image dataUrl', status: 400 };
  const subtype = m[2];
  const ext = subtype === 'jpeg' ? 'jpg' : (subtype === 'svg+xml' ? 'svg' : subtype);
  let buf;
  try { buf = Buffer.from(m[3], 'base64'); } catch { return { error: 'bad base64', status: 400 }; }
  if (buf.length > 10 * 1024 * 1024) return { error: 'image too large (max 10MB)', status: 413 };
  if (ext === 'svg') {
    if (!looksLikeSafeSvg(buf.toString('utf8'))) {
      return { error: 'unsupported or unsafe SVG', status: 400 };
    }
  } else if (sniffRasterImage(buf) !== ext) {
    return { error: 'file content does not match the declared image type', status: 400 };
  }
  const id = 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + ext;
  fs.writeFileSync(path.join(uploadsDir, id), buf);
  db.prepare('INSERT INTO uploads (id, document_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(id, docId, userId, Date.now());
  return { url: '/uploads/' + id, id };
}
// Shared response for the per-document and legacy upload endpoints.
function uploadResponse(reply, docId, user, body) {
  const r = storeUpload(docId, user.id, body);
  if (r.error) return reply.code(r.status).send({ error: r.error });
  return { url: r.url, id: r.id };
}
app.get('/api/health', async () => ({ ok: true, emailVerification: emailVerificationEnabled() }));

// ---- auth ----
app.post('/api/auth/register', async (req, reply) => {
  const body = req.body || {};
  const email = normalizeEmail(body.email);
  const username = normalizeUsername(body.username);
  const password = String(body.password || '');
  const passwordConfirm = String(body.passwordConfirm || '');
  const verify = emailVerificationEnabled();
  const registerLimit = rateLimited('register:ip:' + clientIp(req), 20, 60 * 60 * 1000);
  if (registerLimit.limited) return tooMany(reply, registerLimit.retryAfter);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
  if (username.length < 2 || username.length > 32) return reply.code(400).send({ error: 'username must be 2-32 chars' });
  if (password.length < 8 || password.length > 200) return reply.code(400).send({ error: 'password must be 8-200 chars' });
  if (password !== passwordConfirm) return reply.code(400).send({ error: 'passwords do not match' });
  if (verify && !mailConfigured() && process.env.NODE_ENV === 'production') {
    return reply.code(503).send({ error: 'email service is not configured' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE email = ? OR username = ?').get(email, username);
  if (existing) {
    // With verification on, answer exactly like a fresh registration so the
    // endpoint cannot be used to probe which addresses are already registered.
    if (verify) return { ok: true, verification_required: true, email, message: 'verification email sent' };
    return reply.code(409).send({ error: 'email or username already registered' });
  }
  const id = newId('u_');
  const pw = makePassword(password);
  const now = Date.now();
  try {
    db.prepare('INSERT INTO users (id, email, username, password_hash, password_salt, created_at, email_verified, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, email, username, pw.hash, pw.salt, now, verify ? 0 : 1, verify ? null : now);
  } catch (e) {
    if (verify) return { ok: true, verification_required: true, email, message: 'verification email sent' };
    return reply.code(409).send({ error: 'email or username already registered' });
  }
  if (!verify) {
    // Verification is disabled: activate immediately (pending invites, legacy
    // shared claim, starter document) and start the session right away.
    activateUser({ id, email, username });
    const user = { id, email, username };
    setSessionCookie(reply, createSession(id));
    return { ok: true, verification_required: false, email, user, documents: listDocuments(id) };
  }
  const token = createVerificationToken(id);
  let link;
  try {
    link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
  } catch (e) {
    if (e && e.code === 'UNTRUSTED_HOST') {
      req.log.warn('refusing to build a verification link for an untrusted host; set NOUSCANVAS_PUBLIC_URL or NOUSCANVAS_ALLOWED_HOSTS');
      return reply.code(500).send({ error: 'server public URL is not configured' });
    }
    throw e;
  }
  let delivery;
  try {
    delivery = await sendVerificationEmail(email, username, link);
  } catch (e) {
    req.log.error(e);
    return reply.code(500).send({ error: 'failed to send verification email' });
  }
  const out = { ok: true, verification_required: true, email, message: 'verification email sent' };
  if (delivery.devUrl) out.devVerificationUrl = delivery.devUrl;
  return out;
});

app.post('/api/auth/login', async (req, reply) => {
  const body = req.body || {};
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');
  if (loginRateLimited(req, reply, email)) return;
  const row = db.prepare('SELECT id, email, username, password_hash, password_salt, email_verified FROM users WHERE email = ?').get(email);
  if (!row || !checkPassword(password, row.password_salt, row.password_hash)) {
    return reply.code(401).send({ error: 'invalid email or password' });
  }
  if (!row.email_verified) {
    if (emailVerificationEnabled()) {
      return reply.code(403).send({ error: 'email is not verified', code: 'email_not_verified' });
    }
    // Verification is off: activate legacy unverified accounts on first login.
    activateUser({ id: row.id, email: row.email, username: row.username });
  }
  const user = { id: row.id, email: row.email, username: row.username };
  acceptPendingInvites(user);
  const token = createSession(user.id);
  setSessionCookie(reply, token);
  return { user, documents: listDocuments(user.id) };
});

app.get('/api/auth/me', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  return { user, documents: listDocuments(user.id) };
});

app.post('/api/auth/logout', async (req, reply) => {
  const jar = parseCookies(req.headers && req.headers.cookie);
  for (const token of [jar[SESSION_COOKIE], jar[LEGACY_SESSION_COOKIE]]) {
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }
  clearSessionCookie(reply);
  return { ok: true };
});

app.get('/api/auth/verify-email', async (req, reply) => {
  const token = String(req.query.token || '');
  let base = '';
  try {
    base = publicBase(req);
  } catch (e) {
    // Fall back to a relative redirect instead of trusting the request host.
    if (!e || e.code !== 'UNTRUSTED_HOST') throw e;
  }
  if (!token) return reply.redirect(base + '/?verify=invalid');
  const row = db.prepare(
    `SELECT u.id, u.email, u.username, u.email_verified, t.expires_at
     FROM email_verification_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ?`
  ).get(hashToken(token));
  if (!row || row.expires_at <= Date.now()) {
    if (row) db.prepare('DELETE FROM email_verification_tokens WHERE token_hash = ?').run(hashToken(token));
    return reply.redirect(base + '/?verify=invalid');
  }
  // The token is single use even when the account is already verified.
  db.prepare('DELETE FROM email_verification_tokens WHERE token_hash = ?').run(hashToken(token));
  if (!row.email_verified) activateUser({ id: row.id, email: row.email, username: row.username });
  return reply.redirect(base + '/?verified=1&email=' + encodeURIComponent(row.email));
});

app.post('/api/auth/resend-verification', async (req, reply) => {
  const email = normalizeEmail(req.body && req.body.email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
  if (!emailVerificationEnabled()) {
    return { ok: true, message: 'email verification is disabled' };
  }
  const byEmail = rateLimited('resend:acct:' + email.slice(0, 200), 3, 15 * 60 * 1000);
  const byIp = rateLimited('resend:ip:' + clientIp(req), 10, 60 * 60 * 1000);
  if (byEmail.limited || byIp.limited) return tooMany(reply, Math.max(byEmail.retryAfter, byIp.retryAfter));
  if (!mailConfigured() && process.env.NODE_ENV === 'production') {
    return reply.code(503).send({ error: 'email service is not configured' });
  }
  const row = db.prepare('SELECT id, email, username, email_verified FROM users WHERE email = ?').get(email);
  let devUrl;
  if (row && !row.email_verified) {
    const token = createVerificationToken(row.id);
    let link;
    try {
      link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
    } catch (e) {
      if (e && e.code === 'UNTRUSTED_HOST') {
        req.log.warn('refusing to build a verification link for an untrusted host; set NOUSCANVAS_PUBLIC_URL or NOUSCANVAS_ALLOWED_HOSTS');
        return reply.code(500).send({ error: 'server public URL is not configured' });
      }
      throw e;
    }
    try {
      const delivery = await sendVerificationEmail(row.email, row.username, link);
      if (delivery.devUrl) devUrl = delivery.devUrl;
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'failed to send verification email' });
    }
  }
  const out = { ok: true, message: 'if the account exists and is unverified, a new email has been sent' };
  if (devUrl) out.devVerificationUrl = devUrl;
  return out;
});

// ---- documents ----
app.get('/api/documents', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  return { documents: listDocuments(user.id) };
});

app.post('/api/documents', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  const owned = db.prepare(
    "SELECT count(*) AS c FROM documents d JOIN document_members m ON m.document_id = d.id WHERE m.user_id = ? AND m.role = 'owner'"
  ).get(user.id);
  if (owned && owned.c >= MAX_DOCUMENTS_PER_USER) {
    return reply.code(409).send({ error: 'document limit reached (max ' + MAX_DOCUMENTS_PER_USER + ')' });
  }
  const title = String((req.body && req.body.title) || '').trim().slice(0, 120) || '新文档';
  return { document: createDocument(user.id, title), documents: listDocuments(user.id) };
});

app.patch('/api/documents/:docId', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId, true);
  if (!access) return;
  const title = String((req.body && req.body.title) || '').trim().slice(0, 120);
  if (!title) return reply.code(400).send({ error: 'title required' });
  db.prepare('UPDATE documents SET title = ? WHERE id = ?').run(title, docId);
  return { ok: true, id: docId, title };
});

app.delete('/api/documents/:docId', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId, true);
  if (!access) return;
  deleteDocumentData(docId);
  return { ok: true, id: docId, documents: listDocuments(access.user.id) };
});

app.post('/api/feedback', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  const body = req.body || {};
  const message = String(body.message || '').trim().slice(0, 4000);
  if (message.length < 2) return reply.code(400).send({ error: 'feedback message required' });
  const id = newId('fb_');
  const docId = String(body.docId || '').slice(0, 120);
  const docTitle = String(body.docTitle || '').slice(0, 200);
  const page = String(body.page || '').slice(0, 500);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 400);
  db.prepare(
    'INSERT INTO feedback (id, user_id, email, doc_id, doc_title, page, user_agent, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, user.id, user.email, docId, docTitle, page, userAgent, message, Date.now());
  return { ok: true, id };
});

app.post('/api/ai/summary', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  if (aiRateLimited(reply, user)) return;
  const body = req.body || {};
  const content = body.content;
  if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
  const title = String(body.title || '').slice(0, 120);
  const outline = outlineForAI(content);
  const ai = await askAI(
    '你是 Nous Canvas 的中文文档总结助手。只输出简洁、准确的中文总结，不要编造文档中没有的内容，不要输出 Markdown 代码块。',
    '请总结这份思维导图文档。标题：' + (title || '未命名') + '\n\n文档大纲：\n' + outline,
    700
  );
  const summary = (ai && ai.trim()) ? ai.trim() : localDocSummary(content, title);
  return { summary, source: ai && ai.trim() ? 'ai' : 'local' };
});

app.post('/api/ai/report', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  if (aiRateLimited(reply, user)) return;
  const body = req.body || {};
  const content = body.content;
  if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
  const title = String(body.title || '').slice(0, 120);
  const instruction = String(body.instruction || '').trim().slice(0, 4000);
  const fullDocumentText = buildDocumentText(content, title);
  const promptText = fullDocumentText.slice(0, 120000);
  const ai = await askAI(
    '你是 Nous Canvas 的中文思维导图报告助手。输入是从导图展开的完整文本，包含结构、节点详情、帖子全文、引用、标签和扩展字段。' +
    '请把这些原本镶嵌在图中的全部信息转化为结构清晰的 Markdown 报告；不要遗漏帖子、标签、引用和重要分支；只基于输入内容，不编造。' +
    '使用标题、列表、引用等 Markdown；不要输出代码块包裹整份报告。',
    '标题：' + (title || '未命名') + '\n用户关注点：' + (instruction || '无，按默认结构完整整理') +
      '\n\n导图完整文本：\n' + promptText,
    1800
  );
  const report = (ai && ai.trim())
    ? ai.trim() + '\n\n---\n\n## 附录：图中完整信息\n\n' + fullDocumentText
    : localDocReport(content, title, instruction);
  return { report, source: ai && ai.trim() ? 'ai' : 'local' };
});

app.post('/api/ai/mindmap', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  if (aiRateLimited(reply, user)) return;
  const body = req.body || {};
  const text = String(body.text || '').trim().slice(0, 20000);
  if (text.length < 2) return reply.code(400).send({ error: 'text required' });
  const ai = await askAI(
    '你是中文思维导图整理助手。把用户输入整理成树形结构，只输出严格 JSON，不要解释，不要 Markdown 代码块。格式：{"title":"中心主题","children":[{"text":"分支","children":[{"text":"子分支","children":[]}]}]}。',
    '请整理以下文字：\n' + text,
    1600
  );
  const tree = parseAITree(ai);
  if (tree) {
    const content = mindmapDocFromTree(tree.title, tree);
    if (validDocContent(content)) {
      return { title: String(tree.title || 'AI 思维图').trim().slice(0, 120) || 'AI 思维图', content, source: 'ai' };
    }
  }
  return localMindmap(text);
});

app.post('/api/ai/edit', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  if (aiRateLimited(reply, user)) return;
  const body = req.body || {};
  const content = body.content;
  const instruction = String(body.instruction || '').trim().slice(0, 12000);
  if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
  if (instruction.length < 2) return reply.code(400).send({ error: 'instruction required' });
  if (!aiApiKey) return reply.code(503).send({ error: 'AI is not configured' });
  const source = JSON.stringify(content);
  if (source.length > 120000) return reply.code(413).send({ error: 'document too large for AI edit' });
  const ai = await askAI(
    '你是思维导图编辑助手。根据用户指令直接修改当前文档。只输出修改后的完整文档 JSON，不要解释，不要 Markdown 代码块。' +
    '必须保持 {"rootId":"...","nodes":{...}} 结构；每个节点包含 id、parentId、text、children、refs、collapsed、post。' +
    '规则：保留未被要求修改的节点 id、parentId 和内容；新增节点使用唯一 id；删除节点时同步从父节点 children 中移除；' +
    '引用写入 refs 数组且只能引用已有节点；帖子内容写入 post 字符串；children 必须与 parentId 对应；不要丢失原有帖子。',
    '当前文档标题：' + (String(body.title || '').slice(0, 120) || '未命名') + '\n当前文档 JSON：\n' + source +
      '\n\n用户修改要求：\n' + instruction,
    5000
  );
  const next = ai ? normalizeAIDoc(parseAITree(ai) || (function () {
    const s = String(ai || '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  })()) : null;
  if (!next) return reply.code(502).send({ error: 'AI returned an invalid document' });
  return { content: next, source: 'ai' };
});

app.get('/api/documents/:docId/content', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  return documentPayload(docId, access, '未命名');
});

app.put('/api/documents/:docId/content', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  return putDocumentContent(req, reply, docId);
});

app.get('/api/documents/:docId/members', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  const members = db.prepare(
    `SELECT u.id, u.email, u.username, m.role, m.created_at AS createdAt
     FROM document_members m JOIN users u ON u.id = m.user_id
     WHERE m.document_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, u.username`
  ).all(docId);
  const invites = db.prepare(
    'SELECT email, role, created_at AS createdAt FROM document_invites WHERE document_id = ? AND accepted_at IS NULL ORDER BY created_at DESC'
  ).all(docId);
  // Only the owner may see member addresses; editors see names and roles.
  const isOwner = access.role === 'owner';
  return {
    members: members.map((m) => ({ ...m, email: isOwner ? m.email : null })),
    invites: isOwner ? invites : [],
    role: access.role
  };
});

app.post('/api/documents/:docId/invites', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId, true);
  if (!access) return;
  const email = normalizeEmail(req.body && req.body.email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
  if (email === access.user.email.toLowerCase()) return reply.code(400).send({ error: 'cannot invite yourself' });
  const user = db.prepare('SELECT id, email, username FROM users WHERE email = ?').get(email);
  if (user) {
    const already = db.prepare('SELECT 1 FROM document_members WHERE document_id = ? AND user_id = ?').get(docId, user.id);
    if (already) return reply.code(409).send({ error: 'already a member' });
    db.prepare("INSERT INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(docId, user.id, Date.now());
    return { ok: true, status: 'added', member: { id: user.id, email: user.email, username: user.username, role: 'editor' } };
  }
  db.prepare(
    `INSERT INTO document_invites (document_id, email, role, invited_by, created_at, accepted_at)
     VALUES (?, ?, 'editor', ?, ?, NULL)
     ON CONFLICT(document_id, email) DO UPDATE SET role = 'editor', invited_by = excluded.invited_by, created_at = excluded.created_at, accepted_at = NULL`
  ).run(docId, email, access.user.id, Date.now());
  return { ok: true, status: 'invited', email };
});

app.post('/api/documents/:docId/upload', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  return uploadResponse(reply, docId, access.user, req.body);
});

// Legacy upload endpoint for old clients: requires access to shared.
app.post('/api/upload', async (req, reply) => {
  const access = requireDoc(req, reply, 'shared');
  if (!access) return;
  return uploadResponse(reply, 'shared', access.user, req.body);
});

app.get('/uploads/:file', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  const file = path.basename(String(req.params.file || ''));
  const full = path.join(uploadsDir, file);
  if (!file || !fs.existsSync(full)) return reply.code(404).send({ error: 'not found' });
  const upload = db.prepare('SELECT document_id FROM uploads WHERE id = ?').get(file);
  if (!upload) return reply.code(404).send({ error: 'not found' });
  if (!docAccessFor(user.id, upload.document_id)) return reply.code(403).send({ error: 'no access to this image' });
  const ext = path.extname(file).toLowerCase();
  const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
  reply.type(types[ext] || 'application/octet-stream');
  if (ext === '.svg') {
    // An SVG is a document: on direct navigation it would run script in this
    // origin. A sandboxing CSP neutralises that while <img src> still renders it.
    reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    reply.header('Content-Disposition', 'inline; filename="' + file.replace(/[^\w.-]/g, '_') + '"');
  }
  return reply.send(fs.createReadStream(full));
});

// Legacy single-document endpoints (requires access to shared).
app.get('/api/document', async (req, reply) => {
  const access = requireDoc(req, reply, 'shared');
  if (!access) return;
  return documentPayload('shared', access, '我的思维导图');
});

app.put('/api/document', async (req, reply) => {
  const access = requireDoc(req, reply, 'shared');
  if (!access) return;
  return putDocumentContent(req, reply, 'shared');
});

// ---- version history (P1: commit/list/detail; no restore/export) ----
app.post('/api/documents/:docId/versions', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  const current = readCurrentDocument(docId);
  const doc = { ...current, content: current.content };
  if (!doc.content || typeof doc.content.rootId !== 'string' || !doc.content.nodes) {
    return reply.code(404).send({ error: 'document not found' });
  }
  const body = req.body || {};
  const message = String(body.message || '').trim();
  if (!message || message.length > 200) return reply.code(400).send({ error: 'message required (<=200 chars)' });
  const authorId = access.user.id;
  const authorName = access.user.username;
  const now = Date.now();
  let out;
  try {
    db.exec('BEGIN IMMEDIATE');
    const prev = db.prepare('SELECT id, seq, doc_json FROM versions WHERE document_id = ? ORDER BY seq DESC LIMIT 1').get(docId);
    const seq = (prev ? prev.seq : 0) + 1;
    if (seq > MAX_VERSIONS_PER_DOC) {
      db.exec('ROLLBACK');
      return reply.code(409).send({ error: 'version limit reached (max ' + MAX_VERSIONS_PER_DOC + ')' });
    }
    const parentId = prev ? prev.id : null;
    let parentDoc = null;
    if (prev) {
      try { parentDoc = JSON.parse(zlib.gunzipSync(prev.doc_json).toString('utf8')); } catch {}
    }
    const content = doc.content;
    const hash = sha256(stableStringify(content)).slice(0, 12);
    const id = 'v_' + seq + '_' + hash.slice(0, 8);
    const stats = computeStats(content, parentDoc);
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(content)));
    db.prepare(
      `INSERT INTO versions (id, document_id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, doc_json, stats_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, docId, seq, parentId, hash, message, authorId, authorName, now, doc.revision, gz, JSON.stringify(stats));
    db.exec('COMMIT');
    out = { id, seq, parentId, hash, message, authorId, authorName, createdAt: now, revision: doc.revision, stats };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    req.log.error(e);
    return reply.code(500).send({ error: 'commit failed' });
  }
  broadcastToDoc(docId, { type: 'version', docId, ...out });
  return out;
});

app.get('/api/documents/:docId/versions', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const before = Number(req.query.before) || 0;
  const rows = before
    ? db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM versions WHERE document_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(docId, before, limit)
    : db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM versions WHERE document_id = ? ORDER BY seq DESC LIMIT ?').all(docId, limit);
  return { versions: rows.map(rowMeta) };
});

app.get('/api/documents/:docId/versions/:id', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId);
  if (!access) return;
  const id = String(req.params.id || '');
  const row = db.prepare('SELECT * FROM versions WHERE document_id = ? AND id = ?').get(docId, id);
  if (!row) return reply.code(404).send({ error: 'version not found' });
  let doc = null;
  try { doc = JSON.parse(zlib.gunzipSync(row.doc_json).toString('utf8')); } catch {}
  return { ...rowMeta(row), doc };
});

// The web root is the repository's spike/ directory. A source checkout also
// contains test harness files there; they are not part of the app and must not
// be downloadable. (The Docker image already excludes them.)
for (const blocked of ['/tests', '/tests/*', '/run-tests.sh', '/README.md']) {
  app.get(blocked, async (req, reply) => reply.code(404).send({ error: 'not found' }));
}
await app.register(fastifyStatic, { root: webDir, prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return reply.sendFile('index.html');
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: '0.0.0.0' });
console.log('Nous Canvas server on http://localhost:' + port);
