// P4 smoke: authenticated per-doc presence, selection, doc broadcast.
import { WebSocket } from 'ws';
const BASE = process.env.NOUSCANVAS_BASE || 'http://127.0.0.1:8893';
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'ws-' + Date.now() + '@example.com', username: 'ws-' + Date.now(), password: 'password123', passwordConfirm: 'password123' })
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
const setCookie = login.headers.get('set-cookie');
const cookie = setCookie ? setCookie.split(';')[0] : '';
const loginBody = await login.json();
const docId = loginBody.documents[0].id;

function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL, { headers: { Cookie: cookie } });
    const msgs = [];
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 3000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.send(JSON.stringify({ type: 'join', docId, clientId: name, name, color: '#123456' }));
      resolve({ ws, msgs });
    });
    ws.on('message', (e) => { try { msgs.push(JSON.parse(String(e))); } catch {} });
    ws.on('error', () => {});
  });
}

const a = await connect('test-a');
const b = await connect('test-b');
await wait(400);

const presence = b.msgs.filter((m) => m.type === 'presence').pop();
const usersBefore = presence ? presence.users.length : 0;

// same clientId on a second connection must NOT create a new user, and still get broadcasts
const a2 = await connect('test-a');
await wait(350);
const presence2 = a2.msgs.filter((m) => m.type === 'presence').pop();
const usersAfterSameId = presence2 ? presence2.users.length : 0;

b.ws.send(JSON.stringify({ type: 'presence', selection: { nodeId: 'n1', iid: 'root#1', text: 'Node1' } }));
await wait(300);
const selectionSeen = a.msgs.some((m) => m.type === 'presence' && m.users.some((u) => u.selection && u.selection.text === 'Node1' && u.selection.iid === 'root#1'));
// An iid that is not a plain structural id must be dropped, not rebroadcast.
b.ws.send(JSON.stringify({ type: 'presence', selection: { nodeId: 'n1', iid: 'bad iid!', text: 'Node1' } }));
await wait(300);
const badIidDropped = a.msgs.some((m) => m.type === 'presence' && m.users.some((u) => u.selection && u.selection.nodeId === 'n1' && u.selection.iid === ''));

const putRes = await fetch(BASE + '/api/documents/' + encodeURIComponent(docId) + '/content', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'test-a', Cookie: cookie },
  body: JSON.stringify({ schemaVersion: 1, content: { rootId: 'r', nodes: { r: { id: 'r', parentId: null, text: 'R', children: [], refs: [], collapsed: false } } } })
});
const put = await putRes.json();
await wait(400);
const docA = a.msgs.filter((m) => m.type === 'doc').length;
const docB = b.msgs.filter((m) => m.type === 'doc').length;
const docA2 = a2.msgs.filter((m) => m.type === 'doc').length;

console.log(JSON.stringify({ usersBefore, usersAfterSameId, selectionSeen, badIidDropped, revision: put.revision, docA, docB, docA2 }));
const ok = usersBefore >= 2 && usersAfterSameId === usersBefore && selectionSeen && badIidDropped && typeof put.revision === 'number' && docA >= 1 && docB >= 1 && docA2 >= 1;
a.ws.close(); a2.ws.close(); b.ws.close();
process.exit(ok ? 0 : 1);
