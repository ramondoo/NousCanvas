// Snapshot history routes (read-only: commit, list, detail).
import { MAX_SNAPSHOTS_PER_DOC } from '../config.js';
import { requireDoc } from '../services/access.js';
import { commitSnapshot, getSnapshot, listSnapshots, restoreSnapshot } from '../services/snapshots.js';

export function registerSnapshotRoutes(app) {
  app.post('/api/documents/:docId/snapshots', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    let result;
    try {
      result = commitSnapshot(docId, req.body && req.body.message, access.user);
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'commit failed' });
    }
    if (!result.ok) {
      if (result.code === 'document_not_found') return reply.code(404).send({ error: 'document not found' });
      if (result.code === 'message_invalid') return reply.code(400).send({ error: 'message required (<=200 chars)' });
      if (result.code === 'snapshot_limit') return reply.code(409).send({ error: 'snapshot limit reached (max ' + MAX_SNAPSHOTS_PER_DOC + ')' });
      return reply.code(500).send({ error: 'commit failed' });
    }
    return result.snapshot;
  });

  app.get('/api/documents/:docId/snapshots', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const before = Number(req.query.before) || 0;
    return { snapshots: listSnapshots(docId, { limit, before }) };
  });

  app.get('/api/documents/:docId/snapshots/:id', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    const snapshot = getSnapshot(docId, String(req.params.id || ''));
    if (!snapshot) return reply.code(404).send({ error: 'snapshot not found' });
    return snapshot;
  });

  // Restore a snapshot into the working copy. Any member with write access may
  // do this; the client is responsible for confirming the overwrite.
  app.post('/api/documents/:docId/snapshots/:id/restore', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    let result;
    try {
      result = restoreSnapshot(docId, String(req.params.id || ''));
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'restore failed' });
    }
    if (!result.ok) {
      if (result.code === 'snapshot_not_found') return reply.code(404).send({ error: 'snapshot not found' });
      if (result.code === 'document_not_found') return reply.code(404).send({ error: 'document not found' });
      return reply.code(500).send({ error: 'snapshot is invalid' });
    }
    return result;
  });
}
