// Cookie sessions: creation, lookup, expiry sweep and the per-request user cache.
import crypto from 'node:crypto';
import { MAX_SESSIONS_PER_USER } from '../config.js';
import { db } from '../db.js';
import { hashToken, parseCookies } from '../lib/util.js';

const SESSION_COOKIE = 'nouscanvas_session';
const SESSION_TTL_MS = 30 * 86400 * 1000;

/** Clamp a caller-supplied TTL; unset/invalid means the 30-day account default. */
function normalizeTtl(ttlMs) {
  const ttl = Number(ttlMs);
  if (!Number.isFinite(ttl) || ttl <= 0) return SESSION_TTL_MS;
  return Math.min(ttl, SESSION_TTL_MS);
}

/**
 * Resolve a session token to its user, dropping expired sessions and expired
 * sandbox / unverified accounts on the way (they behave like a signed-out
 * visitor until the sweep removes them).
 */
export function userFromCookie(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(
    `SELECT u.id, u.email, u.username, u.is_guest, u.guest_expires_at, u.email_verified,
            u.is_admin, u.unverified_expires_at, u.password_set, u.lang, s.expires_at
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
    passwordSet: !!row.password_set,
    lang: row.lang || null
  };
}

/** Raw session token from the request cookies ('' when absent). */
export function sessionToken(header) {
  return parseCookies(header)[SESSION_COOKIE] || '';
}

/** The authenticated user for this request, cached on the request object. */
export function currentUser(req) {
  if (req._nouscanvasUser !== undefined) return req._nouscanvasUser;
  req._nouscanvasUser = userFromCookie(sessionToken(req.headers && req.headers.cookie));
  return req._nouscanvasUser;
}

/**
 * `; Secure` suffix for the session and OAuth state cookies.
 *
 * The flag follows NODE_ENV only: production always sets it (the site must be
 * served over HTTPS — a browser drops Secure cookies received over HTTP, so an
 * HTTP production instance cannot keep a login), every other environment omits
 * it so plain-HTTP local development works. There is no per-request detection
 * and no override.
 */
export function cookieSecureSuffix() {
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}

/**
 * Set the session cookie. `ttlMs` must match the session row created for `token`;
 * prefer startSession(), which creates both from a single TTL.
 */
export function setSessionCookie(reply, token, ttlMs) {
  const ttl = normalizeTtl(ttlMs);
  reply.header('Set-Cookie', SESSION_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.round(ttl / 1000) +
    cookieSecureSuffix());
}

export function clearSessionCookie(reply) {
  reply.header('Set-Cookie', SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' +
    cookieSecureSuffix());
}

/**
 * Create a persisted session row and return the raw token for the cookie.
 * Prefer startSession() unless the caller needs the token without a Set-Cookie.
 */
export function createSession(userId, ttlMs) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const ttl = normalizeTtl(ttlMs);
  const tokenHash = hashToken(token);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash, userId, now + ttl, now);
  // Keep only the newest MAX_SESSIONS_PER_USER sessions for this account. The new
  // row is excluded from the subquery so it cannot evict itself when several
  // sessions share the same millisecond.
  db.prepare(
    `DELETE FROM sessions
      WHERE user_id = ? AND token_hash <> ?
        AND token_hash NOT IN (
          SELECT token_hash FROM sessions WHERE user_id = ? AND token_hash <> ?
          ORDER BY created_at DESC, token_hash DESC LIMIT ?
        )`
  ).run(userId, tokenHash, userId, tokenHash, Math.max(0, MAX_SESSIONS_PER_USER - 1));
  return token;
}

/**
 * Create a session and hand the browser a cookie that lives exactly as long as the
 * session row — a 2-hour sandbox must not leave a 30-day cookie behind.
 */
export function startSession(reply, userId, ttlMs) {
  const ttl = normalizeTtl(ttlMs);
  const token = createSession(userId, ttl);
  setSessionCookie(reply, token, ttl);
  return token;
}

/**
 * Delete every session whose absolute expiry has passed. Called at startup and on
 * the background cleanup interval; expired rows are also dropped lazily when their
 * token shows up again (see userFromCookie).
 */
export function sweepSessions() {
  const info = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  return Number(info && info.changes) || 0;
}

/**
 * Route guard: send 401 and return null when the request is not signed in,
 * otherwise return the user. Callers `if (!user) return;`.
 */
export function requireUser(req, reply) {
  const user = currentUser(req);
  if (!user) { reply.code(401).send({ error: 'authentication required' }); return null; }
  return user;
}
