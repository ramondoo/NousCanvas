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
// Every option is read through env(), i.e. NOUSCANVAS_<NAME>.
function env(name) {
  return process.env['NOUSCANVAS_' + name];
}
// Load local config from <repo>/config/env. Keep this file out of git; only
// config/env.example is committed.
// Precedence: process environment (shell / docker compose) > this file > code
// defaults. loadEnvFile() never overrides a variable that is already set, which
// is exactly the ordering above. NOUSCANVAS_CONFIG_FILE can point at another
// file (bootstrap setting, read from the environment only).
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

const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));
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
function userFromCookie(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(
    `SELECT u.id, u.email, u.username, u.is_guest, u.guest_expires_at, u.email_verified,
            u.is_admin, u.unverified_expires_at, u.password_set, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
  ).get(tokenHash);
  if (!row || row.expires_at <= Date.now()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  // An expired sandbox behaves like a signed-out visitor: the sweep deletes it
  // shortly, and the client falls back to a fresh guest session or the login page.
  if (row.is_guest && (!row.guest_expires_at || row.guest_expires_at <= Date.now())) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  // Same for an unverified email registration that ran out its grace period.
  if (!row.is_guest && !row.email_verified && row.unverified_expires_at && row.unverified_expires_at <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    isGuest: !!row.is_guest,
    guestExpiresAt: row.guest_expires_at || null,
    emailVerified: !!row.email_verified,
    isAdmin: !!row.is_admin,
    unverifiedExpiresAt: row.unverified_expires_at || null,
    passwordSet: !!row.password_set
  };
}
// The four account roles. Guests are the disposable /try sandbox, unverified is
// an email registration waiting for its confirmation link, admin is a verified
// account listed in NOUSCANVAS_ADMIN_EMAILS, and verified is everyone else.
function accountRole(user) {
  if (!user) return null;
  if (user.isGuest) return 'guest';
  if (user.isAdmin) return 'admin';
  if (!user.emailVerified) return 'unverified';
  return 'verified';
}
// What the client may see. A guest's placeholder address is never useful to it,
// so it is withheld instead of being rendered as a "real" email.
function publicUser(user) {
  if (!user) return null;
  const role = accountRole(user);
  if (user.isGuest) {
    return {
      id: user.id, email: '', username: user.username, role,
      isGuest: true, isAdmin: false, isVerified: false,
      expiresAt: user.guestExpiresAt || null
    };
  }
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    role,
    isGuest: false,
    isAdmin: !!user.isAdmin,
    isVerified: role === 'verified' || role === 'admin',
    // Drives the unverified countdown in the top bar (null once verified).
    expiresAt: role === 'unverified' ? (user.unverifiedExpiresAt || null) : null
  };
}
function sessionToken(header) {
  return parseCookies(header)[SESSION_COOKIE] || '';
}
function currentUser(req) {
  if (req._nouscanvasUser !== undefined) return req._nouscanvasUser;
  req._nouscanvasUser = userFromCookie(sessionToken(req.headers && req.headers.cookie));
  return req._nouscanvasUser;
}
function cookieSecureSuffix() {
  if (env('COOKIE_SECURE') === '1') return '; Secure';
  if (env('COOKIE_SECURE') === '0') return '';
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}
function setSessionCookie(reply, token) {
  const maxAge = 30 * 86400;
  reply.header('Set-Cookie', SESSION_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + cookieSecureSuffix());
}
function clearSessionCookie(reply) {
  reply.header('Set-Cookie', SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + cookieSecureSuffix());
}
function createSession(userId, ttlMs) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 30 * 86400 * 1000;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + ttl, now);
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
  db.prepare('UPDATE users SET email_verified = 1, email_verified_at = ?, unverified_expires_at = NULL WHERE id = ?').run(now, user.id);
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(user.id);
  applyAdminFlag(user);
  acceptPendingInvites(user);
  claimLegacyShared(user.id);
  if (!listDocuments(user.id).length) createDocument(user.id, 'My Nous');
}
// Admins are configuration, not a self-service role: an address listed in
// NOUSCANVAS_ADMIN_EMAILS is promoted on the next sign-in/registration.
const adminEmails = (() => {
  const set = new Set();
  for (const item of String(env('ADMIN_EMAILS') || '').split(',')) {
    const email = normalizeEmail(item);
    if (email) set.add(email);
  }
  return set;
})();
function applyAdminFlag(user) {
  if (!user || !user.email || !adminEmails.size) return false;
  const wanted = adminEmails.has(normalizeEmail(user.email)) ? 1 : 0;
  const row = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(user.id);
  if (!row || row.is_admin === wanted) return false;
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(wanted, user.id);
  user.isAdmin = !!wanted;
  return true;
}
function requireUser(req, reply) {
  const user = currentUser(req);
  if (!user) { reply.code(401).send({ error: 'authentication required' }); return null; }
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
// Shared insert used by both the regular "new document" flow and the guest
// sandbox (which seeds a starter tree instead of a bare root node).
function insertDocument(userId, title, content) {
  const id = newId('d_');
  const t = String(title || '新文档').trim().slice(0, 120) || '新文档';
  const now = Date.now();
  const doc = content || defaultContent(t);
  db.prepare('INSERT INTO documents (id, schema_version, content, revision, updated_at, owner_id, title) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 1, JSON.stringify(doc), 1, now, userId, t);
  db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .run(id, userId, 'owner', now);
  return { id, title: t, revision: 1, updatedAt: now, role: 'owner' };
}
function createDocument(userId, title) {
  return insertDocument(userId, title, null);
}
function claimLegacyShared(userId) {
  const row = db.prepare("SELECT id, owner_id, title FROM documents WHERE id = 'shared'").get();
  if (!row || row.owner_id) return false;
  const now = Date.now();
  db.prepare("UPDATE documents SET owner_id = ?, title = COALESCE(title, 'My Nous') WHERE id = 'shared' AND owner_id IS NULL").run(userId);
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

// ---- guest sandbox (Try page) ----
// A guest is an ordinary `users` row flagged is_guest with an expiry, so every
// existing permission path (requireDoc, WS join, versions, content) keeps working
// unchanged. What differs is deliberate: no invitations, no uploads, no AI spend,
// a small document budget, and the whole sandbox is deleted when it expires.
function envFlag(name, fallback) {
  const raw = env(name);
  if (raw == null || String(raw).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}
function envNumber(name, fallback, min, max) {
  const raw = env(name);
  if (raw == null || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}
const GUEST_ENABLED = envFlag('GUEST', true);
// Fractions are allowed (the smoke test uses a few seconds); the floor keeps the
// sweep meaningful and the ceiling stops an accidental "forever" sandbox.
const GUEST_TTL_HOURS = envNumber('GUEST_TTL_HOURS', 2, 1 / 3600, 24 * 30);
const GUEST_MAX_DOCS = Math.floor(envNumber('GUEST_MAX_DOCS', 3, 1, 20));
const GUEST_AI_ENABLED = envFlag('GUEST_AI', false);
const GUEST_SESSIONS_PER_IP = Math.floor(envNumber('GUEST_SESSIONS_PER_IP', 20, 1, 1000));
const GUEST_SESSIONS_PER_DAY = Math.floor(envNumber('GUEST_SESSIONS_PER_DAY', 500, 10, 100000));
const GUEST_SWEEP_MS = Math.floor(envNumber('GUEST_SWEEP_MS', 30 * 60 * 1000, 200, 24 * 60 * 60 * 1000));
function guestTtlMs() { return Math.round(GUEST_TTL_HOURS * 3600 * 1000); }
// Unverified email registrations get a grace period (default 2 days) to click
// the confirmation link. When it runs out the account and its documents are
// removed, exactly like an expired sandbox.
const UNVERIFIED_TTL_HOURS = envNumber('UNVERIFIED_TTL_HOURS', 48, 1 / 3600, 24 * 365);
function unverifiedTtlMs() { return Math.round(UNVERIFIED_TTL_HOURS * 3600 * 1000); }
function isGuest(user) { return !!(user && user.isGuest); }
function guestMeta(user) {
  if (!isGuest(user)) return null;
  return {
    enabled: true,
    expiresAt: user.guestExpiresAt || null,
    ttlHours: GUEST_TTL_HOURS,
    maxDocs: GUEST_MAX_DOCS,
    ai: GUEST_AI_ENABLED
  };
}
// One shared 403 for everything a sandbox must not consume (cost / abuse).
function guestBlocked(reply, user, what) {
  if (!isGuest(user)) return false;
  reply.code(403).send({
    error: (what || 'this feature') + ' is not available in the guest sandbox',
    code: 'guest_restricted'
  });
  return true;
}

// A starter tree so /try opens on something meaningful instead of a single root.
function guestStarterContent() {
  const nodes = {};
  const add = (id, parentId, text, extra) => {
    nodes[id] = Object.assign(
      { id, parentId, text, post: '', tags: [], children: [], refs: [], collapsed: false },
      extra || {}
    );
  };
  add('root', null, 'Try Nous Canvas');
  add('n1', 'root', '无限画布');
  add('n2', 'root', '引用与聚焦');
  add('n3', 'root', '版本与协作');
  add('n11', 'n1', 'Tab 新增子节点');
  add('n12', 'n1', 'Enter 新增同级节点');
  add('n21', 'n2', '双击节点聚焦分支');
  add('n31', 'n3', '⌘Z 撤销 · ⇧⌘Z 重做');
  nodes.root.children = ['n1', 'n2', 'n3'];
  nodes.n1.children = ['n11', 'n12'];
  nodes.n2.children = ['n21'];
  nodes.n3.children = ['n31'];
  // A reference instance (dashed node) is the hardest feature to discover, so the
  // starter document demonstrates it directly.
  nodes.n2.refs = ['n31'];
  nodes.n1.tags = ['画布'];
  nodes.n2.tags = ['交互'];
  nodes.root.post = '这是试用沙盒：过期后数据会自动删除，注册账号即可长期保存。\n\n'
    + '· 双击节点聚焦分支\n· Tab / Enter 新增节点\n· Shift+Tab 添加引用\n· 右键查看更多操作';
  return { rootId: 'root', nodes };
}
// Guests get an address in the reserved .invalid TLD: it can never receive mail
// and can never collide with a real registration.
function createGuestUser() {
  const now = Date.now();
  const expiresAt = now + guestTtlMs();
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = newId('u_guest_');
    const email = 'guest-' + crypto.randomBytes(8).toString('hex') + '@guest.invalid';
    const username = '来访者 ' + crypto.randomBytes(3).toString('hex').toUpperCase();
    const pw = makePassword(crypto.randomBytes(18).toString('hex'));
    try {
      db.prepare(
        `INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                            email_verified, email_verified_at, is_guest, guest_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?)`
      ).run(id, email, username, pw.hash, pw.salt, now, now, expiresAt);
      return { id, email, username, isGuest: true, guestExpiresAt: expiresAt };
    } catch (e) {
      // Username/email collision is astronomically unlikely; retry rather than fail.
      if (attempt === 4) throw e;
    }
  }
  throw new Error('could not create guest account');
}
// Deletes every expired sandbox: documents (with versions/uploads/files),
// memberships it joined, sessions and tokens. Feedback rows are kept on purpose —
// they are the only signal a sandbox leaves behind.
function sweepGuests(now) {
  const at = Number(now) || Date.now();
  const rows = db.prepare('SELECT id FROM users WHERE is_guest = 1 AND guest_expires_at IS NOT NULL AND guest_expires_at <= ?').all(at);
  let removed = 0;
  for (const row of rows) {
    const owned = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(row.id);
    for (const doc of owned) {
      try { deleteDocumentData(doc.id); } catch {}
    }
    // A remaining membership would belong to someone else's document: drop only the row.
    db.prepare('DELETE FROM document_members WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
    removed++;
  }
  return removed;
}
// Same cleanup for email registrations that never clicked the confirmation link
// before their grace period ran out: account, owned documents, tokens, sessions
// and third-party links all go away.
function sweepUnverifiedAccounts(now) {
  const at = Number(now) || Date.now();
  const rows = db.prepare(
    `SELECT id FROM users
     WHERE is_guest = 0 AND email_verified = 0
       AND unverified_expires_at IS NOT NULL AND unverified_expires_at <= ?`
  ).all(at);
  let removed = 0;
  for (const row of rows) {
    const owned = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(row.id);
    for (const doc of owned) {
      try { deleteDocumentData(doc.id); } catch {}
    }
    db.prepare('DELETE FROM document_members WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
    removed++;
  }
  return removed;
}
// Turns a sandbox into a real account in place, so every document, version and
// membership it already has stays attached to the same user id.
function applyGuestUpgrade(userId, email, username, password, verified) {
  const pw = makePassword(password);
  const now = Date.now();
  db.prepare(
    `UPDATE users SET email = ?, username = ?, password_hash = ?, password_salt = ?,
                      password_set = 1, is_guest = 0, guest_expires_at = NULL,
                      email_verified = ?, email_verified_at = ?, unverified_expires_at = ?
     WHERE id = ?`
  ).run(email, username, pw.hash, pw.salt, verified ? 1 : 0, verified ? now : null,
    verified ? null : now + unverifiedTtlMs(), userId);
  db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(userId);
  return {
    id: userId, email, username, isGuest: false,
    emailVerified: !!verified,
    isAdmin: adminEmails.has(email),
    unverifiedExpiresAt: verified ? null : now + unverifiedTtlMs()
  };
}
function guestDocCount(userId) {
  const row = db.prepare(
    "SELECT count(*) AS c FROM documents d JOIN document_members m ON m.document_id = d.id WHERE m.user_id = ? AND m.role = 'owner'"
  ).get(userId);
  return row ? row.c : 0;
}

// ---- third-party sign-in (OAuth 2.0) ----
// One generic authorization-code flow, one provider table. A provider is enabled
// only when its client id/secret are configured, so a deployment that only wants
// Google leaves the other buttons hidden. Endpoints are overridable so a
// self-hosted gateway or a mock can be used without code changes.
//   NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID / _CLIENT_SECRET
const OAUTH_MOCK = envFlag('OAUTH_MOCK', false);
function oauthProviderEnv(name, key) {
  return String(env('OAUTH_' + name.toUpperCase() + '_' + key) || '').trim();
}
function oauthEndpoint(name, key, fallback) {
  const raw = oauthProviderEnv(name, key);
  return raw ? raw : fallback;
}
const oauthProviders = {
  google: {
    label: 'Google',
    scope: 'openid email profile',
    authorizeUrl: oauthEndpoint('GOOGLE', 'AUTHORIZE_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
    tokenUrl: oauthEndpoint('GOOGLE', 'TOKEN_URL', 'https://oauth2.googleapis.com/token'),
    userInfoUrl: oauthEndpoint('GOOGLE', 'USERINFO_URL', 'https://openidconnect.googleapis.com/v1/userinfo'),
    async fetchIdentity(tokenJson) {
      const info = await oauthGetJson(this.userInfoUrl, tokenJson.access_token);
      return { id: info.sub, email: info.email, name: info.name || info.given_name };
    }
  },
  apple: {
    label: 'Apple',
    scope: 'name email',
    authorizeUrl: oauthEndpoint('APPLE', 'AUTHORIZE_URL', 'https://appleid.apple.com/auth/authorize'),
    tokenUrl: oauthEndpoint('APPLE', 'TOKEN_URL', 'https://appleid.apple.com/auth/token'),
    authorizeExtra: { response_mode: 'form_post' },
    // Apple returns no profile endpoint: identity is in the id_token.
    async fetchIdentity(tokenJson) {
      const payload = decodeJwtPayload(tokenJson.id_token);
      if (!payload) throw new Error('apple id_token missing');
      return { id: payload.sub, email: payload.email, name: '' };
    }
  },
  wechat: {
    label: 'WeChat',
    scope: 'snsapi_login',
    authorizeUrl: oauthEndpoint('WECHAT', 'AUTHORIZE_URL', 'https://open.weixin.qq.com/connect/qrconnect'),
    tokenUrl: oauthEndpoint('WECHAT', 'TOKEN_URL', 'https://api.weixin.qq.com/sns/oauth2/access_token'),
    userInfoUrl: oauthEndpoint('WECHAT', 'USERINFO_URL', 'https://api.weixin.qq.com/sns/userinfo'),
    async fetchIdentity(tokenJson) {
      const url = this.userInfoUrl + '?access_token=' + encodeURIComponent(tokenJson.access_token || '')
        + '&openid=' + encodeURIComponent(tokenJson.openid || '') + '&lang=zh_CN';
      const info = await oauthGetJson(url);
      return { id: info.openid || tokenJson.openid, email: '', name: info.nickname };
    }
  },
  qq: {
    label: 'QQ',
    scope: 'get_user_info',
    authorizeUrl: oauthEndpoint('QQ', 'AUTHORIZE_URL', 'https://graph.qq.com/oauth2.0/authorize'),
    tokenUrl: oauthEndpoint('QQ', 'TOKEN_URL', 'https://graph.qq.com/oauth2.0/token'),
    async fetchIdentity(tokenJson) {
      const at = tokenJson.access_token || '';
      const me = await oauthGetJson('https://graph.qq.com/oauth2.0/me?access_token=' + encodeURIComponent(at) + '&fmt=json');
      const openid = me.openid || me.open_id || '';
      let info = {};
      if (openid) {
        info = await oauthGetJson('https://graph.qq.com/user/get_user_info?access_token=' + encodeURIComponent(at)
          + '&oauth_consumer_key=' + encodeURIComponent(this.clientId || '')
          + '&openid=' + encodeURIComponent(openid));
      }
      return { id: openid, email: '', name: info.nickname };
    }
  },
  feishu: {
    label: 'Feishu',
    scope: '',
    authorizeUrl: oauthEndpoint('FEISHU', 'AUTHORIZE_URL', 'https://open.feishu.cn/open-apis/authen/v1/authorize'),
    tokenUrl: oauthEndpoint('FEISHU', 'TOKEN_URL', 'https://open.feishu.cn/open-apis/authen/v2/oauth/token'),
    userInfoUrl: oauthEndpoint('FEISHU', 'USERINFO_URL', 'https://open.feishu.cn/open-apis/authen/v1/user_info'),
    tokenStyle: 'json',
    async fetchIdentity(tokenJson) {
      const accessToken = tokenJson.access_token || (tokenJson.data && tokenJson.data.access_token) || '';
      const res = await oauthGetJson(this.userInfoUrl, accessToken);
      const info = (res && res.data) || res || {};
      return { id: info.open_id || info.user_id || info.union_id, email: info.email || info.enterprise_email || '', name: info.name };
    }
  },
  dingtalk: {
    label: 'DingTalk',
    scope: 'openid',
    authorizeUrl: oauthEndpoint('DINGTALK', 'AUTHORIZE_URL', 'https://login.dingtalk.com/oauth2/auth'),
    tokenUrl: oauthEndpoint('DINGTALK', 'TOKEN_URL', 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken'),
    userInfoUrl: oauthEndpoint('DINGTALK', 'USERINFO_URL', 'https://api.dingtalk.com/v1.0/contact/users/me'),
    tokenStyle: 'json',
    tokenBody({ code, redirectUri, clientId, clientSecret }) {
      return { clientId, clientSecret, code, grantType: 'authorization_code' };
    },
    async fetchIdentity(tokenJson) {
      const accessToken = tokenJson.accessToken || tokenJson.access_token || '';
      const res = await oauthFetch(this.userInfoUrl, { headers: { 'x-acs-dingtalk-access-token': accessToken } });
      const info = parseMaybeJson(res.text) || {};
      return { id: info.unionId || info.openId, email: info.email || '', name: info.nick || info.nickname };
    }
  }
};
// A dev/test provider that never touches the network: the authorize step
// redirects straight back with `code=mock:<email>:<subject>`. Enabled only with
// NOUSCANVAS_OAUTH_MOCK=1 and never listed in production by default.
if (OAUTH_MOCK) {
  oauthProviders.mock = {
    label: 'Mock',
    scope: '',
    async fetchIdentity(tokenJson) {
      const parts = String(tokenJson.mock_code || '').split(':');
      return { id: parts[2] || '0', email: parts[1] || '', name: 'Mock User' };
    }
  };
}
for (const [id, def] of Object.entries(oauthProviders)) {
  def.id = id;
  def.clientId = oauthProviderEnv(id, 'CLIENT_ID');
  def.clientSecret = oauthProviderEnv(id, 'CLIENT_SECRET');
  def.redirectPath = '/api/auth/oauth/' + id + '/callback';
  // The mock provider is controlled solely by its flag.
  def.enabled = id === 'mock'
    ? OAUTH_MOCK
    : !!(def.clientId && def.clientSecret);
}
function enabledOAuthProviders() {
  return Object.values(oauthProviders).filter((def) => def.enabled);
}
function oauthProviderList() {
  return enabledOAuthProviders().map((def) => ({ id: def.id, label: def.label }));
}
function oauthProvidersForUser(userId) {
  const rows = db.prepare('SELECT DISTINCT provider FROM oauth_accounts WHERE user_id = ?').all(userId);
  const enabled = new Set(enabledOAuthProviders().map((def) => def.id));
  const out = [];
  for (const row of rows) {
    if (!enabled.has(row.provider)) continue;
    const def = oauthProviders[row.provider];
    if (def) out.push({ id: def.id, label: def.label });
  }
  return out;
}



function parseMaybeJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  try {
    const params = new URLSearchParams(String(text));
    if ([...params.keys()].length) return Object.fromEntries(params);
  } catch {}
  return null;
}
function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length < 2) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}
async function oauthFetch(url, options) {
  const init = Object.assign({}, options || {});
  init.signal = AbortSignal.timeout(15000);
  const res = await fetch(url, init);
  const text = await res.text();
  return { status: res.status, text };
}
async function oauthGetJson(url, accessToken) {
  const headers = {};
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
  const res = await oauthFetch(url, { headers });
  const json = parseMaybeJson(res.text) || {};
  if (res.status >= 400) throw new Error('oauth userinfo http ' + res.status);
  return json;
}
async function oauthExchangeCode(def, code, redirectUri) {
  if (def.id === 'mock') return { mock_code: code };
  const params = def.tokenBody
    ? def.tokenBody({ code, redirectUri, clientId: def.clientId, clientSecret: def.clientSecret })
    : {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: def.clientId,
      client_secret: def.clientSecret
    };
  const headers = {};
  let body;
  if (def.tokenStyle === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(params);
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(params).toString();
  }
  const res = await oauthFetch(def.tokenUrl, { method: 'POST', headers, body });
  const json = parseMaybeJson(res.text) || {};
  if (res.status >= 400 || json.error || json.errcode) {
    throw new Error('oauth token error: ' + String(json.error || json.errmsg || res.status).slice(0, 120));
  }
  return json;
}
function oauthAuthorizeUrl(def, redirectUri, state) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: def.clientId || '',
    redirect_uri: redirectUri,
    state
  });
  if (def.scope) params.set('scope', def.scope);
  if (def.authorizeExtra) {
    for (const [key, value] of Object.entries(def.authorizeExtra)) {
      if (value === '' && key.startsWith('#')) continue;
      params.set(key, value);
    }
  }
  const join = def.authorizeUrl.includes('?') ? '&' : '?';
  return def.authorizeUrl + join + params.toString();
}
function safeRedirectPath(value) {
  const path = String(value || '');
  // Only same-origin absolute paths: "//evil.example" would be a protocol-relative URL.
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/';
  return path.slice(0, 300);
}
function uniqueUsername(base) {
  const cleaned = String(base || '').replace(/[^\w\u4e00-\u9fa5.-]/g, '').slice(0, 24) || 'user';
  let candidate = cleaned;
  let n = 1;
  while (db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
    candidate = (cleaned.slice(0, 20) + '_' + (++n)).slice(0, 32);
  }
  return candidate;
}
function uniqueOAuthEmail(provider, providerUserId) {
  const safeId = String(providerUserId || crypto.randomBytes(6).toString('hex')).replace(/[^\w.-]/g, '').slice(0, 40)
    || crypto.randomBytes(6).toString('hex');
  let candidate = provider + '-' + safeId + '@oauth.invalid';
  let n = 1;
  while (db.prepare('SELECT id FROM users WHERE email = ?').get(candidate)) {
    candidate = provider + '-' + safeId + '.' + (++n) + '@oauth.invalid';
  }
  return candidate;
}

// Resolves a provider identity to one users row, creating or linking as needed:
//   1. that provider+subject is already linked -> sign in to that account;
//   2. the provider's address already belongs to a user -> link it, mark the
//      address verified and keep a single account (email + third-party both work);
//   3. otherwise create a new, already-verified account.
function resolveOAuthUser(def, identity) {
  const providerUserId = String(identity.id || '').trim();
  if (!providerUserId) throw new Error('oauth identity has no subject');
  const providerEmail = normalizeEmail(identity.email || '');
  const now = Date.now();
  const link = db.prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?')
    .get(def.id, providerUserId);
  if (link) {
    const row = db.prepare(
      `SELECT id, email, username, email_verified, is_admin, unverified_expires_at, is_guest, password_set
       FROM users WHERE id = ?`
    ).get(link.user_id);
    if (row) {
      applyAdminFlag(row);
      return { user: row, created: false, linked: false };
    }
    db.prepare('DELETE FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?').run(def.id, providerUserId);
  }
  let existing = providerEmail
    ? db.prepare(
      `SELECT id, email, username, email_verified, is_admin, unverified_expires_at, is_guest, password_set
       FROM users WHERE email = ?`
    ).get(providerEmail)
    : null;
  if (existing && existing.is_guest) existing = null; // .invalid guest addresses never match a real one
  if (existing) {
    db.prepare('INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(def.id, providerUserId, existing.id, providerEmail || existing.email, now);
    // Third-party proof of the address satisfies email verification, so this
    // becomes a single verified account reachable both ways.
    db.prepare(
      `UPDATE users SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?),
                        unverified_expires_at = NULL WHERE id = ?`
    ).run(now, existing.id);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(existing.id);
    existing.emailVerified = true;
    existing.unverifiedExpiresAt = null;
    applyAdminFlag(existing);
    acceptPendingInvites({ id: existing.id, email: existing.email, username: existing.username });
    claimLegacyShared(existing.id);
    if (!listDocuments(existing.id).length) createDocument(existing.id, 'My Nous');
    return { user: existing, created: false, linked: true };
  }
  const email = providerEmail && !providerEmail.endsWith('@oauth.invalid')
    ? providerEmail
    : uniqueOAuthEmail(def.id, providerUserId);
  const username = uniqueUsername(
    (identity.name || (email.includes('@') ? email.split('@')[0] : def.label)) + ' (' + def.label + ')'
  );
  const id = newId('u_');
  const pw = makePassword(crypto.randomBytes(24).toString('hex'));
  db.prepare(
    `INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                        email_verified, email_verified_at, is_guest, is_admin, unverified_expires_at, password_set)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?, NULL, 0)`
  ).run(id, email, username, pw.hash, pw.salt, now, now, adminEmails.has(email) ? 1 : 0);
  db.prepare('INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(def.id, providerUserId, id, providerEmail || '', now);
  const user = { id, email, username, emailVerified: true, isAdmin: adminEmails.has(email), isGuest: false };
  activateUser(user);
  return { user, created: true, linked: false };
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
  for (const name of ['AI_DISABLED', 'NOUSCANVAS_AI_DISABLED', 'NOUSCANVAS_COOKIE_SECURE', 'NOUSCANVAS_TRUST_PROXY',
    'NOUSCANVAS_GUEST', 'NOUSCANVAS_GUEST_AI']) {
    const value = String(process.env[name] || '').trim();
    if (value && value !== '0' && value !== '1') {
      errors.push(name + '="' + value + '" must be 0 or 1');
    }
  }
  // Guest sandbox numbers are parsed silently at runtime, so a typo here is
  // rejected at startup instead of quietly falling back to the default.
  const guestNumbers = [
    ['NOUSCANVAS_GUEST_TTL_HOURS', 1 / 3600, 24 * 30],
    ['NOUSCANVAS_GUEST_MAX_DOCS', 1, 20],
    ['NOUSCANVAS_GUEST_SESSIONS_PER_IP', 1, 1000],
    ['NOUSCANVAS_GUEST_SESSIONS_PER_DAY', 10, 100000],
    ['NOUSCANVAS_GUEST_SWEEP_MS', 200, 24 * 60 * 60 * 1000],
    ['NOUSCANVAS_UNVERIFIED_TTL_HOURS', 1 / 3600, 24 * 365]
  ];
  for (const [name, min, max] of guestNumbers) {
    const raw = String(process.env[name] || '').trim();
    if (!raw) continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < min || num > max) {
      errors.push(name + '="' + raw + '" must be a number between ' + min + ' and ' + max);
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
// A busy port otherwise surfaces as an unhandled 'error' event on the
// WebSocketServer (it shares the HTTP server), which buries the real cause in a
// stack trace. Explain the two fixes instead and exit with a normal status code.
function explainListenError(err) {
  if (!err) return;
  const usedPort = String(process.env.PORT || 8787);
  if (err.code === 'EADDRINUSE') {
    console.error('[nouscanvas] port ' + usedPort + ' is already in use.');
    console.error('  hint: see what holds it with `lsof -nP -iTCP:' + usedPort + ' -sTCP:LISTEN`,');
    console.error('        stop that process, or start on another port: PORT=8788 npm start');
    process.exit(1);
  }
  if (err.code === 'EACCES') {
    console.error('[nouscanvas] no permission to listen on port ' + usedPort + ' (ports < 1024 need root).');
    console.error('  hint: use an unprivileged port, e.g. PORT=8787 npm start');
    process.exit(1);
  }
  console.error('[nouscanvas] server error: ' + (err && err.message ? err.message : err));
}
app.server.on('error', explainListenError);
wss.on('error', explainListenError);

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
  const user = userFromCookie(sessionToken(req.headers && req.headers.cookie));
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
      wsSend(socket, { type: 'welcome', clientId: cid, connId, docId, role: access.role, user: publicUser(user), revision: currentRevision(docId) });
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
app.get('/api/health', async () => ({
  ok: true,
  emailVerification: emailVerificationEnabled(),
  guest: GUEST_ENABLED,
  guestTtlHours: GUEST_TTL_HOURS,
  unverifiedTtlHours: UNVERIFIED_TTL_HOURS,
  oauthProviders: oauthProviderList().map((p) => p.id)
}));
// Providers the login card may render as buttons. Never includes client secrets.
app.get('/api/auth/providers', async () => ({ providers: oauthProviderList() }));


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
    db.prepare(`INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                                   email_verified, email_verified_at, unverified_expires_at, password_set)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`)
      .run(id, email, username, pw.hash, pw.salt, now, verify ? 0 : 1, verify ? null : now,
        verify ? now + unverifiedTtlMs() : null);
  } catch (e) {
    if (verify) return { ok: true, verification_required: true, email, message: 'verification email sent' };
    return reply.code(409).send({ error: 'email or username already registered' });
  }
  if (!verify) {
    // Verification is disabled: activate immediately (pending invites, legacy
    // shared claim, starter document) and start the session right away.
    activateUser({ id, email, username });
    const user = { id, email, username, emailVerified: true, isAdmin: adminEmails.has(email) };
    setSessionCookie(reply, createSession(id));
    return { ok: true, verification_required: false, email, user: publicUser(user), documents: listDocuments(id), guest: null };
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
  // The account is usable right away in "unverified" mode: the top-right
  // countdown reminds the visitor to click the link, and the sweep deletes the
  // account with its documents when the grace period runs out (requirement 8).
  const unverifiedUser = {
    id, email, username, emailVerified: false,
    unverifiedExpiresAt: now + unverifiedTtlMs()
  };
  if (!listDocuments(id).length) createDocument(id, 'My Nous');
  setSessionCookie(reply, createSession(id));
  const out = {
    ok: true, verification_required: true, email, message: 'verification email sent',
    user: publicUser(unverifiedUser), documents: listDocuments(id), guest: null
  };
  if (delivery.devUrl) out.devVerificationUrl = delivery.devUrl;
  return out;
});

app.post('/api/auth/login', async (req, reply) => {
  const body = req.body || {};
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');
  if (loginRateLimited(req, reply, email)) return;
  const row = db.prepare(
    `SELECT id, email, username, password_hash, password_salt, email_verified, is_admin,
            unverified_expires_at, password_set, is_guest
     FROM users WHERE email = ?`
  ).get(email);
  if (!row) return reply.code(401).send({ error: 'invalid email or password' });
  // A third-party-only account has no password. Sending the visitor to the
  // provider instead of a generic "wrong password" is requirement 4.
  if (!row.password_set) {
    return reply.code(409).send({
      error: 'this account signs in with a third-party provider',
      code: 'use_third_party',
      email: row.email,
      providers: oauthProvidersForUser(row.id)
    });
  }
  if (!checkPassword(password, row.password_salt, row.password_hash)) {
    return reply.code(401).send({ error: 'invalid email or password' });
  }
  if (!row.email_verified) {
    if (row.unverified_expires_at && row.unverified_expires_at <= Date.now()) {
      sweepUnverifiedAccounts(Date.now());
      return reply.code(401).send({ error: 'invalid email or password' });
    }
    if (!emailVerificationEnabled()) {
      // Verification is off: activate legacy unverified accounts on first login.
      activateUser({ id: row.id, email: row.email, username: row.username });
      row.email_verified = 1;
    }
    // With verification on the account signs in as "unverified": the app shows a
    // countdown and the account is deleted if the link is never clicked.
  }
  const user = {
    id: row.id, email: row.email, username: row.username,
    emailVerified: !!row.email_verified, isAdmin: !!row.is_admin,
    unverifiedExpiresAt: row.unverified_expires_at || null
  };
  applyAdminFlag(user);
  acceptPendingInvites(user);
  const token = createSession(user.id);
  setSessionCookie(reply, token);
  return { user: publicUser(user), documents: listDocuments(user.id), guest: null };
});

app.get('/api/auth/me', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  return { user: publicUser(user), documents: listDocuments(user.id), guest: guestMeta(user) };
});

app.post('/api/auth/logout', async (req, reply) => {
  const token = sessionToken(req.headers && req.headers.cookie);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  clearSessionCookie(reply);
  return { ok: true };
});

// ---- third-party sign-in routes ----
// Apple posts its callback as form data; parse it without another dependency.
app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
  try { done(null, Object.fromEntries(new URLSearchParams(String(body || '')))); }
  catch (e) { done(e); }
});
const OAUTH_STATE_COOKIE = 'nouscanvas_oauth_state';
function setOAuthStateCookie(reply, state) {
  reply.header('Set-Cookie', OAUTH_STATE_COOKIE + '=' + encodeURIComponent(state) +
    '; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=600' + cookieSecureSuffix());
}
function clearOAuthStateCookie(reply) {
  reply.header('Set-Cookie', OAUTH_STATE_COOKIE + '=; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=0' + cookieSecureSuffix());
}
// The state cookie binds the callback to the browser that started the flow;
// the database row makes it one-shot and adds the expiry that a cookie alone
// cannot guarantee.
function consumeOAuthState(provider, state, cookieState) {
  if (!state || !cookieState || state !== cookieState) return null;
  const stateHash = hashToken(state);
  const row = db.prepare('SELECT provider, redirect_to, expires_at FROM oauth_states WHERE state_hash = ?').get(stateHash);
  db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);
  if (!row || row.provider !== provider || row.expires_at <= Date.now()) return null;
  return { next: safeRedirectPath(row.redirect_to) };
}
app.get('/api/auth/oauth/:provider/start', async (req, reply) => {
  const id = String(req.params.provider || '');
  const def = oauthProviders[id];
  if (!def || !def.enabled) return reply.code(404).send({ error: 'provider not available' });
  const limit = rateLimited('oauth:start:' + clientIp(req), 30, 5 * 60 * 1000);
  if (limit.limited) return tooMany(reply, limit.retryAfter);
  const query = req.query || {};
  const state = crypto.randomBytes(24).toString('hex');
  const next = safeRedirectPath(query.next);
  const now = Date.now();
  db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO oauth_states (state_hash, provider, redirect_to, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(state), id, next, now + 10 * 60 * 1000);
  setOAuthStateCookie(reply, state);
  // The mock provider short-circuits to its own callback (dev / smoke tests).
  if (def.id === 'mock') {
    const email = normalizeEmail(query.email || 'mock@example.com');
    const subject = String(query.sub || 'mock-1');
    const code = 'mock:' + email + ':' + subject;
    return reply.redirect(def.redirectPath + '?code=' + encodeURIComponent(code)
      + '&state=' + encodeURIComponent(state), 302);
  }
  let redirectUri;
  try { redirectUri = publicBase(req) + def.redirectPath; }
  catch (e) {
    if (e && e.code === 'UNTRUSTED_HOST') return reply.code(500).send({ error: 'server public URL is not configured' });
    throw e;
  }
  return reply.redirect(oauthAuthorizeUrl(def, redirectUri, state), 302);
});
app.all('/api/auth/oauth/:provider/callback', async (req, reply) => {
  const id = String(req.params.provider || '');
  const def = oauthProviders[id];
  if (!def || !def.enabled) return reply.code(404).send({ error: 'provider not available' });
  const query = Object.assign({}, req.query || {}, req.body || {});
  const cookieState = parseCookies(req.headers && req.headers.cookie)[OAUTH_STATE_COOKIE] || '';
  const consumed = consumeOAuthState(id, String(query.state || ''), cookieState);
  const failed = (code) => {
    clearOAuthStateCookie(reply);
    return reply.redirect('/?oauth=' + encodeURIComponent(code) + '&provider=' + encodeURIComponent(id), 302);
  };
  if (!consumed) return failed('invalid_state');
  if (query.error) return failed('denied');
  const code = String(query.code || '');
  if (!code) return failed('missing_code');
  let redirectUri;
  try { redirectUri = publicBase(req) + def.redirectPath; }
  catch (e) { return failed('config'); }
  let identity;
  try {
    const tokenJson = await oauthExchangeCode(def, code, redirectUri);
    identity = await def.fetchIdentity(tokenJson);
  } catch (e) {
    req.log.warn('[oauth] ' + id + ' failed: ' + (e && e.message ? e.message : e));
    return failed('error');
  }
  let resolved;
  try {
    resolved = resolveOAuthUser(def, identity || {});
  } catch (e) {
    req.log.warn('[oauth] ' + id + ' account resolution failed: ' + (e && e.message ? e.message : e));
    return failed('account');
  }
  const user = resolved.user;
  // If the browser was a guest sandbox, move its documents onto the new account
  // instead of orphaning them when the sandbox is cleaned up.
  const prior = currentUser(req);
  if (prior && prior.isGuest && prior.id !== user.id) {
    const owned = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(prior.id);
    for (const doc of owned) {
      db.prepare('UPDATE documents SET owner_id = ? WHERE id = ?').run(user.id, doc.id);
      db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
        .run(doc.id, user.id, 'owner', Date.now());
      db.prepare('DELETE FROM document_members WHERE document_id = ? AND user_id = ?').run(doc.id, prior.id);
    }
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(prior.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(prior.id);
  }
  setSessionCookie(reply, createSession(user.id));
  return reply.redirect(consumed.next || '/', 302);
});


// ---- guest sandbox (Try page): start a session / upgrade it to an account ----
app.post('/api/guest/session', async (req, reply) => {
  if (!GUEST_ENABLED) {
    return reply.code(403).send({ error: 'guest sandbox is disabled', code: 'guest_disabled' });
  }
  const existing = currentUser(req);
  // Idempotent: a browser that already has a live session (guest or real) reuses
  // it, so reloading /try never piles up empty sandboxes.
  if (existing) {
    return {
      user: publicUser(existing),
      documents: listDocuments(existing.id),
      guest: guestMeta(existing),
      reused: true
    };
  }
  const byIp = rateLimited('guest:ip:' + clientIp(req), GUEST_SESSIONS_PER_IP, 60 * 60 * 1000);
  const daily = rateLimited('guest:day', GUEST_SESSIONS_PER_DAY, 24 * 60 * 60 * 1000);
  if (byIp.limited || daily.limited) return tooMany(reply, Math.max(byIp.retryAfter, daily.retryAfter));
  const user = createGuestUser();
  const doc = insertDocument(user.id, 'Try Nous Canvas', guestStarterContent());
  setSessionCookie(reply, createSession(user.id, Math.min(guestTtlMs(), 30 * 86400 * 1000)));
  return {
    user: publicUser(user),
    documents: listDocuments(user.id),
    guest: guestMeta(user),
    reused: false,
    docId: doc.id
  };
});

// Converts the current sandbox into a real account in place: same user id, so
// every document/version/membership already created in /try is kept.
app.post('/api/guest/upgrade', async (req, reply) => {
  const user = requireUser(req, reply);
  if (!user) return;
  if (!isGuest(user)) {
    return reply.code(400).send({ error: 'this session is already a real account', code: 'not_guest' });
  }
  const body = req.body || {};
  const email = normalizeEmail(body.email);
  const username = normalizeUsername(body.username);
  const password = String(body.password || '');
  const passwordConfirm = String(body.passwordConfirm || '');
  const limit = rateLimited('guest:upgrade:' + clientIp(req), 10, 60 * 60 * 1000);
  if (limit.limited) return tooMany(reply, limit.retryAfter);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
  if (username.length < 2 || username.length > 32) return reply.code(400).send({ error: 'username must be 2-32 chars' });
  if (password.length < 8 || password.length > 200) return reply.code(400).send({ error: 'password must be 8-200 chars' });
  if (password !== passwordConfirm) return reply.code(400).send({ error: 'passwords do not match' });
  const taken = db.prepare('SELECT id FROM users WHERE (email = ? OR username = ?) AND id <> ?').get(email, username, user.id);
  if (taken) return reply.code(409).send({ error: 'email or username already registered' });
  if (emailVerificationEnabled()) {
    if (!mailConfigured() && process.env.NODE_ENV === 'production') {
      return reply.code(503).send({ error: 'email service is not configured' });
    }
    // The address is not proven yet, so the sandbox keeps its is_guest flag (and
    // its expiry) until the confirmation link is clicked. Otherwise an unverified
    // row could squat an address that its real owner still wants to register.
    const pw = makePassword(password);
    db.prepare(
      `INSERT INTO guest_upgrades (user_id, email, username, password_hash, password_salt, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, username = excluded.username,
         password_hash = excluded.password_hash, password_salt = excluded.password_salt,
         created_at = excluded.created_at`
    ).run(user.id, email, username, pw.hash, pw.salt, Date.now());
    const token = createVerificationToken(user.id);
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
  }
  const upgraded = applyGuestUpgrade(user.id, email, username, password, true);
  applyAdminFlag(upgraded);
  acceptPendingInvites(upgraded);
  claimLegacyShared(upgraded.id);
  return {
    ok: true,
    verification_required: false,
    user: publicUser(upgraded),
    documents: listDocuments(upgraded.id)
  };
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
  // A sandbox that was upgraded while verification was on becomes a real account
  // only now, i.e. once the address is actually proven.
  const pending = db.prepare('SELECT * FROM guest_upgrades WHERE user_id = ?').get(row.id);
  if (pending) {
    const taken = db.prepare('SELECT id FROM users WHERE (email = ? OR username = ?) AND id <> ?')
      .get(pending.email, pending.username, row.id);
    if (taken) {
      db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
      return reply.redirect(base + '/?verify=conflict');
    }
    db.prepare(
      `UPDATE users SET email = ?, username = ?, password_hash = ?, password_salt = ?,
                        password_set = 1, is_guest = 0, guest_expires_at = NULL,
                        email_verified = 1, email_verified_at = ?, unverified_expires_at = NULL
       WHERE id = ?`
    ).run(pending.email, pending.username, pending.password_hash, pending.password_salt, Date.now(), row.id);
    db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
    const upgraded = { id: row.id, email: pending.email, username: pending.username };
    applyAdminFlag(upgraded);
    acceptPendingInvites(upgraded);
    claimLegacyShared(upgraded.id);
    if (!listDocuments(upgraded.id).length) createDocument(upgraded.id, 'My Nous');
    return reply.redirect(base + '/?verified=1&email=' + encodeURIComponent(pending.email) + '&upgraded=1');
  }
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
  // Sandboxes get a small budget so a guest account cannot be used as free storage.
  const owned = guestDocCount(user.id);
  const cap = isGuest(user) ? GUEST_MAX_DOCS : MAX_DOCUMENTS_PER_USER;
  if (owned >= cap) {
    return reply.code(409).send({
      error: isGuest(user)
        ? 'guest sandbox document limit reached (max ' + GUEST_MAX_DOCS + '); create an account for unlimited documents'
        : 'document limit reached (max ' + MAX_DOCUMENTS_PER_USER + ')',
      code: isGuest(user) ? 'guest_doc_limit' : 'doc_limit'
    });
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
  // Sandboxes are cheap to obtain, so their feedback is rate limited per account.
  if (isGuest(user)) {
    const limit = rateLimited('feedback:guest:' + user.id, 3, 60 * 60 * 1000);
    if (limit.limited) return tooMany(reply, limit.retryAfter);
  }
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
  // AI calls cost real money upstream; sandboxes are excluded by default.
  if (isGuest(user) && !GUEST_AI_ENABLED) return guestBlocked(reply, user, 'AI');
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
  // AI calls cost real money upstream; sandboxes are excluded by default.
  if (isGuest(user) && !GUEST_AI_ENABLED) return guestBlocked(reply, user, 'AI');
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
  // AI calls cost real money upstream; sandboxes are excluded by default.
  if (isGuest(user) && !GUEST_AI_ENABLED) return guestBlocked(reply, user, 'AI');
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
  // AI calls cost real money upstream; sandboxes are excluded by default.
  if (isGuest(user) && !GUEST_AI_ENABLED) return guestBlocked(reply, user, 'AI');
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
  // A sandbox owner sees its own placeholder address only as a masked value,
  // because @guest.invalid is not a real mailbox.
  const isOwner = access.role === 'owner';
  const visibleEmail = (email) => (isOwner && email && !/@guest\.invalid$/i.test(email) ? email : null);
  return {
    members: members.map((m) => ({ ...m, email: visibleEmail(m.email) })),
    invites: isOwner ? invites : [],
    role: access.role
  };
});

app.post('/api/documents/:docId/invites', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const access = requireDoc(req, reply, docId, true);
  if (!access) return;
  // A sandbox is single-user by design: nothing to share it with yet.
  if (guestBlocked(reply, access.user, 'inviting members')) return;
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
  // Uploads land on disk and are billed to the instance: not for sandboxes.
  if (guestBlocked(reply, access.user, 'uploading files')) return;
  return uploadResponse(reply, docId, access.user, req.body);
});

// Legacy upload endpoint for old clients: requires access to shared.
app.post('/api/upload', async (req, reply) => {
  const access = requireDoc(req, reply, 'shared');
  if (!access) return;
  if (guestBlocked(reply, access.user, 'uploading files')) return;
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
  return documentPayload('shared', access, 'My Nous');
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

// `/` is the public landing page: introduction, trial link, login/register card
// and subscription placeholders. Only a real (non-guest) account goes straight to
// the editor: a guest sandbox is a visitor, so it still sees the landing page and
// reaches its workspace through /try.
// Serve an HTML page without letting the browser cache the session-dependent
// decision (or stale markup). These pages are small; reading them per request is
// cheap and keeps development edits visible on reload.
function sendHtmlPage(reply, filename) {
  reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  reply.type('text/html; charset=utf-8');
  return reply.send(fs.readFileSync(path.join(webDir, filename)));
}
app.get('/', async (req, reply) => {
  const user = currentUser(req);
  if (user && !user.isGuest) return sendHtmlPage(reply, 'index.html');
  return sendHtmlPage(reply, 'landing.html');
});
app.get('/app', async (req, reply) => sendHtmlPage(reply, 'index.html'));
app.get('/app/', async (req, reply) => reply.redirect('/app', 302));

// /try — the same application, but a visitor without an account gets a sandbox
// session instead of the login page (the client detects this path and calls
// POST /api/guest/session). When the sandbox is disabled the path just redirects.
if (GUEST_ENABLED) {
  app.get('/try', async (req, reply) => sendHtmlPage(reply, 'index.html'));
  app.get('/try/', async (req, reply) => reply.redirect('/try', 302));
} else {
  app.get('/try', async (req, reply) => reply.redirect('/', 302));
  app.get('/try/', async (req, reply) => reply.redirect('/', 302));
}
// The web root is the repository's spike/ directory. A source checkout also
// contains test harness files there; they are not part of the app and must not
// be downloadable. (The Docker image already excludes them.)
for (const blocked of ['/tests', '/tests/*', '/run-tests.sh', '/README.md']) {
  app.get(blocked, async (req, reply) => reply.code(404).send({ error: 'not found' }));
}
await app.register(fastifyStatic, { root: webDir, prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return reply.sendFile('landing.html');
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: '0.0.0.0' });
console.log('Nous Canvas server on http://localhost:' + port);
if (GUEST_ENABLED) {
  // Expired sandboxes are removed shortly after they expire; the boot-time sweep
  // covers a server that was down while they aged out.
  try {
    const removed = sweepGuests();
    if (removed) console.log('[guest] removed ' + removed + ' expired sandbox(es) at startup');
  } catch (e) {
    console.error('[guest] startup sweep failed: ' + (e && e.message ? e.message : e));
  }
  const sweepTimer = setInterval(() => {
    try {
      const removed = sweepGuests();
      if (removed) console.log('[guest] removed ' + removed + ' expired sandbox(es)');
    } catch (e) {
      console.error('[guest] sweep failed: ' + (e && e.message ? e.message : e));
    }
  }, GUEST_SWEEP_MS);
  sweepTimer.unref();
  console.log('[guest] sandbox enabled: ttl=' + GUEST_TTL_HOURS + 'h, maxDocs=' + GUEST_MAX_DOCS
    + ', ai=' + (GUEST_AI_ENABLED ? 'on' : 'off') + ', sweep=' + GUEST_SWEEP_MS + 'ms');
} else {
  console.log('[guest] sandbox disabled (NOUSCANVAS_GUEST=0): /try redirects to /');
}
// Unverified email registrations are swept on the same cadence: the boot-time
// pass covers accounts that expired while the server was down.
try {
  const removed = sweepUnverifiedAccounts();
  if (removed) console.log('[auth] removed ' + removed + ' expired unverified account(s) at startup');
} catch (e) {
  console.error('[auth] startup unverified sweep failed: ' + (e && e.message ? e.message : e));
}
const unverifiedSweepTimer = setInterval(() => {
  try {
    const removed = sweepUnverifiedAccounts();
    if (removed) console.log('[auth] removed ' + removed + ' expired unverified account(s)');
  } catch (e) {
    console.error('[auth] unverified sweep failed: ' + (e && e.message ? e.message : e));
  }
}, GUEST_SWEEP_MS);
unverifiedSweepTimer.unref();
console.log('[auth] unverified accounts expire after ' + UNVERIFIED_TTL_HOURS + 'h'
  + '; third-party providers: ' + (oauthProviderList().map((p) => p.id).join(', ') || 'none'));
