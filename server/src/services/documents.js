// Document domain service: creation, listing, deletion and content writes.
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { syncDocToY } from '../../../shared/yjs-model.js';
import { MAX_DOC_JSON_BYTES, uploadsDir } from '../config.js';
import { db } from '../db.js';
import { validDocContent } from '../lib/document-content.js';
import { newId } from '../lib/util.js';
import { broadcastToDoc, closeRoom } from '../realtime/bus.js';
import { b64, destroyYDoc, ensureYDoc, readCurrentDocument } from '../realtime/crdt.js';

/** A minimal one-node document for a freshly created map. */
export function defaultContent(title) {
  const t = String(title || '新文档').slice(0, 120);
  return { rootId: 'root', nodes: { root: { id: 'root', parentId: null, text: t, children: [], refs: [], collapsed: false, post: '' } } };
}

/**
 * Shared insert used by both the regular "new document" flow and the guest
 * sandbox (which seeds a starter tree instead of a bare root node).
 */
export function insertDocument(userId, title, content) {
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

/** Create an empty document owned by `userId`. */
export function createDocument(userId, title) {
  return insertDocument(userId, title, null);
}

/** Give the pre-accounts `shared` document to the first account that signs in. */
export function claimLegacyShared(userId) {
  const row = db.prepare("SELECT id, owner_id, title FROM documents WHERE id = 'shared'").get();
  if (!row || row.owner_id) return false;
  const now = Date.now();
  db.prepare("UPDATE documents SET owner_id = ?, title = COALESCE(title, 'My Nous') WHERE id = 'shared' AND owner_id IS NULL").run(userId);
  db.prepare("INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES ('shared', ?, 'owner', ?)").run(userId, now);
  return true;
}

/** Root node text of a stored document, used as the user-visible title. */
export function rootTitleFromContent(content) {
  try {
    const d = JSON.parse(content || 'null');
    const root = d && d.nodes && d.nodes[d.rootId];
    const text = root && String(root.text == null ? '' : root.text).trim();
    return text ? text.slice(0, 120) : '';
  } catch {
    return '';
  }
}

/** Every document the user is a member of, newest first. */
export function listDocuments(userId) {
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

/** Remove a document, its versions, memberships, invites and uploaded files. */
export function deleteDocumentData(docId) {
  destroyYDoc(docId);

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

  // Tell clients in the room and close their sockets.
  closeRoom(docId, { type: 'doc-deleted', docId });
  return { uploads: uploads.length };
}

/**
 * Persist a full JSON document (legacy PUT path) and mirror the change into the
 * room's Y.Doc so connected CRDT clients converge on the same state.
 */
export function saveDocumentContent(docId, content, schemaVersion, clientId, connId) {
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

/** Validate and store a document body; shared by both PUT endpoints. */
export function putDocumentContent(req, reply, docId) {
  const body = req.body || {};
  const content = body.content;
  if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
  let json;
  try { json = JSON.stringify(content); } catch { return reply.code(400).send({ error: 'invalid document' }); }
  if (json.length > MAX_DOC_JSON_BYTES) return reply.code(413).send({ error: 'document too large' });
  return saveDocumentContent(docId, content, body.schemaVersion, req.headers['x-client-id'], req.headers['x-conn-id']);
}

/** Payload shared by GET /api/documents/:docId/content and legacy GET /api/document. */
export function documentPayload(docId, access, fallbackTitle) {
  return { ...readCurrentDocument(docId), docId, title: access.doc.title || fallbackTitle, role: access.role };
}
