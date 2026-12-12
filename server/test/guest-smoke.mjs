// Smoke: guest sandbox (/try) — no-login session, restrictions, upgrade, cleanup.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
      NOUSCANVAS_COOKIE_SECURE: '0',
      NOUSCANVAS_EMAIL_VERIFICATION: ''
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
// Minimal cookie-aware client: one instance per browser profile.
function client(base) {
  let cookie = '';
  async function req(p, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (cookie) headers.Cookie = cookie;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({}, opts, { headers }));
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body, setCookie: set };
  }
  return { req, cookie: () => cookie };
}


const port = 9071 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-guest-'));
const base = 'http://127.0.0.1:' + port;
const server = startServer(port, dataDir);

let ok = false, out = {};
try {
  const h = await capabilities(base);
  const browser = client(base);
  const tryPage = await fetch(base + '/try');
  const tryHtml = await tryPage.text();

  // --- a visitor with no account gets a sandbox on /try ---
  const session = await browser.req('/api/guest/session', { method: 'POST' });
  const me = await browser.req('/api/auth/me');
  const docId = session.body && session.body.documents && session.body.documents[0] && session.body.documents[0].id;
  const content = await browser.req('/api/documents/' + docId + '/content');
  const edited = await browser.req('/api/documents/' + docId + '/content', {
    method: 'PUT',
    body: JSON.stringify({ schemaVersion: 1, content: { rootId: 'root', nodes: { root: { id: 'root', parentId: null, text: 'edited by guest', children: [], refs: [], collapsed: false, post: '' } } } })
  });

  // --- what a sandbox must not be able to use ---
  const invite = await browser.req('/api/documents/' + docId + '/invites', { method: 'POST', body: JSON.stringify({ email: 'friend@example.com' }) });
  const upload = await browser.req('/api/documents/' + docId + '/upload', { method: 'POST', body: JSON.stringify({ name: 'a.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }) });
  const ai = await browser.req('/api/ai/summary', { method: 'POST', body: JSON.stringify({ content: { rootId: 'root', nodes: {} }, title: 't' }) });
  const members = await browser.req('/api/documents/' + docId + '/members');

  // --- reloading /try must reuse the sandbox instead of creating another ---
  const reused = await browser.req('/api/guest/session', { method: 'POST' });

  // --- server-generated sandbox data follows the UI language ---
  const enBrowser = client(base);
  const enSession = await enBrowser.req('/api/guest/session', {
    method: 'POST',
    body: JSON.stringify({ lang: 'en' })
  });
  const enDocId = enSession.body.documents[0].id;
  const enContent = await enBrowser.req('/api/documents/' + enDocId + '/content');
  const zhBrowser = client(base);
  const zhSession = await zhBrowser.req('/api/guest/session', {
    method: 'POST',
    body: JSON.stringify({ lang: 'zh' })
  });
  const zhDocId = zhSession.body.documents[0].id;
  const zhContent = await zhBrowser.req('/api/documents/' + zhDocId + '/content');

  // --- document budget (default 3) ---
  const doc2 = await browser.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: 'second' }) });
  const doc3 = await browser.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: 'third' }) });
  const doc4 = await browser.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: 'fourth' }) });


  // --- upgrade keeps every document ---
  const tag = Date.now();
  const weak = await browser.req('/api/guest/upgrade', { method: 'POST', body: JSON.stringify({ email: 'g' + tag + '@example.com', username: 'g' + tag, password: 'short', passwordConfirm: 'short' }) });
  const upgrade = await browser.req('/api/guest/upgrade', {
    method: 'POST',
    body: JSON.stringify({ email: 'g' + tag + '@example.com', username: 'g' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const meAfter = await browser.req('/api/auth/me');
  const inviteAfter = await browser.req('/api/documents/' + docId + '/invites', { method: 'POST', body: JSON.stringify({ email: 'friend@example.com' }) });
  const upgradeTwice = await browser.req('/api/guest/upgrade', {
    method: 'POST',
    body: JSON.stringify({ email: 'x' + tag + '@example.com', username: 'x' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  // The new credentials must work from a clean browser too.
  const fresh = client(base);
  const login = await fresh.req('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'g' + tag + '@example.com', password: 'password123' }) });

  out = {
    healthGuest: h.guest === true,
    tryStatus: tryPage.status,
    tryServesEditor: /id="c"/.test(tryHtml) && /editor\.js/.test(tryHtml),
    sessionStatus: session.status,
    sessionCookie: !!session.setCookie,
    sessionIsGuest: !!(session.body && session.body.user && session.body.user.isGuest),
    sessionNoRealEmail: !!(session.body && session.body.user && session.body.user.email === ''),
    sessionDocs: session.body && session.body.documents ? session.body.documents.length : -1,
    meGuest: !!(me.body && me.body.user && me.body.user.isGuest),
    meHasGuestMeta: !!(me.body && me.body.guest && me.body.guest.expiresAt),
    contentStatus: content.status,
    contentSeeded: !!(content.body && content.body.content && Object.keys(content.body.content.nodes).length > 1),
    editStatus: edited.status,
    inviteStatus: invite.status,
    inviteCode: invite.body && invite.body.code,
    uploadStatus: upload.status,
    aiStatus: ai.status,
    memberEmailMasked: !!(members.body && members.body.members && members.body.members[0] && members.body.members[0].email === null),
    reusedFlag: !!(reused.body && reused.body.reused),
    reusedSameDocs: !!(reused.body && reused.body.documents && reused.body.documents.length === 1),
    enGuestIsEnglish: /^Guest /.test(enSession.body.user.username),
    enDocTitle: enSession.body.documents[0].title,
    enRootText: enContent.body.content.nodes.root.text,
    enChildText: enContent.body.content.nodes.n1.text,
    zhGuestIsChinese: /^来访者 /.test(zhSession.body.user.username),
    zhDocTitle: zhSession.body.documents[0].title,
    zhChildText: zhContent.body.content.nodes.n1.text,
    doc2Status: doc2.status,
    doc3Status: doc3.status,
    doc4Status: doc4.status,
    doc4Code: doc4.body && doc4.body.code,
    weakUpgradeStatus: weak.status,
    upgradeStatus: upgrade.status,
    upgradedIsGuest: !!(upgrade.body && upgrade.body.user && upgrade.body.user.isGuest === false),
    upgradedDocCount: upgrade.body && upgrade.body.documents ? upgrade.body.documents.length : -1,
    meAfterGuest: !!(meAfter.body && meAfter.body.user && meAfter.body.user.isGuest === false),
    inviteAfterStatus: inviteAfter.status,
    upgradeTwiceStatus: upgradeTwice.status,
    loginStatus: login.status,
    loginDocs: login.body && login.body.documents ? login.body.documents.length : -1
  };
  ok = out.healthGuest && out.tryStatus === 200 && out.tryServesEditor &&
    out.sessionStatus === 200 && out.sessionCookie && out.sessionIsGuest && out.sessionNoRealEmail && out.sessionDocs === 1 &&
    out.meGuest && out.meHasGuestMeta && out.contentStatus === 200 && out.contentSeeded && out.editStatus === 200 &&
    out.inviteStatus === 403 && out.inviteCode === 'guest_restricted' && out.uploadStatus === 403 && out.aiStatus === 403 &&
    out.memberEmailMasked && out.reusedFlag && out.reusedSameDocs &&
    out.enGuestIsEnglish && out.enDocTitle === 'Try Nous Canvas' &&
    out.enRootText === 'Try Nous Canvas' && out.enChildText === 'Infinite canvas' &&
    out.zhGuestIsChinese && out.zhDocTitle === '试用 Nous Canvas' && out.zhChildText === '无限画布' &&
    out.doc2Status === 200 && out.doc3Status === 200 && out.doc4Status === 409 && out.doc4Code === 'guest_doc_limit' &&
    out.weakUpgradeStatus === 400 && out.upgradeStatus === 200 && out.upgradedIsGuest && out.upgradedDocCount === 3 &&
    out.meAfterGuest && out.inviteAfterStatus === 200 && out.upgradeTwiceStatus === 400 &&
    out.loginStatus === 200 && out.loginDocs === 3;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  const logs = server.logs();
  if (logs) console.error(logs.slice(-1500));
} finally {
  server.child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
// Phase 2: an expired sandbox is rejected on the next request and then swept
// away with its documents (tiny TTL so the test does not have to wait a day).
const ttlPort = port + 1;
const ttlBase = 'http://127.0.0.1:' + ttlPort;
const ttlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-guest-ttl-'));
const ttlServer = startServer(ttlPort, ttlDir, { NOUSCANVAS_GUEST_TTL_HOURS: '0.001', NOUSCANVAS_GUEST_SWEEP_MS: '300' });
let ttlOut = {};
try {
  await capabilities(ttlBase);
  const browser = client(ttlBase);
  const session = await browser.req('/api/guest/session', { method: 'POST' });
  const before = await browser.req('/api/auth/me');
  const docId = session.body && session.body.documents && session.body.documents[0] && session.body.documents[0].id;
  await wait(5000); // 0.001h ≈ 3.6s
  const after = await browser.req('/api/auth/me');
  const contentAfter = await browser.req('/api/documents/' + docId + '/content');
  ttlOut = {
    ttlSessionStatus: session.status,
    ttlBeforeStatus: before.status,
    ttlAfterStatus: after.status,
    ttlContentAfterStatus: contentAfter.status,
    ttlSwept: /removed \d+ expired sandbox/.test(ttlServer.logs())
  };
  out = Object.assign(out, ttlOut);
  ok = ok && ttlOut.ttlSessionStatus === 200 && ttlOut.ttlBeforeStatus === 200 &&
    ttlOut.ttlAfterStatus === 401 && ttlOut.ttlContentAfterStatus === 401 && ttlOut.ttlSwept;
} catch (e) {
  ok = false;
  console.error('FAIL (ttl)', e && e.message ? e.message : e);
  const logs = ttlServer.logs();
  if (logs) console.error(logs.slice(-1500));
} finally {
  ttlServer.child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(ttlDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
