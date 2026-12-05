// P1 smoke test: versions commit/list/detail + no restore, against a temp DB.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 8791 + Math.floor(Math.random() * 80);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mymind-ver-'));
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: { ...process.env, PORT: String(port), MYMIND_DATA_DIR: dataDir },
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
async function putDoc(content) {
  const r = await fetch(base + '/api/document', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'ver-test' },
    body: JSON.stringify({ schemaVersion: 1, content })
  });
  if (!r.ok) throw new Error('PUT document ' + r.status);
  return r.json();
}
async function commit(message, authorName) {
  const r = await fetch(base + '/api/documents/shared/versions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'ver-test' },
    body: JSON.stringify({ message, authorName })
  });
  return { status: r.status, body: await r.json() };
}

let ok = false;
let out = {};
let ws = null;
const versionEvents = [];
try {
  await waitHealth();
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 3000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('error', () => {});
  });
  ws.addEventListener('message', (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'version') versionEvents.push(msg);
    } catch {}
  });
  ws.send(JSON.stringify({ type: 'join', clientId: 'ver-ws', name: 'ver-ws', color: '#123456' }));

  const d1 = doc3();
  await putDoc(d1);
  const c1 = await commit('first', 'tester');
  if (c1.status !== 201 && c1.status !== 200) throw new Error('commit1 http ' + c1.status);
  const v1 = c1.body;

  const d2 = JSON.parse(JSON.stringify(d1));
  d2.nodes.b = { id: 'b', parentId: 'a', text: 'B', children: [], refs: [], collapsed: false };
  d2.nodes.a.children = ['b'];
  await putDoc(d2);
  const c2 = await commit('second', 'tester');
  const v2 = c2.body;
  await wait(400);

  const listRes = await fetch(base + '/api/documents/shared/versions');
  const list = await listRes.json();
  const detailRes = await fetch(base + '/api/documents/shared/versions/' + encodeURIComponent(v1.id));
  const detail = await detailRes.json();
  const restoreRes = await fetch(base + '/api/documents/shared/versions/' + encodeURIComponent(v1.id) + '/restore', { method: 'POST' });
  const badRes = await fetch(base + '/api/documents/shared/versions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '' })
  });
  const missingRes = await fetch(base + '/api/documents/shared/versions/nope');

  out = {
    v1: { seq: v1.seq, parentId: v1.parentId, stats: v1.stats, hash: !!v1.hash, author: v1.authorName },
    v2: { seq: v2.seq, parentId: v2.parentId, parentMatches: v2.parentId === v1.id, stats: v2.stats },
    list: { count: list.versions.length, ids: list.versions.map((v) => v.id), leaksDoc: list.versions.some((v) => 'doc' in v) },
    detail: { seq: detail.seq, nodes: detail.doc ? Object.keys(detail.doc.nodes).length : 0, author: detail.authorName },
    restoreStatus: restoreRes.status,
    badMessageStatus: badRes.status,
    missingStatus: missingRes.status,
    wsVersions: versionEvents.map((m) => m.seq)
  };
  ok = v1.seq === 1 && v1.parentId === null && v2.seq === 2 && v2.parentId === v1.id &&
    v2.stats.added === 1 && v1.stats.nodes === 2 && v1.stats.posts === 1 &&
    list.versions.length === 2 && !out.list.leaksDoc && detail.doc && Object.keys(detail.doc.nodes).length === 2 &&
    restoreRes.status === 404 && badRes.status === 400 && missingRes.status === 404 &&
    versionEvents.length === 2 && versionEvents[0].seq === 1 && versionEvents[1].seq === 2;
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
