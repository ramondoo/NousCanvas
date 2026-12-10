// Account roles and the user shape exposed to clients.
import { adminEmails } from '../config.js';
import { db } from '../db.js';
import { currentUser } from './session.js';
import { normalizeEmail } from '../lib/util.js';

/**
 * The four account roles: guest (disposable /try sandbox), unverified (email
 * registration waiting for its link), admin (listed in NOUSCANVAS_ADMIN_EMAILS)
 * and verified (everyone else).
 */
export function accountRole(user) {
  if (!user) return null;
  if (user.isGuest) return 'guest';
  if (user.isAdmin) return 'admin';
  if (!user.emailVerified) return 'unverified';
  return 'verified';
}

/**
 * What the client may see. A guest's placeholder address is never useful to it,
 * so it is withheld instead of being rendered as a "real" email.
 */
export function publicUser(user) {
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

/**
 * Admins are configuration, not a self-service role: an address listed in
 * NOUSCANVAS_ADMIN_EMAILS is promoted on the next sign-in/registration.
 * Returns whether the stored row changed.
 */
export function applyAdminFlag(user) {
  if (!user || !user.email || !adminEmails.size) return false;
  const wanted = adminEmails.has(normalizeEmail(user.email)) ? 1 : 0;
  const row = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(user.id);
  if (!row || row.is_admin === wanted) return false;
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(wanted, user.id);
  user.isAdmin = !!wanted;
  return true;
}

/**
 * Route guard for admin-only handlers: 401 when signed out, 403 when the
 * account is not an admin. Callers `if (!user) return;`.
 */
export function requireAdmin(req, reply) {
  const user = currentUser(req);
  if (!user) { reply.code(401).send({ error: 'authentication required' }); return null; }
  if (!user.isAdmin) { reply.code(403).send({ error: 'admin only' }); return null; }
  return user;
}
