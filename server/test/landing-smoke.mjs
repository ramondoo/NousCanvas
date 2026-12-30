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
  // crawler or a no-JS client gets the right title/description. Use fresh
  // requests: the first page visit now also pins the auto-detected language in
  // a cookie, so reusing one cookie jar would intentionally keep that language.
  const raw = async (path, headers) => {
    const res = await fetch(base + path, { redirect: 'manual', headers });
    return { status: res.status, body: await res.text(), headers: res.headers, location: res.headers.get('location') };
  };
  const homeEn = await raw('/', { 'Accept-Language': 'en-US,en;q=0.9' });
  const homeZh = await raw('/', { 'Accept-Language': 'zh-CN,zh;q=0.9' });
  const robots = await anon.req('/robots.txt');
  const sitemap = await anon.req('/sitemap.xml');
  const featuresIndex = await anon.req('/features');
  const featureZh = await raw('/features/references', { 'Accept-Language': 'zh-CN,zh;q=0.9' });
  const featureEn = await raw('/features/references', { 'Accept-Language': 'en-US,en;q=0.9' });
  const featureToggle = await raw('/features/keyboard?lang=en', { 'Accept-Language': 'zh-CN,zh;q=0.9' });
  const featureMissing = await raw('/features/does-not-exist', { 'Accept-Language': 'en' });
  const devZh = await raw('/developer', { 'Accept-Language': 'zh-CN,zh;q=0.9' });
  const devEn = await raw('/developer', { 'Accept-Language': 'en-US,en;q=0.9' });
  const devClient = client(base);
  const devAlias = await devClient.req('/developers');
  // First visit without a language cookie auto-detects from Accept-Language and
  // writes nouscanvas_lang; subsequent pages keep that language.
  const autoHeaders = (await fetch(base + '/features/notes', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } })).headers;
  const autoClient = client(base);
  const autoZh = await autoClient.req('/features/notes', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const autoFollowup = await autoClient.req('/developer', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  // Login / logout must keep the visitor's language cookie intact.
  const authClient = client(base);
  await authClient.req('/features/notes', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const tag2 = Date.now() + 1;
  const reg2 = await authClient.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'lc' + tag2 + '@example.com', username: 'lc' + tag2, password: 'password123', passwordConfirm: 'password123' })
  });
  const afterLoginLang = await authClient.req('/features/notes', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const logoutRes = await authClient.req('/api/auth/logout', { method: 'POST' });
  const afterLogoutLang = await authClient.req('/features/notes', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  // Language choice: explicit switch writes a cookie that overrides the browser
  // header on later pages until the visitor switches again.
  const langClient = client(base);
  const langSwitchZh = await langClient.req('/features/references?lang=zh', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const langFollowupZh = await langClient.req('/features/keyboard', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const langSwitchEn = await langClient.req('/developer?lang=en', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const langFollowupEn = await langClient.req('/features/notes', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const landingCookieRes = await fetch(base + '/', { headers: { Cookie: 'nouscanvas_lang=en', 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const landingCookieBody = await landingCookieRes.text();
  // Language-dependent HTML must never be reused from cache after a switch.
  const featureHeaders = (await fetch(base + '/features/notes', { headers: { 'Accept-Language': 'zh-CN' } })).headers;
  const devHeaders = (await fetch(base + '/developer', { headers: { 'Accept-Language': 'en' } })).headers;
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
    autoCookieOk: String(homeEn.headers.get('set-cookie') || '').includes('nouscanvas_lang=en') &&
      String(homeZh.headers.get('set-cookie') || '').includes('nouscanvas_lang=zh') &&
      String(autoHeaders.get('set-cookie') || '').includes('nouscanvas_lang=zh') &&
      autoZh.body.includes('<html lang="zh-CN"') &&
      autoFollowup.body.includes('<html lang="zh-CN"'),
    loginLogoutLangOk: reg2.status === 200 && logoutRes.status === 200 &&
      afterLoginLang.body.includes('<html lang="zh-CN"') &&
      afterLogoutLang.body.includes('<html lang="zh-CN"'),
    robotsOk: robots.status === 200 &&
      robots.body.includes('Disallow: /api/') &&
      robots.body.includes('Sitemap: ' + base + '/sitemap.xml'),
    sitemapOk: sitemap.status === 200 &&
      sitemap.body.includes('<loc>' + base + '/</loc>') &&
      sitemap.body.includes('<loc>' + base + '/try</loc>') &&
      sitemap.body.includes('<loc>' + base + '/features</loc>') &&
      sitemap.body.includes('<loc>' + base + '/features/references</loc>') &&
      sitemap.body.includes('<loc>' + base + '/features/clients</loc>') &&
      sitemap.body.includes('<loc>' + base + '/features/api</loc>') &&
      sitemap.body.includes('<loc>' + base + '/developer</loc>'),
    featuresIndexOk: featuresIndex.status === 200 &&
      featuresIndex.body.includes('/features/references') &&
      featuresIndex.body.includes('/features/clients') &&
      featuresIndex.body.includes('/features/api') &&
      featuresIndex.body.includes('/features/keyboard') &&
      featuresIndex.body.includes('/features/ai-evolution'),
    featureZhOk: featureZh.status === 200 &&
      featureZh.body.includes('<html lang="zh-CN"') &&
      featureZh.body.includes('<h1>引用节点') &&
      featureZh.body.includes('功能特点') && featureZh.body.includes('应用场景') &&
      featureZh.body.includes('有何优势') && featureZh.body.includes('<svg') &&
      featureZh.body.includes('rel="canonical"') && featureZh.body.includes('application/ld+json') &&
      featureZh.body.includes('href="/#login"') && featureZh.body.includes('先试用，无需注册') &&
      featureZh.body.includes('href="/">首页</a><a href="/features">功能</a>') &&
      featureZh.body.includes('>English</a>'),
    featureEnOk: featureEn.status === 200 &&
      featureEn.body.includes('<html lang="en"') &&
      featureEn.body.includes('<h1>Reference nodes') &&
      featureEn.body.includes('Key capabilities') && featureEn.body.includes('Use cases') &&
      featureEn.body.includes('Why it helps') && featureEn.body.includes('More features') &&
      featureEn.body.includes('Sign in') && featureEn.body.includes('>Try</a>') &&
      featureEn.body.includes('href="/">Home</a><a href="/features">Features</a>') &&
      featureEn.body.includes('>中文</a>'),
    featureToggleOk: featureToggle.status === 200 && featureToggle.body.includes('<html lang="en"'),
    featureMissing404: featureMissing.status === 404 && featureMissing.body.includes('404'),
    developerZhOk: devZh.status === 200 &&
      devZh.body.includes('<html lang="zh-CN"') &&
      devZh.body.includes('<h1>开发者 API</h1>') &&
      devZh.body.includes('快速开始') &&
      devZh.body.includes('/api/auth/login') &&
      devZh.body.includes('/api/documents/:docId/nodes') &&
      devZh.body.includes('/api/documents/:docId/content') &&
      devZh.body.includes('Retry-After') &&
      devZh.body.includes('rel="canonical"') && devZh.body.includes('application/ld+json'),
    developerEnOk: devEn.status === 200 &&
      devEn.body.includes('<html lang="en"') &&
      devEn.body.includes('<h1>Developer API</h1>') &&
      devEn.body.includes('Quick start') &&
      devEn.body.includes('Errors and status codes') &&
      devEn.body.includes('Limits and rate limits'),
    developerAliasOk: devAlias.status === 301 && devAlias.location === '/developer',
    langCookieZhOk: langSwitchZh.status === 200 && langSwitchZh.body.includes('<html lang="zh-CN"') &&
      langFollowupZh.body.includes('<html lang="zh-CN"'),
    langCookieEnOk: langSwitchEn.status === 200 && langSwitchEn.body.includes('<html lang="en"') &&
      langFollowupEn.body.includes('<html lang="en"'),
    langCookieLandingOk: landingCookieRes.status === 200 &&
      landingCookieBody.includes('<html lang="en"') &&
      landingCookieBody.includes('>Nous Canvas — Collaborative Mind Maps</title>') &&
      /no-store/.test(landingCookieRes.headers.get('cache-control') || '') &&
      /cookie/i.test(landingCookieRes.headers.get('vary') || ''),
    langHeadersOk: /no-store/.test(featureHeaders.get('cache-control') || '') &&
      /cookie/i.test(featureHeaders.get('vary') || '') &&
      /accept-language/i.test(featureHeaders.get('vary') || '') &&
      /no-store/.test(devHeaders.get('cache-control') || '') &&
      /cookie/i.test(devHeaders.get('vary') || ''),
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
    out.homeEnglishHead && out.homeChineseHead && out.autoCookieOk && out.loginLogoutLangOk &&
    out.robotsOk && out.sitemapOk &&
    out.featuresIndexOk && out.featureZhOk && out.featureEnOk && out.featureToggleOk && out.featureMissing404 &&
    out.developerZhOk && out.developerEnOk && out.developerAliasOk &&
    out.langCookieZhOk && out.langCookieEnOk && out.langCookieLandingOk && out.langHeadersOk &&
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
