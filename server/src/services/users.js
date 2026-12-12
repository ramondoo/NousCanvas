// Account lifecycle: activation, pending invites, unique handles and cleanup.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { applyAdminFlag } from '../auth/roles.js';
import { normalizeLang } from '../lib/lang.js';
import { createDocument, deleteDocumentData, listDocuments } from './documents.js';

/**
 * Turn a freshly proven account into a fully usable one: promote admins, accept
 * invitations addressed to it and make sure the account owns at least one
 * document.
 */
export function activateUser(user) {
  const now = Date.now();
  db.prepare('UPDATE users SET email_verified = 1, email_verified_at = ?, unverified_expires_at = NULL WHERE id = ?').run(now, user.id);
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(user.id);
  applyAdminFlag(user);
  acceptPendingInvites(user);
  if (!listDocuments(user.id).length) createDocument(user.id, 'My Nous');
}

/** Attach every pending invitation addressed to this user's email. */
export function acceptPendingInvites(user) {
  const rows = db.prepare('SELECT document_id, role FROM document_invites WHERE lower(email) = lower(?) AND accepted_at IS NULL').all(user.email);
  const now = Date.now();
  for (const r of rows) {
    db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(r.document_id, user.id, r.role || 'editor', now);
    db.prepare('UPDATE document_invites SET accepted_at = ? WHERE document_id = ? AND lower(email) = lower(?)').run(now, r.document_id, user.email);
  }
}

/** A username derived from `base` that is not taken yet. */
export function uniqueUsername(base) {
  const cleaned = String(base || '').replace(/[^\w\u4e00-\u9fa5.-]/g, '').slice(0, 24) || 'user';
  let candidate = cleaned;
  let n = 1;
  while (db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
    candidate = (cleaned.slice(0, 20) + '_' + (++n)).slice(0, 32);
  }
  return candidate;
}

/** A reserved `@oauth.invalid` address for providers that expose no email. */
export function uniqueOAuthEmail(provider, providerUserId) {
  const safeId = String(providerUserId || crypto.randomBytes(6).toString('hex')).replace(/[^\w.-]/g, '').slice(0, 40)
    || crypto.randomBytes(6).toString('hex');
  let candidate = provider + '-' + safeId + '@oauth.invalid';
  let n = 1;
  while (db.prepare('SELECT id FROM users WHERE email = ?').get(candidate)) {
    candidate = provider + '-' + safeId + '.' + (++n) + '@oauth.invalid';
  }
  return candidate;
}

/** Total number of account rows, used by the admin user list pager. */
export function countUsers() {
  return db.prepare('SELECT count(*) AS n FROM users').get().n;
}

/**
 * One page of accounts for the admin dashboard, newest first. `lastLoginAt` is
 * the creation time of the newest session, so it is null for an account that
 * never signed in (e.g. a registration still waiting for its link).
 *
 * The rows include guests on purpose: the dashboard shows and distinguishes
 * every role, and guest addresses are synthetic `@guest.invalid` placeholders.
 */
export function listUsersPage({ limit = 20, offset = 0 } = {}) {
  const rows = db.prepare(
    `SELECT u.id, u.email, u.username, u.created_at, u.email_verified, u.email_verified_at,
            u.is_admin, u.password_set, u.is_guest, u.guest_expires_at, u.unverified_expires_at,
            (SELECT max(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login_at
     FROM users u ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`
  ).all(limit, offset);
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    username: row.username,
    createdAt: row.created_at,
    emailVerified: !!row.email_verified,
    emailVerifiedAt: row.email_verified_at || null,
    isAdmin: !!row.is_admin,
    isGuest: !!row.is_guest,
    passwordSet: !!row.password_set,
    guestExpiresAt: row.guest_expires_at || null,
    unverifiedExpiresAt: row.unverified_expires_at || null,
    lastLoginAt: row.last_login_at || null
  }));
}

/** Remember the account's UI language so later emails match the user's choice. */
export function setUserLang(userId, lang) {
  const value = normalizeLang(lang);
  if (!value) return null;
  db.prepare('UPDATE users SET lang = ? WHERE id = ? AND (lang IS NULL OR lang <> ?)').run(value, userId, value);
  return value;
}

/**
 * Delete email registrations that never clicked the confirmation link before
 * their grace period ran out: account, owned documents, tokens, sessions and
 * third-party links all go away. Feedback rows are kept on purpose.
 */
export function sweepUnverifiedAccounts(now) {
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
