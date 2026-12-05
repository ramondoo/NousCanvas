// B2 smoke test: two WS clients, presence, selection, doc broadcast.
const BASE = process.env.MYMIND_BASE || 'http://localhost:8787';
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const msgs = [];
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 3000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      ws.send(JSON.stringify({ type: 'join', clientId: name, name, color: '#123456' }));
      resolve({ ws, msgs });
    });
    ws.addEventListener('message', (e) => { try { msgs.push(JSON.parse(e.data)); } catch {} });
    ws.addEventListener('error', () => {});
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

b.ws.send(JSON.stringify({ type: 'presence', selection: { nodeId: 'n1', text: 'Node1' } }));
await wait(300);
const selectionSeen = a.msgs.some((m) => m.type === 'presence' && m.users.some((u) => u.selection && u.selection.text === 'Node1'));

const putRes = await fetch(BASE + '/api/document', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'test-a' },
  body: JSON.stringify({ schemaVersion: 1, content: { rootId: 'r', nodes: { r: { id: 'r', parentId: null, text: 'R', children: [], refs: [], collapsed: false } } } })
});
const put = await putRes.json();
await wait(400);
const docA = a.msgs.filter((m) => m.type === 'doc').length;
const docB = b.msgs.filter((m) => m.type === 'doc').length;
const docA2 = a2.msgs.filter((m) => m.type === 'doc').length;

console.log(JSON.stringify({ usersBefore, usersAfterSameId, selectionSeen, revision: put.revision, docA, docB, docA2 }));
const ok = usersBefore >= 2 && usersAfterSameId === usersBefore && selectionSeen && typeof put.revision === 'number' && docA >= 1 && docB >= 1 && docA2 >= 1;
a.ws.close(); a2.ws.close(); b.ws.close();
process.exit(ok ? 0 : 1);
