// Node-level map editing service.
//
// Reads the freshest document view (the live Y.Doc projection when a room is
// open, otherwise the DB row), applies one pure mutation from
// lib/document-model.js to a working copy, then persists through the same
// saveDocumentContent() path as PUT /content. That reuse is what keeps the DB
// revision, the server Y.Doc and every connected editor in sync.
import { MAX_DOC_JSON_BYTES, MAX_DOC_NODES } from '../config.js';
import { validDocContent } from '../lib/document-content.js';
import { addNode, cloneContent, deleteSubtree, updateNode } from '../lib/document-model.js';
import { readCurrentDocument } from '../realtime/crdt.js';
import { saveDocumentContent } from './documents.js';

function fail(code, error) {
  return { ok: false, code, error };
}

/** Load a mutable working copy of the current document content. */
function loadContent(docId) {
  const current = readCurrentDocument(docId);
  const content = current.content;
  if (!content || typeof content.rootId !== 'string' || !content.nodes) {
    return fail('document_not_found', 'document not found');
  }
  return { ok: true, content: cloneContent(content) };
}

/** Validate the mutated document, persist it and broadcast the change. */
function persist(docId, content, extra, meta) {
  if (!validDocContent(content)) return fail('invalid_document', 'resulting document is invalid');
  let json;
  try { json = JSON.stringify(content); } catch { return fail('invalid_document', 'resulting document is invalid'); }
  if (json.length > MAX_DOC_JSON_BYTES) {
    return fail('document_too_large', 'document too large (max ' + MAX_DOC_JSON_BYTES + ' bytes)');
  }
  const saved = saveDocumentContent(docId, content, 1, meta && meta.clientId, meta && meta.connId);
  return { ok: true, ...extra, revision: saved.revision, updatedAt: saved.updatedAt };
}

export function addDocumentNode(docId, input, meta) {
  const loaded = loadContent(docId);
  if (!loaded.ok) return loaded;
  if (Object.keys(loaded.content.nodes).length >= MAX_DOC_NODES) {
    return fail('node_limit', 'node limit reached (max ' + MAX_DOC_NODES + ')');
  }
  const result = addNode(loaded.content, input);
  if (!result.ok) return result;
  return persist(docId, loaded.content, { node: result.node }, meta);
}

export function updateDocumentNode(docId, nodeId, patch, meta) {
  const loaded = loadContent(docId);
  if (!loaded.ok) return loaded;
  const result = updateNode(loaded.content, nodeId, patch);
  if (!result.ok) return result;
  return persist(docId, loaded.content, { node: result.node }, meta);
}

export function deleteDocumentNode(docId, nodeId, meta) {
  const loaded = loadContent(docId);
  if (!loaded.ok) return loaded;
  const result = deleteSubtree(loaded.content, nodeId);
  if (!result.ok) return result;
  return persist(docId, loaded.content, { deleted: result.deleted }, meta);
}
