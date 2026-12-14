// Node-level HTTP API for modifying a mind map: add, update/move and delete.
//
// This file is only the HTTP edge: session/membership check, body parsing and
// error-code → status mapping. Tree rules live in lib/document-model.js and
// persistence/realtime sync in services/nodes.js, so the same operations can be
// reused by importers, AI tools or a future batch endpoint.
import { requireDoc } from '../services/access.js';
import { addDocumentNode, deleteDocumentNode, updateDocumentNode } from '../services/nodes.js';

const STATUS = {
  document_not_found: 404,
  node_not_found: 404,
  parent_not_found: 404,
  duplicate_id: 409,
  root_immovable: 409,
  root_not_deletable: 409,
  node_limit: 409,
  document_too_large: 413
};

function sendError(reply, result) {
  return reply.code(STATUS[result.code] || 400).send({
    error: result.error || result.code,
    code: result.code
  });
}

// Same identity headers as PUT /content, so a caller that also holds a
// WebSocket connection to the document can have its own echo suppressed.
function editMeta(req) {
  return {
    clientId: String(req.headers['x-client-id'] || ''),
    connId: String(req.headers['x-conn-id'] || '')
  };
}

export function registerNodeRoutes(app) {
  app.post('/api/documents/:docId/nodes', async (req, reply) => {
    const docId = String(req.params.docId || '');
    if (!requireDoc(req, reply, docId)) return;
    const result = addDocumentNode(docId, req.body || {}, editMeta(req));
    if (!result.ok) return sendError(reply, result);
    reply.code(201);
    return { ok: true, node: result.node, revision: result.revision, updatedAt: result.updatedAt };
  });

  app.patch('/api/documents/:docId/nodes/:nodeId', async (req, reply) => {
    const docId = String(req.params.docId || '');
    if (!requireDoc(req, reply, docId)) return;
    const result = updateDocumentNode(docId, String(req.params.nodeId || ''), req.body || {}, editMeta(req));
    if (!result.ok) return sendError(reply, result);
    return { ok: true, node: result.node, revision: result.revision, updatedAt: result.updatedAt };
  });

  app.delete('/api/documents/:docId/nodes/:nodeId', async (req, reply) => {
    const docId = String(req.params.docId || '');
    if (!requireDoc(req, reply, docId)) return;
    const result = deleteDocumentNode(docId, String(req.params.nodeId || ''), editMeta(req));
    if (!result.ok) return sendError(reply, result);
    return { ok: true, deleted: result.deleted, revision: result.revision, updatedAt: result.updatedAt };
  });
}
