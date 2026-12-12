// Server-side CRDT state: one Y.Doc per document plus debounced persistence.
//
// The server never stores Yjs binaries in snapshots; it projects each Y.Doc back
// to the portable JSON document shape and saves that.
import * as Y from 'yjs';
import { createYDoc, projectYDoc } from '../../../shared/yjs-model.js';
import { db, currentRevision, readDocument } from '../db.js';
import { logError } from '../lib/logger.js';
import { broadcastToDoc } from './bus.js';

const ydocs = new Map();
const ydocTimers = new Map();

/** Base64-encode a Yjs update for the JSON WebSocket protocol. */
export function b64(update) {
  return Buffer.from(update).toString('base64');
}

/**
 * Lazily create the room's Y.Doc.
 *
 * Important: do NOT hydrate from DB here. Clients may also have hydrated the
 * same JSON; two independent hydrations create conflicting Y.Map entries. The
 * first yjs-sync decides (see hydrateYDocIfMissing and the WS handler).
 */
export function ensureYDoc(docId) {
  if (ydocs.has(docId)) return ydocs.get(docId);
  const y = createYDoc(Y, null);
  ydocs.set(docId, y);
  return y;
}

/** True when the server already holds CRDT state for a document. */
export function hasYDoc(docId) {
  return ydocs.has(docId);
}

/** Hydrate the server Y.Doc from stored JSON, unless a client won the race. */
export function hydrateYDocIfMissing(docId, content) {
  if (ydocs.has(docId)) return ydocs.get(docId);
  const y = createYDoc(Y, content);
  ydocs.set(docId, y);
  return y;
}

/**
 * Replace the server Y.Doc with a fresh one built from `content`.
 * Used by snapshot restore: the snapshot becomes the new canonical state and
 * every connected client is told to reset its local CRDT cache.
 */
export function replaceYDoc(docId, content) {
  destroyYDoc(docId);
  const y = createYDoc(Y, content);
  ydocs.set(docId, y);
  return y;
}

/** Drop a document's Y.Doc and any pending persistence timer. */
export function destroyYDoc(docId) {
  const timer = ydocTimers.get(docId);
  if (timer) { clearTimeout(timer); ydocTimers.delete(docId); }
  const y = ydocs.get(docId);
  if (y) { ydocs.delete(docId); try { y.destroy(); } catch {} }
}

/**
 * An empty Y.Doc encodes to a non-empty 2-byte update, so inspect the decoded
 * update rather than only checking its length.
 */
export function updateHasYState(update) {
  if (!update || !update.length) return false;
  try {
    const decoded = Y.decodeUpdate(update);
    if (decoded.structs && decoded.structs.length) return true;
    return !!(decoded.ds && decoded.ds.clients && decoded.ds.clients.size);
  } catch {
    return update.length > 0;
  }
}

/** Project the current Y.Doc and store it, bumping the revision. */
export function persistYDoc(docId) {
  const timer = ydocTimers.get(docId);
  if (timer) { clearTimeout(timer); ydocTimers.delete(docId); }
  const content = projectYDoc(ensureYDoc(docId));
  const now = Date.now();
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get(docId);
  // Never overwrite a valid document with an empty projection. This can happen
  // if a client sends a content-less Y.Doc before the server has hydrated the
  // document from SQLite.
  if (!prev || !content.rootId || !content.nodes[content.rootId]) {
    return { revision: prev ? prev.revision : 0, updatedAt: now, content };
  }
  const revision = (prev.revision || 0) + 1;
  db.prepare('UPDATE documents SET schema_version = 1, content = ?, revision = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(content), revision, now, docId);
  broadcastToDoc(docId, { type: 'doc', docId, revision, updatedAt: now, crdt: true });
  return { revision, updatedAt: now, content };
}

/** Debounce persistence (120 ms) so a burst of updates becomes one write. */
export function schedulePersistY(docId) {
  if (ydocTimers.has(docId)) return;
  const timer = setTimeout(() => {
    ydocTimers.delete(docId);
    try { persistYDoc(docId); } catch (e) { logError(e); }
  }, 120);
  ydocTimers.set(docId, timer);
}

/**
 * Merge a client update into the room's Y.Doc, broadcast only the resulting
 * delta and schedule persistence. Returns the delta.
 */
export function applyClientYUpdate(docId, update, connId) {
  const y = ensureYDoc(docId);
  const before = Y.encodeStateVector(y);
  Y.applyUpdate(y, update, 'remote');
  const diff = Y.encodeStateAsUpdate(y, before);
  if (diff.length) {
    schedulePersistY(docId);
    broadcastToDoc(docId, { type: 'yjs-update', docId, update: b64(diff), connId });
  }
  return diff;
}

/**
 * The freshest document view: the live Y.Doc when it is loaded (it may hold
 * updates that have not been debounced to SQLite yet), otherwise the DB row.
 */
export function readCurrentDocument(docId) {
  if (!ydocs.has(docId)) {
    const row = readDocument(docId);
    return {
      schemaVersion: row.schemaVersion,
      revision: row.revision,
      updatedAt: row.updatedAt,
      content: row.content && row.content.rootId ? row.content : null
    };
  }
  const y = ydocs.get(docId);
  const content = projectYDoc(y);
  const row = db.prepare('SELECT revision, updated_at FROM documents WHERE id = ?').get(docId);
  return {
    schemaVersion: 1,
    revision: row ? row.revision : 0,
    updatedAt: row ? row.updated_at : 0,
    content: content.rootId ? content : null
  };
}

/** Revision counter from the database (kept next to the CRDT state API). */
export { currentRevision };
