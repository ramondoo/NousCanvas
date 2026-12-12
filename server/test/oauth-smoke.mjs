// Smoke: third-party sign-in (mock provider), account linking, roles, expiry.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, dataDir, extraEnv) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      AI_DISABLED: '1',
      NODE_ENV: 'development',
      // Never inherit the developer's config/env: a real SMTP server there would
      // make registration slow enough for the tiny unverified TTL below to expire
      // before the first /api/auth/me.
      NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-smoke-no-config.env'),
      NOUSCANVAS_COOKIE_SECURE: '0',
      NOUSCANVAS_EMAIL_VERIFICATION: '1',
      NOUSCANVAS_OAUTH_MOCK: '1',
      NOUSCANVAS_ADMIN_EMAILS: 'admin@example.com'
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += String(d); });
  child.stderr.on('data', (d) => { logs += String(d); });
  return { child, logs: () => logs };
}
// Wait until the server answers on liveness, then read its public switches.
async function capabilities(base) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (!r.ok) continue;
      const caps = await fetch(base + '/api/capabilities');
      return await caps.json();
    } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}
// Cookie-aware client; redirects are followed manually so the state cookie set
// by /start is visible to the /callback request.
function client(base) {
  let cookie = '';
  async function req(p, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (cookie) headers.Cookie = cookie;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({ redirect: 'manual' }, opts, { headers }));
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body, location: r.headers.get('location'), setCookie: set };
  }
  return { req, cookie: () => cookie };
}
async function oauthLogin(browser, email, sub) {
  const start = await browser.req('/api/auth/oauth/mock/start?email=' + encodeURIComponent(email) + '&sub=' + encodeURIComponent(sub));
  if (start.status !== 302 || !start.location) return { start, callback: null };
  const callback = await browser.req(start.location);
  return { start, callback };
}

let ok = false, out = {};
const port = 9241 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-oauth-'));
const base = 'http://127.0.0.1:' + port;
const server = startServer(port, dataDir);

try {
  const h = await capabilities(base);
  const providers = await client(base).req('/api/auth/providers');
  const tag = Date.now();

  // --- requirement 3 + 6: a new third-party account is verified immediately ---
  const oauthOnlyEmail = 'oauth' + tag + '@example.com';
  const oauthBrowser = client(base);
  const created = await oauthLogin(oauthBrowser, oauthOnlyEmail, 'sub-' + tag);
  const meCreated = await oauthBrowser.req('/api/auth/me');

  // --- requirement 4: email login must point at the provider, not a password ---
  const emailLogin = await client(base).req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: oauthOnlyEmail, password: 'whatever123' })
  });

  // --- requirement 5: an email-only account links to a provider, stays single ---
  const linkEmail = 'link' + tag + '@example.com';
  const emailBrowser = client(base);
  const reg = await emailBrowser.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: linkEmail, username: 'link' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const beforeLink = await emailBrowser.req('/api/auth/me');
  const linkBrowser = client(base);
  const linked = await oauthLogin(linkBrowser, linkEmail, 'sub-link-' + tag);
  const afterLink = await linkBrowser.req('/api/auth/me');
  const emailLoginAfterLink = await client(base).req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: linkEmail, password: 'password123' })
  });

  // Only one user row and one provider link for that address.
  const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));
  const linkUsers = db.prepare('SELECT id, email_verified FROM users WHERE email = ?').all(linkEmail);
  const linkRows = db.prepare('SELECT provider FROM oauth_accounts WHERE email = ?').all(linkEmail);
  const oauthUsers = db.prepare('SELECT id, is_guest, email_verified FROM users WHERE email = ?').all(oauthOnlyEmail);
  db.close();

  // --- requirement 2: guest role + 2h default TTL, and an admin role ---
  const guestBrowser = client(base);
  const guest = await guestBrowser.req('/api/guest/session', { method: 'POST' });
  const guestMe = await guestBrowser.req('/api/auth/me');
  const adminBrowser = client(base);
  await oauthLogin(adminBrowser, 'admin@example.com', 'admin-' + tag);
  const adminMe = await adminBrowser.req('/api/auth/me');

  out = {
    healthProviderListed: (h.oauthProviders || []).includes('mock'),
    providerStatus: providers.status,
    providerIds: (providers.body.providers || []).map((p) => p.id),
    startStatus: created.start.status,
    startSetCookie: !!created.start.setCookie,
    callbackStatus: created.callback && created.callback.status,
    callbackLocation: created.callback && created.callback.location,
    createdRole: meCreated.body && meCreated.body.user && meCreated.body.user.role,
    createdVerified: !!(meCreated.body && meCreated.body.user && meCreated.body.user.isVerified),
    createdDocs: meCreated.body && meCreated.body.documents ? meCreated.body.documents.length : -1,
    emailLoginStatus: emailLogin.status,
    emailLoginCode: emailLogin.body && emailLogin.body.code,
    emailLoginProviders: (emailLogin.body && emailLogin.body.providers || []).map((p) => p.id),
    oauthUserCount: oauthUsers.length,
    oauthUserVerified: !!(oauthUsers[0] && oauthUsers[0].email_verified === 1),
    registerStatus: reg.status,
    beforeLinkRole: beforeLink.body && beforeLink.body.user && beforeLink.body.user.role,
    linkedCallback: linked.callback && linked.callback.status,
    afterLinkRole: afterLink.body && afterLink.body.user && afterLink.body.user.role,
    linkUserCount: linkUsers.length,
    linkVerified: !!(linkUsers[0] && linkUsers[0].email_verified === 1),
    linkProviderCount: linkRows.length,
    emailLoginAfterLink: emailLoginAfterLink.status,
    guestTtlHours: h.guestTtlHours,
    guestRole: guestMe.body && guestMe.body.user && guestMe.body.user.role,
    guestExpires: !!(guestMe.body && guestMe.body.user && guestMe.body.user.expiresAt),
    guestSessionIsGuest: !!(guest.body && guest.body.user && guest.body.user.isGuest === true),
    adminRole: adminMe.body && adminMe.body.user && adminMe.body.user.role,
    adminIsAdmin: !!(adminMe.body && adminMe.body.user && adminMe.body.user.isAdmin)
  };
  ok = out.healthProviderListed && out.providerStatus === 200 && out.providerIds.includes('mock') &&
    out.startStatus === 302 && out.startSetCookie && out.callbackStatus === 302 &&
    out.createdRole === 'verified' && out.createdVerified && out.createdDocs === 1 &&
    out.oauthUserCount === 1 && out.oauthUserVerified &&
    out.emailLoginStatus === 409 && out.emailLoginCode === 'use_third_party' && out.emailLoginProviders.includes('mock') &&
    out.registerStatus === 200 && out.beforeLinkRole === 'unverified' &&
    out.linkedCallback === 302 && out.afterLinkRole === 'verified' &&
    out.linkUserCount === 1 && out.linkVerified && out.linkProviderCount === 1 &&
    out.emailLoginAfterLink === 200 &&
    out.guestTtlHours === 2 && out.guestRole === 'guest' && out.guestExpires && out.guestSessionIsGuest &&
    out.adminRole === 'admin' && out.adminIsAdmin;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  const logs = server.logs();
  if (logs) console.error(logs.slice(-2000));
} finally {
  server.child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}


// ---- requirement 8: an unverified account expires with its documents ----
const ttlPort = port + 1;
const ttlBase = 'http://127.0.0.1:' + ttlPort;
const ttlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-unverified-ttl-'));
const ttlServer = startServer(ttlPort, ttlDir, {
  NOUSCANVAS_UNVERIFIED_TTL_HOURS: '0.001',
  NOUSCANVAS_GUEST_SWEEP_MS: '300'
});
let ttlOut = {};
try {
  const h = await capabilities(ttlBase);
  const browser = client(ttlBase);
  const stamp = Date.now();
  const reg = await browser.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'ttl' + stamp + '@example.com', username: 'ttl' + stamp, password: 'password123', passwordConfirm: 'password123' })
  });
  const docId = reg.body && reg.body.documents && reg.body.documents[0] && reg.body.documents[0].id;
  const before = await browser.req('/api/auth/me');
  await wait(5000); // 0.001h ≈ 3.6s
  const after = await browser.req('/api/auth/me');
  const contentAfter = await browser.req('/api/documents/' + docId + '/content');
  ttlOut = {
    ttlTtlHours: h.unverifiedTtlHours,
    ttlRegister: reg.status,
    ttlHasUser: !!(reg.body && reg.body.user && reg.body.user.role === 'unverified'),
    ttlBefore: before.status,
    ttlAfter: after.status,
    ttlContentAfter: contentAfter.status,
    ttlSwept: /removed \d+ expired unverified account/.test(ttlServer.logs())
  };
  out = Object.assign(out, ttlOut);
  ok = ok && ttlOut.ttlTtlHours === 0.001 && ttlOut.ttlRegister === 200 && ttlOut.ttlHasUser &&
    ttlOut.ttlBefore === 200 && ttlOut.ttlAfter === 401 && ttlOut.ttlContentAfter === 401 && ttlOut.ttlSwept;
} catch (e) {
  ok = false;
  console.error('FAIL (unverified ttl)', e && e.message ? e.message : e);
  const logs = ttlServer.logs();
  if (logs) console.error(logs.slice(-2000));
} finally {
  ttlServer.child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(ttlDir, { recursive: true, force: true }); } catch {}
}

console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);

