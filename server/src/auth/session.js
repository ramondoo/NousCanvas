// Cookie sessions: creation, lookup, expiry sweep and the per-request user cache.
import crypto from 'node:crypto';
import { MAX_SESSIONS_PER_USER, behindProxy, env } from '../config.js';
import { db } from '../db.js';
import { hashToken, parseCookies } from '../lib/util.js';

const SESSION_COOKIE = 'nouscanvas_session';
const SESSION_TTL_MS = 30 * 86400 * 1000;
// Warn once per process when production traffic arrives over HTTP, so an
// HTTPS-only deployment notices a missing COOKIE_SECURE / X-Forwarded-Proto.
let warnedHttpCookie = false;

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

/**
 * `; Secure` suffix for the session and OAuth state cookies.
 *
 * NOUSCANVAS_COOKIE_SECURE pins the answer (1 = always, 0 = never). When it is
 * unset the request scheme decides, which keeps plain-HTTP setups working
 * without weakening HTTPS ones:
 *   - https            -> Secure
 *   - PUBLIC_URL: https -> Secure even when the request is seen as http: the
 *     operator declared HTTPS, so HTTP logins fail closed instead of downgrading
 *     (explicit NOUSCANVAS_COOKIE_SECURE=0 still wins).
 *   - http via a trusted proxy -> no Secure: the browser would otherwise drop a
 *     Secure cookie received over HTTP and bounce back to the login page.
 *     `req.protocol` resolves X-Forwarded-Proto only when NOUSCANVAS_BEHIND_PROXY
 *     is on *and* the peer is trusted, so a direct client cannot spoof it.
 *   - no request context (or no trusted proxy) -> the old NODE_ENV default, so
 *     a production deployment that never configured a proxy stays Secure.
 */
export function cookieSecureSuffix(req) {
  const forced = env('COOKIE_SECURE');
  if (forced === '1') return '; Secure';
  if (forced === '0') return '';
  // The operator declared an https canonical entry (PUBLIC_URL). Never let an
  // HTTP request downgrade the cookie in that case: browsers will then refuse to
  // log in over http (fail-closed) instead of silently sending the session in the
  // clear. Plain-HTTP LAN deployments leave PUBLIC_URL unset or use http://.
  if (/^https:\/\//i.test(String(env('PUBLIC_URL') || '').trim())) return '; Secure';
  const protocol = String((req && req.protocol) || '').split(',')[0].trim().toLowerCase();
  if (protocol === 'https') return '; Secure';
  if (protocol === 'http' && behindProxy) {
    // A trusted proxy says the browser is on HTTP. Adding Secure here would make
    // the browser discard the cookie and bounce the user back to the login page.
    // HTTPS-only deployments should pin NOUSCANVAS_COOKIE_SECURE=1 (or fix
    // X-Forwarded-Proto) instead of relying on the detected scheme.
    if (process.env.NODE_ENV === 'production' && !warnedHttpCookie) {
      warnedHttpCookie = true;
      console.warn('[nouscanvas] session cookie sent without Secure: the trusted proxy reports http; ' +
        'pin NOUSCANVAS_COOKIE_SECURE=1 for an HTTPS-only deployment or fix X-Forwarded-Proto');
    }
    return '';
  }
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
    cookieSecureSuffix(reply && reply.request));
}

export function clearSessionCookie(reply) {
  reply.header('Set-Cookie', SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' +
    cookieSecureSuffix(reply && reply.request));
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
