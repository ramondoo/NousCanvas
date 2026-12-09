// Cookie sessions: creation, lookup and the per-request user cache.
import crypto from 'node:crypto';
import { env } from '../config.js';
import { db } from '../db.js';
import { hashToken, parseCookies } from '../lib/util.js';

const SESSION_COOKIE = 'nouscanvas_session';
const SESSION_TTL_MS = 30 * 86400 * 1000;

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

/** `; Secure` suffix driven by NOUSCANVAS_COOKIE_SECURE / NODE_ENV. */
export function cookieSecureSuffix() {
  if (env('COOKIE_SECURE') === '1') return '; Secure';
  if (env('COOKIE_SECURE') === '0') return '';
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}

export function setSessionCookie(reply, token) {
  reply.header('Set-Cookie', SESSION_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (SESSION_TTL_MS / 1000) + cookieSecureSuffix());
}

export function clearSessionCookie(reply) {
  reply.header('Set-Cookie', SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + cookieSecureSuffix());
}

/** Create a persisted session row and return the raw token for the cookie. */
export function createSession(userId, ttlMs) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + ttl, now);
  return token;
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
