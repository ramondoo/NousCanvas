// Smoke: landing at "/", editor at /editor (session required) and /try (guest).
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
  // Merge Set-Cookie into a jar by name: the visit tracker also sets a
  // `nouscanvas_vid` cookie, and replacing the whole header with it would drop
  // the session cookie.
  const jar = new Map();
  async function req(p, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (jar.size) headers.Cookie = Array.from(jar, ([k, v]) => k + '=' + v).join('; ');
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({ redirect: 'manual' }, opts, { headers }));
    const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
    for (const line of set) {
      if (!line) continue;
      const pair = line.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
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
  // The raw HTML (before any JS runs) must already match Accept-Language so a
  // crawler or a no-JS client gets the right title/description.
  const homeEn = await anon.req('/', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const homeZh = await anon.req('/', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const robots = await anon.req('/robots.txt');
  const sitemap = await anon.req('/sitemap.xml');
  const editorAnon = await anon.req('/editor');
  const tryPage = await anon.req('/try');
  // The pre-rename paths are gone: an unknown path is a real 404, not the
  // landing page with a 200.
  const legacyApp = await anon.req('/app');
  const legacyIndex = await anon.req('/index.html');
  // A guest sandbox also has a session, but it is still a visitor: "/" must stay
  // on the landing page instead of jumping into the editor.
  const guest = client(base);
  await guest.req('/api/guest/session', { method: 'POST' });
  const homeGuest = await guest.req('/');
  const guestTry = await guest.req('/try');
  const guestEditor = await guest.req('/editor');
  const tag = Date.now();
  const reg = await anon.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'lp' + tag + '@example.com', username: 'lp' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const homeSignedIn = await anon.req('/');
  const editorSignedIn = await anon.req('/editor');

  out = {
    homeStatus: home.status,
    homeIsLanding: home.body.includes('lp-hero') && home.body.includes('id="lpForm"'),
    homeHasTrial: home.body.includes('href="/try"'),
    homeHasPricing: home.body.includes('id="pricing"'),
    homeEnglishHead: homeEn.body.includes('<html lang="en"') &&
      homeEn.body.includes('<title data-i18n="Nous Canvas — 在线协作思维导图">Nous Canvas — Collaborative Mind Maps</title>') &&
      homeEn.body.includes('content="Nous Canvas is a collaborative knowledge workspace'),
    homeChineseHead: homeZh.body.includes('<html lang="zh-CN"') &&
      homeZh.body.includes('>Nous Canvas — 在线协作思维导图</title>'),
    robotsOk: robots.status === 200 &&
      robots.body.includes('Disallow: /api/') &&
      robots.body.includes('Sitemap: ' + base + '/sitemap.xml'),
    sitemapOk: sitemap.status === 200 &&
      sitemap.body.includes('<loc>' + base + '/</loc>') &&
      sitemap.body.includes('<loc>' + base + '/try</loc>'),
    editorStatus: editorAnon.status,
    editorRedirectsHome: editorAnon.location === '/',
    legacyPaths404: legacyApp.status === 404 && legacyIndex.status === 404,
    tryStatus: tryPage.status,
    tryIsEditor: tryPage.body.includes('id="c"'),
    guestStaysOnLanding: homeGuest.body.includes('lp-hero') && !homeGuest.body.includes('id="c"'),
    guestTryStillEditor: guestTry.body.includes('id="c"'),
    guestEditorStillEditor: guestEditor.body.includes('id="c"'),
    registerStatus: reg.status,
    signedInGetsEditor: homeSignedIn.body.includes('id="c"') && !homeSignedIn.body.includes('lp-hero'),
    signedInEditorPage: editorSignedIn.body.includes('id="c"') && editorSignedIn.body.includes('editor.js')
  };
  ok = out.homeStatus === 200 && out.homeIsLanding && out.homeHasTrial && out.homeHasPricing &&
    out.homeEnglishHead && out.homeChineseHead && out.robotsOk && out.sitemapOk &&
    out.editorStatus === 302 && out.editorRedirectsHome && out.legacyPaths404 &&
    out.tryStatus === 200 && out.tryIsEditor &&
    out.guestStaysOnLanding && out.guestTryStillEditor && out.guestEditorStillEditor &&
    out.registerStatus === 200 && out.signedInGetsEditor && out.signedInEditorPage;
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
