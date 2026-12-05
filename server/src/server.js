import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { createYDoc, projectYDoc, syncDocToY } from '../../shared/yjs-model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const webDir = path.join(rootDir, 'spike');
const dataDir = process.env.MYMIND_DATA_DIR ? path.resolve(process.env.MYMIND_DATA_DIR) : path.join(rootDir, 'server', 'data');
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

db.exec(`CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_id TEXT,
  hash TEXT NOT NULL,
  message TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  created_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  doc_json BLOB NOT NULL,
  stats_json TEXT
);`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_versions_doc_seq ON versions(document_id, seq)');
db.exec('CREATE INDEX IF NOT EXISTS idx_versions_seq ON versions(document_id, seq DESC)');

function currentRevision() {
  const row = db.prepare('SELECT revision FROM documents WHERE id = ?').get('shared');
  return row ? row.revision : 0;
}
function readDocument(docId) {
  const row = db.prepare('SELECT schema_version, content, revision, updated_at FROM documents WHERE id = ?').get(docId);
  if (!row) return { schemaVersion: 1, revision: 0, updatedAt: 0, content: null };
  try {
    return { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at, content: JSON.parse(row.content) };
  } catch {
    return { schemaVersion: 1, revision: row.revision, updatedAt: row.updated_at, content: null };
  }
}
function readShared() { return readDocument('shared'); }

// ---- CRDT state (single shared document for P3) ----
let sharedY = null;
let sharedYPersistTimer = null;
function ensureSharedY() {
  if (sharedY) return sharedY;
  const doc = readDocument('shared');
  sharedY = createYDoc(Y, doc.content || null);
  return sharedY;
}
function b64(update) {
  return Buffer.from(update).toString('base64');
}
function persistSharedY() {
  if (sharedYPersistTimer) { clearTimeout(sharedYPersistTimer); sharedYPersistTimer = null; }
  const content = projectYDoc(ensureSharedY());
  const now = Date.now();
  const prev = db.prepare('SELECT revision FROM documents WHERE id = ?').get('shared');
  const revision = (prev ? prev.revision : 0) + 1;
  db.prepare(
    `INSERT INTO documents (id, schema_version, content, revision, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version, content=excluded.content, revision=excluded.revision, updated_at=excluded.updated_at`
  ).run('shared', 1, JSON.stringify(content), revision, now);
  broadcastAll({ type: 'doc', revision, updatedAt: now, crdt: true });
  return { revision, updatedAt: now, content };
}
function schedulePersistSharedY() {
  if (sharedYPersistTimer) return;
  sharedYPersistTimer = setTimeout(() => { sharedYPersistTimer = null; try { persistSharedY(); } catch (e) { app.log.error(e); } }, 120);
}
function readCurrentShared() {
  ensureSharedY();
  const content = projectYDoc(sharedY);
  const row = db.prepare('SELECT revision, updated_at FROM documents WHERE id = ?').get('shared');
  return {
    schemaVersion: 1,
    revision: row ? row.revision : 0,
    updatedAt: row ? row.updated_at : 0,
    content: content.rootId ? content : null
  };
}

function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function computeStats(doc, parent) {
  const nodes = (doc && doc.nodes) || {};
  const ids = Object.keys(nodes);
  let posts = 0;
  for (const id of ids) { const n = nodes[id]; if (n && typeof n.post === 'string' && n.post.trim()) posts++; }
  let added = 0, removed = 0, changed = 0;
  if (parent && parent.nodes) {
    const p = parent.nodes;
    added = ids.filter((id) => !p[id]).length;
    removed = Object.keys(p).filter((id) => !nodes[id]).length;
    for (const id of ids) {
      const a = nodes[id], b = p[id];
      if (!b) continue;
      if (a.text !== b.text || (a.post || '') !== (b.post || '') || a.parentId !== b.parentId ||
        JSON.stringify(a.children || []) !== JSON.stringify(b.children || []) ||
        JSON.stringify(a.refs || []) !== JSON.stringify(b.refs || [])) changed++;
    }
  }
  return { nodes: ids.length, posts, added, removed, changed };
}
function rowMeta(row) {
  let stats = {};
  try { stats = JSON.parse(row.stats_json || '{}'); } catch {}
  return { id: row.id, seq: row.seq, parentId: row.parent_id, hash: row.hash, message: row.message, authorId: row.author_id, authorName: row.author_name, createdAt: row.created_at, revision: row.revision, stats };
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

function applyClientYUpdate(update, connId) {
  const y = ensureSharedY();
  const before = Y.encodeStateVector(y);
  Y.applyUpdate(y, update, 'remote');
  const diff = Y.encodeStateAsUpdate(y, before);
  if (diff.length) {
    schedulePersistSharedY();
    broadcastAll({ type: 'yjs-update', update: b64(diff), connId });
  }
  return diff;
}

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
    } else if (msg.type === 'yjs-sync' || msg.type === 'yjs-update') {
      let update;
      try { update = Buffer.from(String(msg.update || ''), 'base64'); } catch { return; }
      try {
        if (update.length) applyClientYUpdate(update, connId);
        const y = ensureSharedY();
        if (msg.type === 'yjs-sync') {
          wsSend(socket, { type: 'yjs-state', update: b64(Y.encodeStateAsUpdate(y)), revision: currentRevision() });
        }
        if (msg.seq != null) wsSend(socket, { type: 'yjs-ack', seq: msg.seq });
      } catch (e) {
        try { app.log.error(e); } catch {}
      }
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
app.get('/api/document', async () => readCurrentShared());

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
  ensureSharedY();
  const yBefore = Y.encodeStateVector(sharedY);
  syncDocToY(Y, sharedY, content, 'legacy');
  const yDiff = Y.encodeStateAsUpdate(sharedY, yBefore);
  if (yDiff.length) broadcastAll({ type: 'yjs-update', update: b64(yDiff) });
  const origin = String(req.headers['x-client-id'] || (body && body.clientId) || '');
  const originConn = String(req.headers['x-conn-id'] || '');
  broadcastAll({ type: 'doc', revision, updatedAt: now, clientId: origin, connId: originConn });
  return { ok: true, revision, updatedAt: now };
});

// ---- version history (P1: commit/list/detail; no restore/export) ----
app.post('/api/documents/:docId/versions', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const dbDoc = readDocument(docId);
  const doc = docId === 'shared'
    ? { ...dbDoc, content: readCurrentShared().content }
    : dbDoc;
  if (!doc.content || typeof doc.content.rootId !== 'string' || !doc.content.nodes) {
    return reply.code(404).send({ error: 'document not found' });
  }
  const body = req.body || {};
  const message = String(body.message || '').trim();
  if (!message || message.length > 200) return reply.code(400).send({ error: 'message required (<=200 chars)' });
  const authorId = String(req.headers['x-client-id'] || '').slice(0, 64);
  const authorName = String(body.authorName || '访客').slice(0, 40);
  const now = Date.now();
  let out;
  try {
    db.exec('BEGIN IMMEDIATE');
    const prev = db.prepare('SELECT id, seq, doc_json FROM versions WHERE document_id = ? ORDER BY seq DESC LIMIT 1').get(docId);
    const seq = (prev ? prev.seq : 0) + 1;
    const parentId = prev ? prev.id : null;
    let parentDoc = null;
    if (prev) {
      try { parentDoc = JSON.parse(zlib.gunzipSync(prev.doc_json).toString('utf8')); } catch {}
    }
    const content = doc.content;
    const hash = sha256(stableStringify(content)).slice(0, 12);
    const id = 'v_' + seq + '_' + hash.slice(0, 8);
    const stats = computeStats(content, parentDoc);
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(content)));
    db.prepare(
      `INSERT INTO versions (id, document_id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, doc_json, stats_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, docId, seq, parentId, hash, message, authorId, authorName, now, doc.revision, gz, JSON.stringify(stats));
    db.exec('COMMIT');
    out = { id, seq, parentId, hash, message, authorId, authorName, createdAt: now, revision: doc.revision, stats };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    req.log.error(e);
    return reply.code(500).send({ error: 'commit failed' });
  }
  broadcastAll({ type: 'version', docId, ...out });
  return out;
});

app.get('/api/documents/:docId/versions', async (req) => {
  const docId = String(req.params.docId || '');
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const before = Number(req.query.before) || 0;
  const rows = before
    ? db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM versions WHERE document_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(docId, before, limit)
    : db.prepare('SELECT id, seq, parent_id, hash, message, author_id, author_name, created_at, revision, stats_json FROM versions WHERE document_id = ? ORDER BY seq DESC LIMIT ?').all(docId, limit);
  return { versions: rows.map(rowMeta) };
});

app.get('/api/documents/:docId/versions/:id', async (req, reply) => {
  const docId = String(req.params.docId || '');
  const id = String(req.params.id || '');
  const row = db.prepare('SELECT * FROM versions WHERE document_id = ? AND id = ?').get(docId, id);
  if (!row) return reply.code(404).send({ error: 'version not found' });
  let doc = null;
  try { doc = JSON.parse(zlib.gunzipSync(row.doc_json).toString('utf8')); } catch {}
  return { ...rowMeta(row), doc };
});

await app.register(fastifyStatic, { root: webDir, prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return reply.sendFile('index.html');
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: '0.0.0.0' });
console.log('MyMind server on http://localhost:' + port);
