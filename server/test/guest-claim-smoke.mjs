// Smoke: signing into an existing account claims the /try sandbox's documents.
//
// Covers "edit as guest -> sign in with an existing account": login must move the
// sandbox's documents to that account, delete the sandbox, invalidate its old
// session, and the response must list the moved documents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9131 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-claim-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    AI_DISABLED: '1',
    NODE_ENV: 'development',
    NOUSCANVAS_COOKIE_SECURE: '0',
    NOUSCANVAS_EMAIL_VERIFICATION: '',
    NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-smoke-no-config.env')
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });

async function up() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}

// Minimal cookie-aware client: one instance per browser profile.
function client() {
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
    return { status: r.status, body };
  }
  return { req, cookie: () => cookie };
}

function readDb(fn) {
  const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'), { readOnly: true });
  try { return fn(db); } finally { try { db.close(); } catch {} }
}

let ok = false, out = {};
try {
  await up();
  const tag = Date.now();
  const email = 'claim' + tag + '@example.com';
  const account = client();
  const reg = await account.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, username: 'claim' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const accountId = reg.body && reg.body.user && reg.body.user.id;
  const accountDocsBefore = reg.body.documents ? reg.body.documents.length : -1;

  // --- sandbox with two documents, one of them edited ---
  const guest = client();
  const gs = await guest.req('/api/guest/session', { method: 'POST' });
  const guestId = gs.body.user.id;
  const starterId = gs.body.documents[0].id;
  const extra = await guest.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: 'guest draft' }) });
  const extraId = extra.body.document.id;
  await guest.req('/api/documents/' + starterId + '/content', {
    method: 'PUT',
    body: JSON.stringify({
      schemaVersion: 1,
      content: { rootId: 'root', nodes: { root: { id: 'root', parentId: null, text: 'guest edited', children: [], refs: [], collapsed: false, post: '' } } }
    })
  });

  // --- upgrading with an address that already has an account is refused ---
  const takenUpgrade = await guest.req('/api/guest/upgrade', {
    method: 'POST',
    body: JSON.stringify({ email, username: 'other' + tag, password: 'password123', passwordConfirm: 'password123' })
  });

  // --- a failed login must not claim anything ---
  const badLogin = await guest.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'wrong-password' })
  });
  const stillGuest = await guest.req('/api/auth/me');

  // --- the real login claims the sandbox documents ---
  const guestCookie = guest.cookie();
  const login = await guest.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123' })
  });
  const me = await guest.req('/api/auth/me');
  const oldCookie = await fetch(base + '/api/auth/me', { headers: { Cookie: guestCookie } });

  const db = readDb((d) => ({
    guestRows: d.prepare('SELECT count(*) AS n FROM users WHERE id = ?').get(guestId).n,
    guestSessions: d.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(guestId).n,
    ownerStarter: d.prepare('SELECT owner_id AS ownerId FROM documents WHERE id = ?').get(starterId),
    ownerExtra: d.prepare('SELECT owner_id AS ownerId FROM documents WHERE id = ?').get(extraId),
    accountDocs: d.prepare("SELECT count(*) AS n FROM document_members WHERE user_id = ? AND role = 'owner'").get(accountId).n
  }));

  const loginDocs = (login.body && login.body.documents) || [];
  const titles = loginDocs.map((d) => d.title);
  out = {
    accountDocsBefore,
    takenUpgradeStatus: takenUpgrade.status,
    takenUpgradeCode: takenUpgrade.body && takenUpgrade.body.code,
    badLoginStatus: badLogin.status,
    stillGuest: !!(stillGuest.body && stillGuest.body.user && stillGuest.body.user.isGuest),
    stillGuestDocs: stillGuest.body && stillGuest.body.documents ? stillGuest.body.documents.length : -1,
    loginStatus: login.status,
    loginDocs: loginDocs.length,
    hasStarter: loginDocs.some((d) => d.id === starterId),
    hasExtra: loginDocs.some((d) => d.id === extraId),
    titles,
    meUserId: me.body && me.body.user && me.body.user.id,
    meIsGuest: !!(me.body && me.body.user && me.body.user.isGuest),
    oldGuestCookieStatus: oldCookie.status,
    guestRows: db.guestRows,
    guestSessions: db.guestSessions,
    ownerStarter: db.ownerStarter && db.ownerStarter.ownerId,
    ownerExtra: db.ownerExtra && db.ownerExtra.ownerId,
    accountDocs: db.accountDocs
  };
  ok = out.accountDocsBefore === 1 &&
    out.takenUpgradeStatus === 409 && out.takenUpgradeCode === 'account_exists' &&
    out.badLoginStatus === 401 && out.stillGuest === true && out.stillGuestDocs === 2 &&
    out.loginStatus === 200 && out.loginDocs === 3 && out.hasStarter && out.hasExtra &&
    out.titles.includes('guest edited') && out.titles.includes('guest draft') &&
    out.meUserId === accountId && out.meIsGuest === false &&
    out.oldGuestCookieStatus === 401 &&
    out.guestRows === 0 && out.guestSessions === 0 &&
    out.ownerStarter === accountId && out.ownerExtra === accountId && out.accountDocs === 3;
  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    if (logs) console.error(logs.slice(-1500));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error(logs.slice(-1500));
} finally {
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
