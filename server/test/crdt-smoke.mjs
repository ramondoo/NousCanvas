// P3 CRDT/WS smoke test against a running server on 8893 (temporary DB).
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { createYDoc, projectYDoc, syncDocToY } from '../../shared/yjs-model.js';

const BASE = process.env.NOUSCANVAS_BASE || process.env.MYMIND_BASE || 'http://127.0.0.1:8893';
const WS = BASE.replace(/^http/, 'ws') + '/ws';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function makeDoc() {
  return {
    rootId: 'r',
    nodes: {
      r: { id: 'r', parentId: null, text: 'Root', children: ['a'], refs: [], collapsed: false, post: '', tags: [] },
      a: { id: 'a', parentId: 'r', text: 'A', children: [], refs: [], collapsed: false, post: 'line1\nline2', tags: ['smoke', '标签A'] }
    }
  };
}
function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS, { headers: { Cookie: cookie } });
    const messages = [];
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 3000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.send(JSON.stringify({ type: 'join', docId, clientId: name, name: name, color: '#123456' }));
      resolve({ ws, messages });
    });
    ws.on('message', (raw) => { try { messages.push(JSON.parse(String(raw))); } catch {} });
    ws.on('error', () => {});
  });
}
let cookie = '';
let docId = '';
async function getContent() {
  return await (await fetch(BASE + '/api/documents/' + encodeURIComponent(docId) + '/content', { headers: { Cookie: cookie } })).json();
}
function send(ws, msg) { ws.send(JSON.stringify(msg)); }
async function waitMsg(messages, pred, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const m of messages) if (pred(m)) return m;
    await wait(30);
  }
  throw new Error('message timeout');
}
function fullUpdate(y) { return Buffer.from(Y.encodeStateAsUpdate(y)).toString('base64'); }

const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'crdt-' + Date.now() + '@example.com', username: 'crdt-' + Date.now(), password: 'password123', passwordConfirm: 'password123' })
});
if (!reg.ok) throw new Error('register ' + reg.status);
const regBody = await reg.json();
// Email verification is optional; when disabled the account is ready at once.
if (regBody.devVerificationUrl) {
  const verify = await fetch(regBody.devVerificationUrl, { redirect: 'manual' });
  if (verify.status !== 302 && verify.status !== 303) throw new Error('verify ' + verify.status);
}
const login = await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: regBody.email, password: 'password123' })
});
if (!login.ok) throw new Error('login ' + login.status);
const loginCookie = login.headers.get('set-cookie');
cookie = loginCookie ? loginCookie.split(';')[0] : '';
const loginBody = await login.json();
docId = loginBody.documents[0].id;

// Regression: an empty Y.Doc encodes as a 2-byte update. The server must still
// recognize it as content-less and hydrate the starter document from SQLite,
// rather than persisting an empty document.
const starterProbe = await connect('crdt-starter');
const yProbe = new Y.Doc();
send(starterProbe.ws, { type: 'yjs-sync', update: fullUpdate(yProbe), seq: 1 });
await waitMsg(starterProbe.messages, (m) => m.type === 'yjs-state');
await waitMsg(starterProbe.messages, (m) => m.type === 'yjs-ack' && m.seq === 1);
await wait(200);
const starterContent = await getContent();
if (!starterContent.content || Object.keys(starterContent.content.nodes || {}).length !== 1) {
  throw new Error('starter document was not hydrated from SQLite');
}
starterProbe.ws.close();
await wait(100);

// Reset the auto-created starter document through the legacy full-doc endpoint,
// so the Y.Doc starts from the compact fixture (instead of root-only starter).
const reset = await fetch(BASE + '/api/documents/' + encodeURIComponent(docId) + '/content', {
  method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({ schemaVersion: 1, content: makeDoc() })
});
if (!reset.ok) throw new Error('reset doc ' + reset.status);

const a = await connect('crdt-a');
const yA = createYDoc(Y, null);
send(a.ws, { type: 'yjs-sync', update: fullUpdate(yA), seq: 1 });
const aState = await waitMsg(a.messages, (m) => m.type === 'yjs-state');
Y.applyUpdate(yA, Buffer.from(aState.update, 'base64'));
await waitMsg(a.messages, (m) => m.type === 'yjs-ack' && m.seq === 1);
await wait(300);
let res = await getContent();
const afterA = res.content && res.content.nodes ? Object.keys(res.content.nodes).length : -1;

const b = await connect('crdt-b');
const yB = createYDoc(Y, null);
send(b.ws, { type: 'yjs-sync', update: fullUpdate(yB), seq: 1 });
const stateMsg = await waitMsg(b.messages, (m) => m.type === 'yjs-state');
Y.applyUpdate(yB, Buffer.from(stateMsg.update, 'base64'));
await waitMsg(b.messages, (m) => m.type === 'yjs-ack' && m.seq === 1);
a.messages.length = 0;

// B edits A's text and adds C, then sends an incremental update.
const before = Y.encodeStateVector(yB);
const pB = projectYDoc(yB);
pB.nodes.a.text = 'A from B';
pB.nodes.c = { id: 'c', parentId: 'r', text: 'C from B', children: [], refs: [], collapsed: false, post: '' };
pB.nodes.r.children = ['a', 'c'];
syncDocToY(Y, yB, pB, 'local');
const bUpdate = Y.encodeStateAsUpdate(yB, before);
send(b.ws, { type: 'yjs-update', update: Buffer.from(bUpdate).toString('base64'), seq: 2 });
await waitMsg(b.messages, (m) => m.type === 'yjs-ack' && m.seq === 2);
await waitMsg(a.messages, (m) => m.type === 'yjs-update');
const incoming = a.messages.filter((m) => m.type === 'yjs-update').pop();
Y.applyUpdate(yA, Buffer.from(incoming.update, 'base64'));
const pA = projectYDoc(yA);
await wait(300);
res = await getContent();
const serverNodes = res.content && res.content.nodes ? Object.keys(res.content.nodes).length : -1;

// Concurrent edits from the same base: A edits A text, B edits C + adds D.
const vA = Y.encodeStateVector(yA);
const pA2 = projectYDoc(yA);
pA2.nodes.a.text = 'A concurrent';
syncDocToY(Y, yA, pA2, 'local');
const updateA = Y.encodeStateAsUpdate(yA, vA);
const vB = Y.encodeStateVector(yB);
const pB2 = projectYDoc(yB);
pB2.nodes.c.text = 'C from B concurrent';
pB2.nodes.d = { id: 'd', parentId: 'r', text: 'D from B', children: [], refs: [], collapsed: false, post: '' };
pB2.nodes.r.children = ['a', 'c', 'd'];
syncDocToY(Y, yB, pB2, 'local');
const updateB = Y.encodeStateAsUpdate(yB, vB);
send(a.ws, { type: 'yjs-update', update: Buffer.from(updateA).toString('base64'), seq: 3 });
send(b.ws, { type: 'yjs-update', update: Buffer.from(updateB).toString('base64'), seq: 4 });
await waitMsg(a.messages, (m) => m.type === 'yjs-ack' && m.seq === 3);
await waitMsg(b.messages, (m) => m.type === 'yjs-ack' && m.seq === 4);
Y.applyUpdate(yA, updateB);
Y.applyUpdate(yB, updateA);
await wait(500);
res = await getContent();
const serverConcurrent = res.content;
const convergedA = projectYDoc(yA);
const convergedB = projectYDoc(yB);
const concurrent = {
  serverNodes: serverConcurrent ? Object.keys(serverConcurrent.nodes).length : -1,
  serverAText: serverConcurrent && serverConcurrent.nodes.a ? serverConcurrent.nodes.a.text : null,
  serverCText: serverConcurrent && serverConcurrent.nodes.c ? serverConcurrent.nodes.c.text : null,
  serverD: !!(serverConcurrent && serverConcurrent.nodes.d),
  aCText: convergedA.nodes.c ? convergedA.nodes.c.text : null,
  bAText: convergedB.nodes.a ? convergedB.nodes.a.text : null,
  sameNodes: Object.keys(convergedA.nodes).sort().join(',') === Object.keys(convergedB.nodes).sort().join(',')
};

const vbase = BASE + '/api/documents/' + encodeURIComponent(docId) + '/versions';
const v = await (await fetch(vbase, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({ message: 'crdt smoke' })
})).json();
const detail = await (await fetch(vbase + '/' + encodeURIComponent(v.id), { headers: { Cookie: cookie } })).json();
const out = {
  afterA,
  aSeesBText: pA.nodes.a && pA.nodes.a.text,
  aSeesC: !!(pA.nodes.a && pA.nodes.c),
  tags: res.content && res.content.nodes.a ? (res.content.nodes.a.tags || []) : null,
  serverNodes,
  versionNodes: detail.doc ? Object.keys(detail.doc.nodes).length : -1,
  versionText: detail.doc && detail.doc.nodes.a ? detail.doc.nodes.a.text : null,
  versionTags: detail.doc && detail.doc.nodes.a ? (detail.doc.nodes.a.tags || []) : null,
  concurrent
};
console.log(JSON.stringify(out));
a.ws.close(); b.ws.close();
const ok = afterA === 2 && out.aSeesBText === 'A from B' && out.aSeesC && serverNodes === 3 &&
  concurrent.serverNodes === 4 && concurrent.serverAText === 'A concurrent' &&
  concurrent.serverCText === 'C from B concurrent' && concurrent.serverD &&
  concurrent.aCText === 'C from B concurrent' && concurrent.bAText === 'A concurrent' && concurrent.sameNodes &&
  (out.tags || []).join(',') === 'smoke,标签A' && (out.versionTags || []).join(',') === 'smoke,标签A' &&
  out.versionNodes === 4 && out.versionText === 'A concurrent';
process.exit(ok ? 0 : 1);
