// Application assembly: create the Fastify instance, install cross-cutting
// hooks, register every route group and attach the collaboration socket.
//
// Keeping composition here (rather than in server.js) means the whole HTTP
// surface can be created without listening on a port, e.g. for tests.
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { behindProxy, webDir } from './config.js';
import { useLogger } from './lib/logger.js';
import { registerSecurityHeaders } from './security/headers.js';
import { reconcileUploads } from './services/uploads.js';
import { attachWebSocket } from './realtime/ws.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { registerFeedbackRoutes } from './routes/feedback.js';
import { registerGuestRoutes } from './routes/guest.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerSnapshotRoutes } from './routes/snapshots.js';

export async function createApp() {
  const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024, trustProxy: behindProxy });
  // Background services (CRDT persistence, sockets) log through this sink.
  useLogger(app.log);

  registerSecurityHeaders(app);
  // Reconcile upload files with their ownership rows before serving requests.
  const uploads = reconcileUploads();
  if (uploads.removedRows || uploads.recovered || uploads.orphaned) {
    app.log.warn({ uploads }, '[uploads] reconciled storage with database');
  }

  registerSystemRoutes(app);
  registerAuthRoutes(app);
  registerOAuthRoutes(app);
  registerGuestRoutes(app);
  registerDocumentRoutes(app);
  registerSnapshotRoutes(app);
  registerFeedbackRoutes(app);
  registerAiRoutes(app);
  registerAdminRoutes(app);

  await app.register(fastifyStatic, { root: webDir, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    // if (req.url === '/api' || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    // Every page is an explicit route (/ , /editor, /try, /admin) and web/ is
    // served by @fastify/static, so an unknown path is a real 404. Answering with
    // the landing page and 200 would make every mistyped URL indexable, hide
    // broken links, and return HTML for things like /favicon.ico.
    reply.code(404).type('text/html; charset=utf-8');
    return reply.send('<!doctype html><meta charset="utf-8"><title>404 Not Found</title>'
      + '<p style="font:14px system-ui;padding:24px">404 Not Found · <a href="/">返回首页 / Home</a></p>');
  });

  attachWebSocket(app);
  return app;
}
