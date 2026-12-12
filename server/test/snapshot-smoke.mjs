// Smoke test: snapshots commit/list/detail/restore against a temp DB.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createYDoc, syncDocToY } from '../../shared/yjs-model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 8791 + Math.floor(Math.random() * 80);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-snap-'));
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: { ...process.env, PORT: String(port), NOUSCANVAS_DATA_DIR: dataDir, AI_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) return;
    } catch {}
    await wait(100);
  }
  throw new Error('server did not become healthy');
}
function doc3() {
  return {
    rootId: 'r',
    nodes: {
      r: { id: 'r', parentId: null, text: 'R', children: ['a'], refs: [], collapsed: false },
      a: { id: 'a', parentId: 'r', text: 'A', children: [], refs: [], collapsed: false, post: '# hi' }
    }
  };
}
let cookie = '';
let docId = '';
async function putDoc(content) {
  const r = await fetch(base + '/api/documents/' + encodeURIComponent(docId) + '/content', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'snap-test', Cookie: cookie },
    body: JSON.stringify({ schemaVersion: 1, content })
  });
  if (!r.ok) throw new Error('PUT document ' + r.status);
  return r.json();
}
async function commit(message) {
  const r = await fetch(base + '/api/documents/' + encodeURIComponent(docId) + '/snapshots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'snap-test', Cookie: cookie },
    body: JSON.stringify({ message })
  });
  return { status: r.status, body: await r.json() };
}

let ok = false;
let out = {};
let ws = null;
const snapshotEvents = [];
const restoreEvents = [];
try {
  await waitHealth();
  const reg = await fetch(base + '/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'snapshot@example.com', username: 'snapshot-tester', password: 'password123', passwordConfirm: 'password123' })
  });
  if (!reg.ok) throw new Error('register failed ' + reg.status);
  const regBody = await reg.json();
  // Email verification is optional; when disabled the account is ready at once.
  if (regBody.devVerificationUrl) {
    const verify = await fetch(regBody.devVerificationUrl, { redirect: 'manual' });
    if (verify.status !== 302 && verify.status !== 303) throw new Error('verify failed ' + verify.status);
  }
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'snapshot@example.com', password: 'password123' })
  });
  if (!login.ok) throw new Error('login failed ' + login.status);
  const loginSet = login.headers.get('set-cookie');
  cookie = loginSet ? loginSet.split(';')[0] : '';
  const loginBody = await login.json();
  docId = loginBody.documents[0].id;
  ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 3000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('error', () => {});
  });
  ws.addEventListener('message', (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'snapshot') snapshotEvents.push(msg);
      if (msg.type === 'doc' && msg.restored) restoreEvents.push(msg);
    } catch {}
  });
  ws.send(JSON.stringify({ type: 'join', docId, clientId: 'snap-ws', name: 'snap-ws', color: '#123456' }));

  const d1 = doc3();
  await putDoc(d1);
  const c1 = await commit('first');
  if (c1.status !== 201 && c1.status !== 200) throw new Error('commit1 http ' + c1.status);
  const s1 = c1.body;

  const d2 = JSON.parse(JSON.stringify(d1));
  d2.nodes.b = { id: 'b', parentId: 'a', text: 'B', children: [], refs: [], collapsed: false };
  d2.nodes.a.children = ['b'];
  await putDoc(d2);
  const c2 = await commit('second');
  const s2 = c2.body;
  await wait(400);

  const sbase = '/api/documents/' + encodeURIComponent(docId) + '/snapshots';
  const listRes = await fetch(base + sbase, { headers: { Cookie: cookie } });
  const list = await listRes.json();
  const detailRes = await fetch(base + sbase + '/' + encodeURIComponent(s1.id), { headers: { Cookie: cookie } });
  const detail = await detailRes.json();
  const restoreRes = await fetch(base + sbase + '/' + encodeURIComponent(s1.id) + '/restore', {
    method: 'POST', headers: { Cookie: cookie }
  });
  const restoreBody = await restoreRes.json();
  await wait(200);
  const contentAfterRes = await fetch(base + '/api/documents/' + encodeURIComponent(docId) + '/content', { headers: { Cookie: cookie } });
  const contentAfter = await contentAfterRes.json();

  // A delta produced before the restore must not resurrect replaced content.
  // This WS client joined before the restore, so its epoch is stale.
  const evil = JSON.parse(JSON.stringify(doc3()));
  evil.nodes.evil = { id: 'evil', parentId: 'r', text: 'evil', children: [], refs: [], collapsed: false };
  evil.nodes.r.children = ['a', 'evil'];
  const staleY = createYDoc(Y, d1);
  const beforeStale = Y.encodeStateVector(staleY);
  syncDocToY(Y, staleY, evil, 'test');
  const staleUpdate = Y.encodeStateAsUpdate(staleY, beforeStale);
  ws.send(JSON.stringify({ type: 'yjs-update', update: Buffer.from(staleUpdate).toString('base64'), seq: 99 }));
  await wait(250);
  const afterStaleRes = await fetch(base + '/api/documents/' + encodeURIComponent(docId) + '/content', { headers: { Cookie: cookie } });
  const afterStale = await afterStaleRes.json();
  const staleIgnored = !(afterStale.content && afterStale.content.nodes && afterStale.content.nodes.evil);

  const listAfterRes = await fetch(base + sbase, { headers: { Cookie: cookie } });
  const listAfter = await listAfterRes.json();
  const missingRestoreRes = await fetch(base + sbase + '/nope/restore', { method: 'POST', headers: { Cookie: cookie } });
  const unauthRestoreRes = await fetch(base + sbase + '/' + encodeURIComponent(s1.id) + '/restore', { method: 'POST' });
  const badRes = await fetch(base + sbase, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ message: '' })
  });
  const missingRes = await fetch(base + sbase + '/nope', { headers: { Cookie: cookie } });

  out = {
    s1: { seq: s1.seq, parentId: s1.parentId, stats: s1.stats, hash: !!s1.hash, author: s1.authorName },
    s2: { seq: s2.seq, parentId: s2.parentId, parentMatches: s2.parentId === s1.id, stats: s2.stats },
    list: { count: list.snapshots.length, ids: list.snapshots.map((v) => v.id), leaksDoc: list.snapshots.some((v) => 'doc' in v) },
    detail: { seq: detail.seq, nodes: detail.doc ? Object.keys(detail.doc.nodes).length : 0, author: detail.authorName },
    restoreStatus: restoreRes.status,
    restore: {
      nodes: restoreBody.content ? Object.keys(restoreBody.content.nodes).length : 0,
      hasB: !!(restoreBody.content && restoreBody.content.nodes.b),
      snapshotSeq: restoreBody.snapshotSeq,
      revision: restoreBody.revision,
      contentNodes: contentAfter.content ? Object.keys(contentAfter.content.nodes).length : 0,
      contentHasB: !!(contentAfter.content && contentAfter.content.nodes.b),
      snapshotsAfter: listAfter.snapshots ? listAfter.snapshots.length : -1,
      staleIgnored
    },
    missingRestoreStatus: missingRestoreRes.status,
    unauthRestoreStatus: unauthRestoreRes.status,
    badMessageStatus: badRes.status,
    missingStatus: missingRes.status,
    wsSnapshots: snapshotEvents.map((m) => m.seq),
    wsRestores: restoreEvents.map((m) => ({ snapshotSeq: m.snapshotSeq, revision: m.revision }))
  };
  ok = s1.seq === 1 && s1.parentId === null && s2.seq === 2 && s2.parentId === s1.id &&
    s2.stats.added === 1 && s1.stats.nodes === 2 && s1.stats.posts === 1 &&
    list.snapshots.length === 2 && !out.list.leaksDoc && detail.doc && Object.keys(detail.doc.nodes).length === 2 &&
    restoreRes.status === 200 && out.restore.nodes === 2 && !out.restore.hasB && out.restore.snapshotSeq === 1 &&
    out.restore.contentNodes === 2 && !out.restore.contentHasB && out.restore.snapshotsAfter === 2 &&
    out.restore.staleIgnored &&
    missingRestoreRes.status === 404 && unauthRestoreRes.status === 401 &&
    badRes.status === 400 && missingRes.status === 404 &&
    snapshotEvents.length === 2 && snapshotEvents[0].seq === 1 && snapshotEvents[1].seq === 2 &&
    restoreEvents.length === 1 && restoreEvents[0].snapshotSeq === 1;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error(logs.slice(-1200));
} finally {
  if (ws) { try { ws.close(); } catch {} }
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
