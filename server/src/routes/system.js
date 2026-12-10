// Health, provider discovery and the HTML entry points.
import fs from 'node:fs';
import path from 'node:path';
import {
  GUEST_ENABLED,
  GUEST_TTL_HOURS,
  UNVERIFIED_TTL_HOURS,
  emailVerificationEnabled,
  webDir
} from '../config.js';
import { currentUser } from '../auth/session.js';
import { oauthProviderList } from '../services/oauth.js';

/** Serve an HTML page without letting the browser cache the decision. */
function sendHtmlPage(reply, filename) {
  reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  reply.type('text/html; charset=utf-8');
  return reply.send(fs.readFileSync(path.join(webDir, filename)));
}

export function registerSystemRoutes(app) {
  app.get('/api/health', async () => ({
    ok: true,
    emailVerification: emailVerificationEnabled(),
    guest: GUEST_ENABLED,
    guestTtlHours: GUEST_TTL_HOURS,
    unverifiedTtlHours: UNVERIFIED_TTL_HOURS,
    oauthProviders: oauthProviderList().map((p) => p.id)
  }));

  // Providers the login card may render as buttons. Never includes client secrets.
  app.get('/api/auth/providers', async () => ({ providers: oauthProviderList() }));

  // `/` is the public landing page: introduction, trial link, login/register card
  // and subscription placeholders. Only a real (non-guest) account goes straight
  // to the editor: a guest sandbox is a visitor, so it still sees the landing
  // page and reaches its workspace through /try.
  app.get('/', async (req, reply) => {
    const user = currentUser(req);
    if (user && !user.isGuest) return sendHtmlPage(reply, 'index.html');
    return sendHtmlPage(reply, 'landing.html');
  });
  // The editor requires a session. Signed-out visitors go to the landing page,
  // which is the only place with a sign-in/register form.
  app.get('/app', async (req, reply) => {
    if (!currentUser(req)) return reply.redirect('/', 302);
    return sendHtmlPage(reply, 'index.html');
  });
  app.get('/app/', async (req, reply) => reply.redirect('/app', 302));

  // /try — the same application, but a visitor without an account gets a sandbox
  // session instead of the login page (the client detects this path and calls
  // POST /api/guest/session). When the sandbox is disabled the path just redirects.
  if (GUEST_ENABLED) {
    app.get('/try', async (req, reply) => sendHtmlPage(reply, 'index.html'));
    app.get('/try/', async (req, reply) => reply.redirect('/try', 302));
  } else {
    app.get('/try', async (req, reply) => reply.redirect('/', 302));
    app.get('/try/', async (req, reply) => reply.redirect('/', 302));
  }

  // The web root is the repository's web/ directory. A source checkout also
  // contains test harness files there; they are not part of the app and must not
  // be downloadable. (The Docker image already excludes them.) admin.html is
  // served only through the guarded /admin route.
  for (const blocked of ['/tests', '/tests/*', '/run-tests.sh', '/README.md', '/admin.html']) {
    app.get(blocked, async (req, reply) => reply.code(404).send({ error: 'not found' }));
  }
}
