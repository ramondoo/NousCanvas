// User feedback: the editor's bug/feedback form and the admin inbox.
//
// `docId` / `docTitle` / `page` are diagnostic context captured when the form was
// submitted, not references: the document may be deleted later (feedback rows are
// kept on purpose) and `docId` is never validated, so it must not gate anything.
import { db } from '../db.js';
import { newId } from '../lib/util.js';

const MAX_MESSAGE = 4000;

/** Store one feedback row. Returns `{ ok, id }` or `{ error, status }`. */
export function createFeedback(user, req, body) {
  const message = String((body && body.message) || '').trim().slice(0, MAX_MESSAGE);
  if (message.length < 2) return { error: 'feedback message required', status: 400 };
  const id = newId('fb_');
  db.prepare(
    'INSERT INTO feedback (id, user_id, email, doc_id, doc_title, page, user_agent, message, created_at)' +
    ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    user.id,
    user.email,
    String((body && body.docId) || '').slice(0, 120),
    String((body && body.docTitle) || '').slice(0, 200),
    String((body && body.page) || '').slice(0, 500),
    String((req && req.headers && req.headers['user-agent']) || '').slice(0, 400),
    message,
    Date.now()
  );
  return { ok: true, id };
}

/**
 * Newest-first page. The cursor is `(createdAt, id)`: submissions can share a
 * millisecond, and a plain `created_at < ?` would silently skip those rows.
 */
export function listFeedback({ limit, before, beforeId }) {
  const rows = before
    ? db.prepare(
      'SELECT * FROM feedback WHERE created_at < ? OR (created_at = ? AND id < ?)' +
      ' ORDER BY created_at DESC, id DESC LIMIT ?'
    ).all(before, before, String(beforeId || ''), limit)
    : db.prepare('SELECT * FROM feedback ORDER BY created_at DESC, id DESC LIMIT ?').all(limit);
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    email: row.email,
    docId: row.doc_id,
    docTitle: row.doc_title,
    page: row.page,
    userAgent: row.user_agent,
    message: row.message,
    createdAt: row.created_at
  }));
}
