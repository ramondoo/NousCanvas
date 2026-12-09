// Document access control.
import { db } from '../db.js';
import { requireUser } from '../auth/session.js';

/** Membership row for a user/document pair, or null when there is no access. */
export function docAccessFor(userId, docId) {
  if (!userId || !docId) return null;
  return db.prepare(
    `SELECT d.id, d.title, d.owner_id, d.revision, d.updated_at, m.role
     FROM documents d JOIN document_members m ON m.document_id = d.id
     WHERE d.id = ? AND m.user_id = ?`
  ).get(docId, userId) || null;
}

/**
 * Route guard: authenticate, then require membership (and ownership when
 * `ownerOnly`). Sends the error response and returns null on failure.
 */
export function requireDoc(req, reply, docId, ownerOnly) {
  const user = requireUser(req, reply);
  if (!user) return null;
  const row = docAccessFor(user.id, docId);
  if (!row) { reply.code(403).send({ error: 'no access to this document' }); return null; }
  if (ownerOnly && row.role !== 'owner') { reply.code(403).send({ error: 'owner only' }); return null; }
  return { user, doc: row, role: row.role };
}
