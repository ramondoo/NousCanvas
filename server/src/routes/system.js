// Liveness/readiness probes, public capabilities and the HTML entry points.
import fs from 'node:fs';
import path from 'node:path';
import {
  GUEST_ENABLED,
  GUEST_TTL_HOURS,
  UNVERIFIED_TTL_HOURS,
  emailVerificationEnabled,
  webDir
} from '../config.js';
import { cookieSecureSuffix, currentUser } from '../auth/session.js';
import { langCookieValue, normalizeLang, requestLang } from '../lib/lang.js';
import { publicBase } from '../security/host.js';
import { liveness, readiness } from '../services/health.js';
import { oauthProviderList } from '../services/oauth.js';
import { FEATURES } from '../content/features.js';
import { renderFeaturePage, renderFeaturesIndex, renderFeatureNotFound } from '../pages/features.js';
import { renderDeveloperPage } from '../pages/developer.js';

// Language-bearing head strings for the public landing page. The markup is
// authored in Chinese, so an English visitor (or a crawler that does not run
// JavaScript) would otherwise be served a Chinese <title>/description.
const LANDING_HEAD = {
  zh: {
    lang: 'zh-CN',
    title: 'Nous Canvas — 在线协作思维导图',
    description: 'Nous Canvas 是一款以思维导图为核心的在线协作知识工作台：无限画布、实时协作、AI 辅助整理、快照历史与文档分享。先试用，再注册。'
  },
  en: {
    lang: 'en',
    title: 'Nous Canvas — Collaborative Mind Maps',
    description: 'Nous Canvas is a collaborative knowledge workspace built around mind maps: infinite canvas, real-time collaboration, AI-assisted organizing, snapshot history and document sharing. Try it first, then sign up.'
  }
};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Rewrite the language-bearing head of the landing page. The client re-applies
 * the visitor's own choice afterwards through the data-i18n attributes; this
 * only makes the raw HTML match the Accept-Language used to fetch it.
 */
function localizeLanding(html, lang) {
  const head = LANDING_HEAD[lang === 'zh' ? 'zh' : 'en'];
  return html
    .replace('<html lang="zh-CN"', '<html lang="' + head.lang + '"')
    .replace(/(<title[^>]*>)[\s\S]*?(<\/title>)/, '$1' + escapeHtml(head.title) + '$2')
    .replace(/(<meta name="description"[^>]*\scontent=")[^"]*(")/, '$1' + escapeHtml(head.description) + '$2');
}

/** Serve an HTML page without letting the browser cache the decision. */
function sendHtmlPage(reply, filename, lang) {
  // HTML is personalized by the nouscanvas_lang cookie and the account; a
  // cached copy would show the previous language until a manual refresh.
  reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  reply.header('Vary', 'Cookie, Accept-Language');
  reply.type('text/html; charset=utf-8');
  let html = fs.readFileSync(path.join(webDir, filename), 'utf8');
  if (filename === 'landing.html') html = localizeLanding(html, lang);
  return reply.send(html);
}

export function registerSystemRoutes(app) {
  // Liveness only: no dependency is touched, so a flaky database or disk can
  // never turn into a restart loop. The Docker HEALTHCHECK points here.
  app.get('/api/health', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return liveness();
  });

  // Readiness: a real dependency check, 503 when the app cannot serve. Point a
  // load balancer (or a human) here; optional features (SMTP, AI) are not part
  // of it on purpose.
  app.get('/api/ready', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const result = readiness();
    return reply.code(result.ok ? 200 : 503).send(result);
  });

  // Public runtime switches for the landing page, the smoke tests and operators.
  // Never holds a secret: OAuth entries are ids only.
  app.get('/api/capabilities', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      emailVerification: emailVerificationEnabled(),
      guest: GUEST_ENABLED,
      guestTtlHours: GUEST_TTL_HOURS,
      unverifiedTtlHours: UNVERIFIED_TTL_HOURS,
      oauthProviders: oauthProviderList().map((p) => p.id)
    };
  });

  // Providers the login card may render as buttons. Never includes client secrets.
  app.get('/api/auth/providers', async () => ({ providers: oauthProviderList() }));

  // `/` is the public landing page: introduction, trial link, login/register card
  // and subscription placeholders. Only a real (non-guest) account goes straight
  // to the editor: a guest sandbox is a visitor, so it still sees the landing
  // page and reaches its workspace through /try.
  app.get('/', async (req, reply) => {
    const user = currentUser(req);
    if (user && !user.isGuest) return sendHtmlPage(reply, 'editor.html');
    return sendHtmlPage(reply, 'landing.html', requestLang(req));
  });

  // Crawler hints. Served dynamically so the sitemap can use the configured
  // public origin; only public pages are listed, the app itself is not.
  app.get('/robots.txt', async (req, reply) => {
    reply.header('Cache-Control', 'public, max-age=3600');
    reply.type('text/plain; charset=utf-8');
    const lines = ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /admin', 'Disallow: /editor'];
    try { lines.push('', 'Sitemap: ' + publicBase(req) + '/sitemap.xml'); } catch (e) { /* no trusted origin */ }
    return lines.join('\n') + '\n';
  });

  app.get('/sitemap.xml', async (req, reply) => {
    let base;
    try { base = publicBase(req); } catch (e) { return reply.code(404).send({ error: 'not found' }); }
    const urls = [base + '/'];
    if (GUEST_ENABLED) urls.push(base + '/try');
    urls.push(base + '/features');
    for (const feature of FEATURES) urls.push(base + '/features/' + feature.slug);
    urls.push(base + '/developer');
    reply.header('Cache-Control', 'public, max-age=3600');
    reply.type('application/xml; charset=utf-8');
    return '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
      + urls.map((url) => '  <url><loc>' + url + '</loc></url>').join('\n')
      + '\n</urlset>\n';
  });

  // Public feature pages: one crawlable URL per feature, server-rendered in
  // the visitor's language with full copy, illustration, canonical URL and
  // structured data. No session is required.
  const appendSetCookie = (reply, cookie) => {
    if (!cookie) return;
    const prev = reply.getHeader('Set-Cookie');
    if (!prev) reply.header('Set-Cookie', cookie);
    else reply.header('Set-Cookie', Array.isArray(prev) ? prev.concat(cookie) : [prev, cookie]);
  };
  // A page's language switch (?lang=zh|en) also pins the choice in a cookie so
  // it stays fixed while navigating the site; without a choice the cookie is
  // absent and Accept-Language decides.
  const featureLang = (req, reply) => {
    const explicit = normalizeLang(req.query && req.query.lang);
    if (explicit) appendSetCookie(reply, langCookieValue(explicit, cookieSecureSuffix()));
    return requestLang(req, explicit);
  };
  const featureBase = (req) => {
    try { return publicBase(req); } catch (e) { return ''; }
  };
  const sendFeatureHtml = (reply, html, status) => {
    if (status) reply.code(status);
    // These pages are rendered in the visitor's language (Cookie / Accept-Language).
    // Never cache them by URL alone: after a language switch the next page must
    // already be in the new language without needing a refresh.
    reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    reply.header('Vary', 'Cookie, Accept-Language');
    reply.type('text/html; charset=utf-8');
    return reply.send(html);
  };
  app.get('/features', async (req, reply) =>
    sendFeatureHtml(reply, renderFeaturesIndex(featureLang(req, reply), featureBase(req))));
  app.get('/features/', async (req, reply) => reply.redirect('/features', 302));
  app.get('/features/:slug', async (req, reply) => {
    const lang = featureLang(req, reply);
    const base = featureBase(req);
    const html = renderFeaturePage(String(req.params.slug || ''), lang, base);
    if (!html) return sendFeatureHtml(reply, renderFeatureNotFound(lang, base), 404);
    return sendFeatureHtml(reply, html);
  });

  // Developer API documentation: real endpoints, payloads, errors and limits,
  // server-rendered in the visitor's language.
  app.get('/developer', async (req, reply) =>
    sendFeatureHtml(reply, renderDeveloperPage(featureLang(req, reply), featureBase(req))));
  app.get('/developer/', async (req, reply) => reply.redirect('/developer', 302));
  app.get('/developers', async (req, reply) => reply.redirect('/developer', 301));
  // The editor requires a session. Signed-out visitors go to the landing page,
  // which is the only place with a sign-in/register form.
  app.get('/editor', async (req, reply) => {
    if (!currentUser(req)) return reply.redirect('/', 302);
    return sendHtmlPage(reply, 'editor.html');
  });
  app.get('/editor/', async (req, reply) => reply.redirect('/editor', 302));

  // /try — the same application, but a visitor without an account gets a sandbox
  // session instead of the login page (the client detects this path and calls
  // POST /api/guest/session). When the sandbox is disabled the path just redirects.
  if (GUEST_ENABLED) {
    app.get('/try', async (req, reply) => sendHtmlPage(reply, 'editor.html'));
    app.get('/try/', async (req, reply) => reply.redirect('/try', 302));
  } else {
    app.get('/try', async (req, reply) => reply.redirect('/', 302));
    app.get('/try/', async (req, reply) => reply.redirect('/', 302));
  }

  // The web root is the repository's web/ directory. A source checkout also
  // contains test harness files there; they are not part of the app and must not
  // be downloadable. (The Docker image already excludes them.) The HTML entry
  // points for the editor and the admin dashboard are only served through their
  // guarded routes (/editor, /try, /admin), never as static files.
  for (const blocked of ['/tests', '/tests/*', '/run-tests.sh', '/README.md', '/admin.html', '/editor.html']) {
    app.get(blocked, async (req, reply) => reply.code(404).send({ error: 'not found' }));
  }
}
