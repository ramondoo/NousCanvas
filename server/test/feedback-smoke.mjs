// Smoke: feedback intake plus the admin inbox. The submission keeps the document
// context as a snapshot (it must survive the document being deleted), sandboxes
// are rate limited, and only admins may read the list.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 9100 + Math.floor(Math.random() * 40);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-feedback-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '',
    NOUSCANVAS_ADMIN_EMAILS: 'admin@example.com',
    AI_DISABLED: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}

/** Cookie-aware client: one instance per browser profile. */
function client() {
  let cookie = '';
  async function req(p, opts = {}) {
    const headers = Object.assign({ 'User-Agent': 'nouscanvas-feedback-smoke/1.0' }, opts.headers || {});
    if (cookie) headers.Cookie = cookie;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({}, opts, { headers, redirect: 'manual' }));
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  }
  return { req };
}

async function register(browser, email, username) {
  return browser.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, username, password: 'password123', passwordConfirm: 'password123' })
  });
}

let ok = false, out = {};
try {
  await up();

  // 1. Feedback requires a session.
  const anon = client();
  const anonPost = await anon.req('/api/feedback', { method: 'POST', body: JSON.stringify({ message: 'hi' }) });
  const anonList = await anon.req('/api/admin/feedback');

  // 2. A real account: submit feedback with document context, then a short message.
  const user = client();
  const tag = Date.now();
  await register(user, 'fb-' + tag + '@example.com', 'fb' + tag);
  const created = await user.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: '反馈测试' }) });
  const docId = created.body && created.body.document && created.body.document.id;
  const message = '删除节点按钮没有反应 ' + tag;
  const page = '/editor?doc=' + docId;
  const posted = await user.req('/api/feedback', {
    method: 'POST',
    body: JSON.stringify({ message, docId, docTitle: '反馈测试', page })
  });
  const shortMessage = await user.req('/api/feedback', { method: 'POST', body: JSON.stringify({ message: 'x' }) });

  // 3. A sandbox may submit 3 per hour; the fourth is rate limited.
  const guest = client();
  await guest.req('/api/guest/session', { method: 'POST' });
  const guestStatuses = [];
  for (let i = 0; i < 4; i++) {
    const r = await guest.req('/api/feedback', { method: 'POST', body: JSON.stringify({ message: 'sandbox note ' + i }) });
    guestStatuses.push(r.status);
  }

  // 4. Only admins may read the inbox.
  const userList = await user.req('/api/admin/feedback');
  const admin = client();
  await register(admin, 'admin@example.com', 'admin' + tag);
  const list = await admin.req('/api/admin/feedback');
  const rows = (list.body && list.body.feedback) || [];
  const mine = rows.find((row) => row.message === message);

  // 5. Cursor paging with limit=2 must return every row exactly once.
  const page1 = await admin.req('/api/admin/feedback?limit=2');
  const p1 = (page1.body && page1.body.feedback) || [];
  const last = p1[p1.length - 1];
  const page2 = await admin.req('/api/admin/feedback?limit=2&before=' + encodeURIComponent(last.createdAt)
    + '&beforeId=' + encodeURIComponent(last.id));
  const p2 = (page2.body && page2.body.feedback) || [];
  const ids = p1.concat(p2).map((row) => row.id);
  const newestFirst = rows.every((row, i) => i === 0 || rows[i - 1].createdAt >= row.createdAt);

  // 6. Deleting the document must keep the feedback row (it is a snapshot).
  const deleted = await user.req('/api/documents/' + encodeURIComponent(docId), { method: 'DELETE' });
  const afterDelete = await admin.req('/api/admin/feedback');
  const kept = ((afterDelete.body && afterDelete.body.feedback) || []).find((row) => row.docId === docId);

  out = {
    anonPostStatus: anonPost.status,
    anonListStatus: anonList.status,
    postedStatus: posted.status,
    postedHasId: !!(posted.body && posted.body.ok && posted.body.id),
    shortMessageStatus: shortMessage.status,
    guestStatuses: guestStatuses.join(','),
    userListStatus: userList.status,
    adminListStatus: list.status,
    rowCount: rows.length,
    rowHasContext: !!mine && mine.docId === docId && mine.docTitle === '反馈测试' && mine.page === page,
    rowHasIdentity: !!mine && !!mine.email && !!mine.userId && /feedback-smoke/.test(mine.userAgent || ''),
    newestFirst,
    pageSizes: p1.length + ',' + p2.length,
    pageIdsUnique: new Set(ids).size === ids.length,
    pageCoversAll: new Set(ids).size === rows.length,
    deleteStatus: deleted.status,
    keptAfterDelete: !!kept
  };
  ok = out.anonPostStatus === 401 && out.anonListStatus === 401 &&
    out.postedStatus === 200 && out.postedHasId && out.shortMessageStatus === 400 &&
    out.guestStatuses === '200,200,200,429' &&
    out.userListStatus === 403 && out.adminListStatus === 200 && out.rowCount === 4 &&
    out.rowHasContext && out.rowHasIdentity && out.newestFirst &&
    out.pageSizes === '2,2' && out.pageIdsUnique && out.pageCoversAll &&
    out.deleteStatus === 200 && out.keptAfterDelete;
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
