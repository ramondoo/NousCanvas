// Version history routes (read-only: commit, list, detail).
import { MAX_VERSIONS_PER_DOC } from '../config.js';
import { requireDoc } from '../services/access.js';
import { commitVersion, getVersion, listVersions, restoreVersion } from '../services/versions.js';

export function registerVersionRoutes(app) {
  app.post('/api/documents/:docId/versions', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    let result;
    try {
      result = commitVersion(docId, req.body && req.body.message, access.user);
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'commit failed' });
    }
    if (!result.ok) {
      if (result.code === 'document_not_found') return reply.code(404).send({ error: 'document not found' });
      if (result.code === 'message_invalid') return reply.code(400).send({ error: 'message required (<=200 chars)' });
      if (result.code === 'version_limit') return reply.code(409).send({ error: 'version limit reached (max ' + MAX_VERSIONS_PER_DOC + ')' });
      return reply.code(500).send({ error: 'commit failed' });
    }
    return result.version;
  });

  app.get('/api/documents/:docId/versions', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const before = Number(req.query.before) || 0;
    return { versions: listVersions(docId, { limit, before }) };
  });

  app.get('/api/documents/:docId/versions/:id', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    const version = getVersion(docId, String(req.params.id || ''));
    if (!version) return reply.code(404).send({ error: 'version not found' });
    return version;
  });

  // Restore a snapshot into the working copy. Any member with write access may
  // do this; the client is responsible for confirming the overwrite.
  app.post('/api/documents/:docId/versions/:id/restore', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    let result;
    try {
      result = restoreVersion(docId, String(req.params.id || ''));
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'restore failed' });
    }
    if (!result.ok) {
      if (result.code === 'version_not_found') return reply.code(404).send({ error: 'version not found' });
      if (result.code === 'document_not_found') return reply.code(404).send({ error: 'document not found' });
      return reply.code(500).send({ error: 'version snapshot is invalid' });
    }
    return result;
  });
}
