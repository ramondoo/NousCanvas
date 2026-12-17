// Application assembly: create the Fastify instance, install cross-cutting
// hooks, register every route group and attach the collaboration socket.
//
// Keeping composition here (rather than in server.js) means the whole HTTP
// surface can be created without listening on a port, e.g. for tests.
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import crypto from 'node:crypto';
import { behindProxy, webDir } from './config.js';
import { useLogger } from './lib/logger.js';
import { registerSecurityHeaders } from './security/headers.js';
import { reconcileUploads } from './services/uploads.js';
import { recordVisit } from './services/visits.js';
import { currentUser, cookieSecureSuffix } from './auth/session.js';
import { parseCookies } from './lib/util.js';
import { LANG_COOKIE, langCookieValue, normalizeLang, requestLang } from './lib/lang.js';
import { attachWebSocket } from './realtime/ws.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { registerFeedbackRoutes } from './routes/feedback.js';
import { registerGuestRoutes } from './routes/guest.js';
import { registerNodeRoutes } from './routes/nodes.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerSnapshotRoutes } from './routes/snapshots.js';

export async function createApp() {
  const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024, trustProxy: behindProxy });
  // Background services (CRDT persistence, sockets) log through this sink.
  useLogger(app.log);

  registerSecurityHeaders(app);

  // Visit counter: one row per successfully rendered entry page (PV). A random
  // first-party cookie identifies the browser for the UV count; only its SHA-256
  // hash is stored, so no address or account identity is kept for anonymous
  // visitors. Assets and API traffic never inflate the numbers, and redirects
  // (signed-out /editor, non-admin /admin) do not count as visits.
  const VISIT_ROUTES = new Set(['/', '/editor', '/try', '/admin']);
  const VISIT_COOKIE = 'nouscanvas_vid';
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'GET') return;
    const route = req.routeOptions && req.routeOptions.url;
    if (!VISIT_ROUTES.has(route)) return;
    req._visitPath = route;
    const known = parseCookies(req.headers && req.headers.cookie)[VISIT_COOKIE];
    if (/^[a-f0-9]{32}$/.test(String(known || ''))) {
      req._visitorId = known;
      return;
    }
    // UV needs a stable key across page loads. The value is random and opaque;
    // the database only ever sees hashToken(value).
    const visitor = crypto.randomBytes(16).toString('hex');
    req._visitorId = visitor;
    reply.header('Set-Cookie', VISIT_COOKIE + '=' + visitor +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + 365 * 24 * 3600 + cookieSecureSuffix());
  });
  app.addHook('onResponse', async (req, reply) => {
    if (!req._visitPath || reply.statusCode !== 200) return;
    recordVisit(req._visitPath, currentUser(req), req._visitorId);
  });
  // Language cookie: the first page visit pins the browser's language
  // (Accept-Language) into nouscanvas_lang so every page, reload and sign-in /
  // sign-out keeps the same language. An existing cookie is never overridden,
  // and an explicit ?lang= switch is left to the page route that sets it.
  const appendSetCookie = (reply, cookie) => {
    if (!cookie) return;
    const prev = reply.getHeader('Set-Cookie');
    if (!prev) reply.header('Set-Cookie', cookie);
    else reply.header('Set-Cookie', Array.isArray(prev) ? prev.concat(cookie) : [prev, cookie]);
  };
  const PAGE_PATHS = new Set([
    '/', '/editor', '/editor/', '/try', '/try/', '/admin', '/admin/',
    '/features', '/features/', '/developer', '/developer/', '/developers'
  ]);
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return;
    const url = String(req.url || '');
    const pathname = url.split('?')[0];
    if (!PAGE_PATHS.has(pathname) && !pathname.startsWith('/features/')) return;
    const query = url.indexOf('?') >= 0 ? url.slice(url.indexOf('?') + 1) : '';
    const langParam = query.split('&').find((p) => p.startsWith('lang='));
    if (langParam) {
      let explicit = '';
      try { explicit = decodeURIComponent(langParam.slice(5)); } catch (e) { explicit = ''; }
      if (normalizeLang(explicit)) return;
    }
    const cookies = parseCookies(req.headers && req.headers.cookie);
    if (cookies[LANG_COOKIE]) return;
    appendSetCookie(reply, langCookieValue(requestLang(req), cookieSecureSuffix()));
  });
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
  registerNodeRoutes(app);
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
