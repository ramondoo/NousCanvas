// Account lifecycle: activation, pending invites, unique handles and cleanup.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { applyAdminFlag } from '../auth/roles.js';
import {
  claimLegacyShared,
  createDocument,
  deleteDocumentData,
  listDocuments
} from './documents.js';

/**
 * Turn a freshly proven account into a fully usable one: promote admins, accept
 * invitations addressed to it, adopt the legacy shared map and make sure the
 * account owns at least one document.
 */
export function activateUser(user) {
  const now = Date.now();
  db.prepare('UPDATE users SET email_verified = 1, email_verified_at = ?, unverified_expires_at = NULL WHERE id = ?').run(now, user.id);
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(user.id);
  applyAdminFlag(user);
  acceptPendingInvites(user);
  claimLegacyShared(user.id);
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
