// Smoke: landing at "/", editor at /app (session required) and /try (guest).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, dataDir) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      AI_DISABLED: '1',
      NODE_ENV: 'development',
      NOUSCANVAS_COOKIE_SECURE: '0',
      NOUSCANVAS_EMAIL_VERIFICATION: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += String(d); });
  child.stderr.on('data', (d) => { logs += String(d); });
  return { child, logs: () => logs };
}
async function healthy(base) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}
function client(base) {
  let cookie = '';
  async function req(p, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (cookie) headers.Cookie = cookie;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({ redirect: 'manual' }, opts, { headers }));
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, body: await r.text(), location: r.headers.get('location') };
  }
  return { req };
}

const port = 9281 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-landing-'));
const base = 'http://127.0.0.1:' + port;
const server = startServer(port, dataDir);
let ok = false, out = {};
try {
  await healthy(base);
  const anon = client(base);
  const home = await anon.req('/');
  const appPage = await anon.req('/app');
  const tryPage = await anon.req('/try');
  // A guest sandbox also has a session, but it is still a visitor: "/" must stay
  // on the landing page instead of jumping into the editor.
  const guest = client(base);
  await guest.req('/api/guest/session', { method: 'POST' });
  const homeGuest = await guest.req('/');
  const guestTry = await guest.req('/try');
  const guestApp = await guest.req('/app');
  const tag = Date.now();
  const reg = await anon.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'lp' + tag + '@example.com', username: 'lp' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const homeSignedIn = await anon.req('/');
  const appSignedIn = await anon.req('/app');

  out = {
    homeStatus: home.status,
    homeIsLanding: home.body.includes('lp-hero') && home.body.includes('id="lpForm"'),
    homeHasTrial: home.body.includes('href="/try"'),
    homeHasPricing: home.body.includes('id="pricing"'),
    appStatus: appPage.status,
    appRedirectsHome: appPage.location === '/',
    tryStatus: tryPage.status,
    tryIsEditor: tryPage.body.includes('id="c"'),
    guestStaysOnLanding: homeGuest.body.includes('lp-hero') && !homeGuest.body.includes('id="c"'),
    guestTryStillEditor: guestTry.body.includes('id="c"'),
    guestAppStillEditor: guestApp.body.includes('id="c"'),
    registerStatus: reg.status,
    signedInGetsEditor: homeSignedIn.body.includes('id="c"') && !homeSignedIn.body.includes('lp-hero'),
    signedInAppEditor: appSignedIn.body.includes('id="c"') && appSignedIn.body.includes('app.js')
  };
  ok = out.homeStatus === 200 && out.homeIsLanding && out.homeHasTrial && out.homeHasPricing &&
    out.appStatus === 302 && out.appRedirectsHome &&
    out.tryStatus === 200 && out.tryIsEditor &&
    out.guestStaysOnLanding && out.guestTryStillEditor && out.guestAppStillEditor &&
    out.registerStatus === 200 && out.signedInGetsEditor && out.signedInAppEditor;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  const logs = server.logs();
  if (logs) console.error(logs.slice(-1500));
} finally {
  server.child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
