// Snapshot history: commit a snapshot, list and fetch snapshots.
//
// Snapshots are compressed document JSON (never Yjs binaries), so a snapshot can
// be inspected and diffed without any CRDT machinery.
import zlib from 'node:zlib';
import { MAX_SNAPSHOTS_PER_DOC } from '../config.js';
import { db } from '../db.js';
import { validDocContent } from '../lib/document-content.js';
import { sha256, stableStringify } from '../lib/util.js';
import { broadcastToDoc, bumpRoomEpoch } from '../realtime/bus.js';
import { readCurrentDocument, replaceYDoc } from '../realtime/crdt.js';

/** Node/post/added/removed/changed counters stored with a snapshot. */
export function computeStats(doc, parent) {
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

/** API shape of a `snapshots` row (without the document body). */
export function rowMeta(row) {
  let stats = {};
  try { stats = JSON.parse(row.stats_json || '{}'); } catch {}
  return { id: row.id, seq: row.seq, parentId: row.parent_id, hash: row.hash, message: row.message, authorId: row.author_id, authorName: row.author_name, createdAt: row.created_at, revision: row.revision, stats };
}

/**
 * Snapshot the freshest document state.
 * Returns `{ ok: true, snapshot }` or `{ ok: false, code }` for handled errors;
 * storage failures throw so the route can answer 500.
 */
export function commitSnapshot(docId, rawMessage, author) {
  const current = readCurrentDocument(docId);
  if (!current.content || typeof current.content.rootId !== 'string' || !current.content.nodes) {
    return { ok: false, code: 'document_not_found' };
  }
  const message = String(rawMessage || '').trim();
  if (!message || message.length > 200) return { ok: false, code: 'message_invalid' };
  const authorId = author.id;
  const authorName = author.username;
  const now = Date.now();
  try {
    db.exec('BEGIN IMMEDIATE');
    const prev = db.prepare('SELECT id, seq, doc_json FROM snapshots WHERE document_id = ? ORDER BY seq DESC LIMIT 1').get(docId);
    const seq = (prev ? prev.seq : 0) + 1;
    if (seq > MAX_SNAPSHOTS_PER_DOC) {
      db.exec('ROLLBACK');
      return { ok: false, code: 'snapshot_limit' };
    }
    const parentId = prev ? prev.id : null;
    let parentDoc = null;
    if (prev) {
      try { parentDoc = JSON.parse(zlib.gunzipSync(prev.doc_json).toString('utf8')); } catch {}
    }
    const content = current.content;
    const hash = sha256(stableStringify(content)).slice(0, 12);
    const id = 's_' + seq + '_' + hash.slice(0, 8);
    const stats = computeStats(content, parentDoc);
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(content)));
    db.prepare(
      `INSERT INTO snapshots (id, document_id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, doc_json, stats_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, docId, seq, parentId, hash, message, authorId, authorName, now, current.revision, gz, JSON.stringify(stats));
    db.exec('COMMIT');
    const snapshot = { id, seq, parentId, hash, message, authorId, authorName, createdAt: now, revision: current.revision, stats };
    broadcastToDoc(docId, { type: 'snapshot', docId, ...snapshot });
    return { ok: true, snapshot };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

/** Newest-first page of snapshot metadata. */
export function listSnapshots(docId, { limit, before }) {
  const rows = before
    ? db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM snapshots WHERE document_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(docId, before, limit)
    : db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM snapshots WHERE document_id = ? ORDER BY seq DESC LIMIT ?').all(docId, limit);
  return rows.map(rowMeta);
}

/** One snapshot including its decompressed document body (null when corrupt). */
export function getSnapshot(docId, id) {
  const row = db.prepare('SELECT * FROM snapshots WHERE document_id = ? AND id = ?').get(docId, id);
  if (!row) return null;
  let doc = null;
  try { doc = JSON.parse(zlib.gunzipSync(row.doc_json).toString('utf8')); } catch {}
  return { ...rowMeta(row), doc };
}

/**
 * Roll the working copy back to a snapshot.
 *
 * This is a destructive operation by design: the snapshot replaces the current
 * document (and the room's Y.Doc), then every connected client is told to reset
 * its local CRDT cache and reload. Snapshots are not modified or appended.
 * Returns `{ ok: false, code }` for handled failures.
 */
export function restoreSnapshot(docId, snapshotId) {
  const row = db.prepare('SELECT id, seq, message, doc_json FROM snapshots WHERE document_id = ? AND id = ?')
    .get(docId, snapshotId);
  if (!row) return { ok: false, code: 'snapshot_not_found' };
  let content = null;
  try { content = JSON.parse(zlib.gunzipSync(row.doc_json).toString('utf8')); } catch {}
  if (!validDocContent(content)) return { ok: false, code: 'snapshot_corrupt' };
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId);
  if (!prev) return { ok: false, code: 'document_not_found' };

  const now = Date.now();
  const revision = (prev.revision || 0) + 1;
  db.prepare('UPDATE documents SET schema_version = 1, content = ?, revision = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(content), revision, now, docId);
  replaceYDoc(docId, content);
  const epoch = bumpRoomEpoch(docId);
  broadcastToDoc(docId, {
    type: 'doc',
    docId,
    revision,
    updatedAt: now,
    restored: true,
    epoch,
    snapshotId: row.id,
    snapshotSeq: row.seq
  });
  return { ok: true, revision, updatedAt: now, content, snapshotId: row.id, snapshotSeq: row.seq };
}
