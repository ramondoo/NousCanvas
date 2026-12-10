// Application assembly: create the Fastify instance, install cross-cutting
// hooks, register every route group and attach the collaboration socket.
//
// Keeping composition here (rather than in server.js) means the whole HTTP
// surface can be created without listening on a port, e.g. for tests.
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { trustProxy, webDir } from './config.js';
import { useLogger } from './lib/logger.js';
import { registerSecurityHeaders } from './security/headers.js';
import { reconcileUploads } from './services/uploads.js';
import { attachWebSocket } from './realtime/ws.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { registerGuestRoutes } from './routes/guest.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerVersionRoutes } from './routes/versions.js';

export async function createApp() {
  const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024, trustProxy });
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
  registerVersionRoutes(app);
  registerAiRoutes(app);
  registerAdminRoutes(app);

  await app.register(fastifyStatic, { root: webDir, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('landing.html');
  });

  attachWebSocket(app);
  return app;
}
