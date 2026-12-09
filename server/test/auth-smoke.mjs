// P4 auth/multi-doc/invite/permission smoke, self-contained temp server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 8971 + Math.floor(Math.random() * 20);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-auth-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  // This suite covers the opt-in email verification flow explicitly.
  env: { ...process.env, PORT: String(port), NOUSCANVAS_DATA_DIR: dataDir, AI_DISABLED: '1', NOUSCANVAS_EMAIL_VERIFICATION: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function health() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}
const cookies = {};
async function req(who, p, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (cookies[who]) headers.Cookie = cookies[who];
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + p, Object.assign({}, opts, { headers }));
  const set = r.headers.get('set-cookie');
  if (set) cookies[who] = set.split(';')[0];
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}
function user(prefix) {
  const n = prefix + Date.now();
  return { email: n + '@example.com', username: n, password: 'password123' };
}
async function registerVerify(who, u, beforeVerify) {
  const reg = await req(who, '/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: u.email, username: u.username, password: u.password, passwordConfirm: u.password })
  });
  if (reg.status !== 200 || !reg.body.devVerificationUrl) throw new Error('register/verification not available ' + JSON.stringify(reg));
  if (beforeVerify) await beforeVerify(reg);
  const verify = await fetch(reg.body.devVerificationUrl, { redirect: 'manual' });
  if (verify.status !== 302 && verify.status !== 303) throw new Error('verify ' + verify.status);
  const login = await req(who, '/api/auth/login', { method: 'POST', body: JSON.stringify({ email: u.email, password: u.password }) });
  if (login.status !== 200) throw new Error('login after verify ' + login.status + ' ' + JSON.stringify(login.body));
  return { reg, login };
}

let ok = false, out = {};
try {
  await health();
  const A = user('alice'), B = user('bob'), C = user('carol'), D = user('dave');
  const unauth = await req('x', '/api/documents');
  const mismatch = await req('x', '/api/auth/register', {
    method: 'POST', body: JSON.stringify({ email: A.email, username: A.username, password: A.password, passwordConfirm: 'different123' })
  });
  const ra = await registerVerify('a', A);
  const docA = ra.login.body.documents[0];
  const feedback = await req('a', '/api/feedback', { method: 'POST', body: JSON.stringify({ message: 'smoke feedback', docId: docA.id, docTitle: docA.title }) });
  const feedbackUnauth = await req('x', '/api/feedback', { method: 'POST', body: JSON.stringify({ message: 'smoke feedback' }) });
  const sampleDoc = {
    rootId: 'root',
    nodes: {
      root: { id: 'root', parentId: null, text: '测试文档', children: ['a'], refs: [], collapsed: false, post: '' },
      a: { id: 'a', parentId: 'root', text: '分支 A', children: [], refs: ['root'], collapsed: false, post: '这是分支A的帖子内容', tags: ['重点'] }
    }
  };
  const aiSummary = await req('a', '/api/ai/summary', { method: 'POST', body: JSON.stringify({ title: '测试文档', content: sampleDoc }) });
  const aiReport = await req('a', '/api/ai/report', { method: 'POST', body: JSON.stringify({ title: '测试文档', content: sampleDoc, instruction: '生成报告' }) });
  const aiMindmap = await req('a', '/api/ai/mindmap', { method: 'POST', body: JSON.stringify({ text: '产品规划\n- 用户\n  - 登录\n- 功能' }) });
  const aiUnauth = await req('x', '/api/ai/summary', { method: 'POST', body: JSON.stringify({ title: 'x', content: sampleDoc }) });
  const created = await req('a', '/api/documents', { method: 'POST', body: JSON.stringify({ title: 'A second' }) });
  const doc2 = created.body.document;
  const inviteB = await req('a', '/api/documents/' + doc2.id + '/invites', { method: 'POST', body: JSON.stringify({ email: B.email }) });
  let unverifiedLogin = null;
  let unverifiedRole = null;
  const rb = await registerVerify('b', B, async () => {
    const pre = await req('b', '/api/auth/login', { method: 'POST', body: JSON.stringify({ email: B.email, password: B.password }) });
    unverifiedLogin = pre.status;
    unverifiedRole = pre.body && pre.body.user && pre.body.user.role;
  });
  const bDocs = await req('b', '/api/documents');
  const bContent = await req('b', '/api/documents/' + doc2.id + '/content');
  const rc = await registerVerify('c', C);
  const cDenied = await req('c', '/api/documents/' + doc2.id + '/content');
  const cInviteByB = await req('b', '/api/documents/' + doc2.id + '/invites', { method: 'POST', body: JSON.stringify({ email: D.email }) });
  const inviteC = await req('a', '/api/documents/' + doc2.id + '/invites', { method: 'POST', body: JSON.stringify({ email: C.email }) });
  const cAllowed = await req('c', '/api/documents/' + doc2.id + '/content');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
  const up = await req('a', '/api/documents/' + doc2.id + '/upload', { method: 'POST', body: JSON.stringify({ dataUrl: png }) });
  const imgB = await req('b', '/uploads/' + (up.body && up.body.id));
  const imgC = await req('c', '/uploads/' + (up.body && up.body.id));
  const imgNoAuth = await req('x', '/uploads/' + (up.body && up.body.id));
  const ver = await req('b', '/api/documents/' + doc2.id + '/versions', { method: 'POST', body: JSON.stringify({ message: 'bob version' }) });
  const verList = await req('c', '/api/documents/' + doc2.id + '/versions');

  // Legacy shared doc must be claimed by the next verified registration when owner_id is NULL.
  const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));
  db.prepare("INSERT OR IGNORE INTO documents (id, schema_version, content, revision, updated_at, owner_id, title) VALUES ('shared', 1, ?, 5, ?, NULL, NULL)")
    .run(JSON.stringify({ rootId: 'root', nodes: { root: { id: 'root', parentId: null, text: 'Legacy', children: [], refs: [], collapsed: false, post: '' } } }), Date.now());
  db.close();
  const rd = await registerVerify('d', D);
  const dDocs = await req('d', '/api/documents');
  let shared = null;
  for (const d of (dDocs.body.documents || [])) if (d.id === 'shared') shared = d;

  // Only the owner can delete; deletion removes the document and its access.
  const delByMember = await req('b', '/api/documents/' + doc2.id, { method: 'DELETE' });
  const delByOwner = await req('a', '/api/documents/' + doc2.id, { method: 'DELETE' });
  const afterDelete = await req('a', '/api/documents');
  const deletedContent = await req('a', '/api/documents/' + doc2.id + '/content');
  const stillListed = (afterDelete.body.documents || []).some((d) => d.id === doc2.id);

  out = {
    unauth: unauth.status,
    mismatch: mismatch.status,
    registerA: ra.reg.status,
    verificationRequired: !!ra.reg.body.verification_required,
    unverifiedLogin,
    unverifiedRole,
    created: created.status,
    feedback: feedback.status,
    feedbackUnauth: feedbackUnauth.status,
    aiSummary: aiSummary.status,
    aiSummaryHasText: !!(aiSummary.body && aiSummary.body.summary),
    aiReport: aiReport.status,
    aiReportHasMarkdown: !!(aiReport.body && /^#/m.test(aiReport.body.report || '')),
    aiReportHasPost: !!(aiReport.body && String(aiReport.body.report || '').includes('这是分支A的帖子内容')),
    aiReportHasTags: !!(aiReport.body && String(aiReport.body.report || '').includes('重点')),
    aiReportHasRefs: !!(aiReport.body && String(aiReport.body.report || '').includes('引用')),
    aiMindmap: aiMindmap.status,
    aiMindmapNodes: aiMindmap.body && aiMindmap.body.content ? Object.keys(aiMindmap.body.content.nodes || {}).length : -1,
    aiUnauth: aiUnauth.status,
    inviteB: inviteB.status + ':' + (inviteB.body && inviteB.body.status),
    registerB: rb.login.status,
    bDocs: bDocs.body.documents ? bDocs.body.documents.length : -1,
    bContent: bContent.status,
    cDenied: cDenied.status,
    cInviteByB: cInviteByB.status,
    inviteC: inviteC.status + ':' + (inviteC.body && inviteC.body.status),
    cAllowed: cAllowed.status,
    upload: up.status,
    imgB: imgB.status, imgC: imgC.status, imgNoAuth: imgNoAuth.status,
    version: ver.status, versionList: verList.status,
    sharedClaimed: !!(shared && shared.role === 'owner'),
    deleteByMember: delByMember.status,
    deleteByOwner: delByOwner.status,
    deletedContent: deletedContent.status,
    stillListed
  };
  ok = unauth.status === 401 && mismatch.status === 400 && ra.reg.status === 200 && out.verificationRequired &&
    unverifiedLogin === 200 && out.unverifiedRole === 'unverified' && created.status === 200 &&
    feedback.status === 200 && feedbackUnauth.status === 401 &&
    aiSummary.status === 200 && out.aiSummaryHasText && aiMindmap.status === 200 && out.aiMindmapNodes >= 3 && aiUnauth.status === 401 &&
    aiReport.status === 200 && out.aiReportHasMarkdown &&
    out.aiReportHasPost && out.aiReportHasTags && out.aiReportHasRefs &&
    inviteB.body.status === 'invited' && rb.login.status === 200 && bDocs.body.documents.length === 2 && bContent.status === 200 &&
    cDenied.status === 403 && cInviteByB.status === 403 && inviteC.body.status === 'added' && cAllowed.status === 200 &&
    up.status === 200 && imgB.status === 200 && imgC.status === 200 && imgNoAuth.status === 401 &&
    ver.status === 200 && verList.status === 200 && out.sharedClaimed &&
    delByMember.status === 403 && delByOwner.status === 200 && deletedContent.status === 403 && !stillListed;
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

