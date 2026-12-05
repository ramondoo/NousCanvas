import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const webDir = path.join(rootDir, 'spike');
const dataDir = path.join(rootDir, 'server', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const uploadsDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'mymind.db'));
db.exec(`CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);`);
const cols = db.prepare('PRAGMA table_info(documents)').all();
if (!cols.some((c) => c.name === 'revision')) db.exec('ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');

function currentRevision() {
  const row = db.prepare('SELECT revision FROM documents WHERE id = ?').get('shared');
  return row ? row.revision : 0;
}
function readShared() {
  const row = db.prepare('SELECT schema_version, content, revision, updated_at FROM documents WHERE id = ?').get('shared');
  if (!row) return { schemaVersion: 1, revision: 0, updatedAt: 0, content: null };
  try {
    return { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at, content: JSON.parse(row.content) };
  } catch {
    return { schemaVersion: 1, revision: row.revision, updatedAt: row.updated_at, content: null };
  }
}

const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024 });

// ---- websocket presence ----
const users = new Map(); // clientId -> { clientId, name, color, selection, sockets:Set }
function wsSend(socket, obj) { try { socket.send(JSON.stringify(obj)); } catch {} }
function broadcastAll(obj) { const s = JSON.stringify(obj); for (const u of users.values()) for (const sock of u.sockets) { try { sock.send(s); } catch {} } }
function presencePayload() {
  return {
    type: 'presence',
    users: [...users.values()].map((u) => ({ clientId: u.clientId, name: u.name, color: u.color, selection: u.selection || null }))
  };
}
function broadcastPresence() { broadcastAll(presencePayload()); }

const wss = new WebSocketServer({ server: app.server, path: '/ws' });
wss.on('connection', (socket) => {
  let cid = null;
  const connId = 'k' + Math.random().toString(36).slice(2, 10);
  socket.on('message', (raw) => {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.type === 'join') {
      cid = String(msg.clientId || '').slice(0, 64) || ('c' + Math.random().toString(36).slice(2));
      const name = String(msg.name || '访客').slice(0, 24);
      const color = String(msg.color || '#2563eb').slice(0, 16);
      const existing = users.get(cid);
      if (existing) { existing.sockets.add(socket); existing.name = name; existing.color = color; }
      else users.set(cid, { clientId: cid, name, color, selection: null, sockets: new Set([socket]) });
      wsSend(socket, { type: 'welcome', clientId: cid, connId, revision: currentRevision() });
      broadcastPresence();
    } else if (msg.type === 'presence' && cid && users.has(cid)) {
      const sel = msg.selection;
      users.get(cid).selection = (sel && sel.nodeId) ? { nodeId: String(sel.nodeId).slice(0, 120), text: String(sel.text || '').slice(0, 80) } : null;
      broadcastPresence();
    }
  });
  socket.on('close', () => {
    if (!cid || !users.has(cid)) return;
    const u = users.get(cid);
    u.sockets.delete(socket);
    if (u.sockets.size === 0) users.delete(cid);
    broadcastPresence();
  });
  socket.on('error', () => {});
});

app.get('/api/health', async () => ({ ok: true }));
app.get('/api/document', async () => readShared());

app.post('/api/upload', async (req, reply) => {
  const body = req.body;
  const m = /^data:(image\/(png|jpeg|jpg|gif|webp|svg\+xml));base64,(.+)$/.exec(String((body && body.dataUrl) || ''));
  if (!m) return reply.code(400).send({ error: 'invalid image dataUrl' });
  const subtype = m[2];
  const ext = subtype === 'jpeg' ? 'jpg' : (subtype === 'svg+xml' ? 'svg' : subtype);
  let buf;
  try { buf = Buffer.from(m[3], 'base64'); } catch { return reply.code(400).send({ error: 'bad base64' }); }
  if (buf.length > 10 * 1024 * 1024) return reply.code(413).send({ error: 'image too large (max 10MB)' });
  const id = 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + ext;
  fs.writeFileSync(path.join(uploadsDir, id), buf);
  return { url: '/uploads/' + id };
});

app.get('/uploads/:file', async (req, reply) => {
  const file = path.basename(String(req.params.file || ''));
  const full = path.join(uploadsDir, file);
  if (!file || !fs.existsSync(full)) return reply.code(404).send({ error: 'not found' });
  const ext = path.extname(file).toLowerCase();
  const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
  reply.type(types[ext] || 'application/octet-stream');
  return reply.send(fs.createReadStream(full));
});

app.put('/api/document', async (req, reply) => {
  const body = req.body;
  const content = body && body.content;
  if (!content || typeof content !== 'object' || typeof content.rootId !== 'string' || !content.nodes || typeof content.nodes !== 'object') {
    return reply.code(400).send({ error: 'invalid document' });
  }
  const now = Date.now();
  const schemaVersion = Number(body.schemaVersion) || 1;
  const json = JSON.stringify(content);
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get('shared');
  const revision = (prev ? prev.revision : 0) + 1;
  db.prepare(
    `INSERT INTO documents (id, schema_version, content, revision, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version, content=excluded.content, revision=excluded.revision, updated_at=excluded.updated_at`
  ).run('shared', schemaVersion, json, revision, now);
  const origin = String(req.headers['x-client-id'] || (body && body.clientId) || '');
  const originConn = String(req.headers['x-conn-id'] || '');
  broadcastAll({ type: 'doc', revision, updatedAt: now, clientId: origin, connId: originConn });
  return { ok: true, revision, updatedAt: now };
});

await app.register(fastifyStatic, { root: webDir, prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return reply.sendFile('index.html');
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: '0.0.0.0' });
console.log('MyMind server on http://localhost:' + port);
