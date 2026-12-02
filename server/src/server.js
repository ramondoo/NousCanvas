import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const webDir = path.join(rootDir, 'spike');
const dataDir = path.join(rootDir, 'server', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'mymind.db'));
db.exec(`CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);`);

const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024 });

function readShared() {
  const row = db.prepare('SELECT schema_version, content, updated_at FROM documents WHERE id = ?').get('shared');
  if (!row) return { schemaVersion: 1, updatedAt: 0, content: null };
  try {
    return { schemaVersion: row.schema_version, updatedAt: row.updated_at, content: JSON.parse(row.content) };
  } catch {
    return { schemaVersion: 1, updatedAt: row.updated_at, content: null };
  }
}

app.get('/api/health', async () => ({ ok: true }));

app.get('/api/document', async () => readShared());

app.put('/api/document', async (req, reply) => {
  const body = req.body;
  const content = body && body.content;
  if (!content || typeof content !== 'object' || typeof content.rootId !== 'string' || !content.nodes || typeof content.nodes !== 'object') {
    return reply.code(400).send({ error: 'invalid document' });
  }
  const now = Date.now();
  const schemaVersion = Number(body.schemaVersion) || 1;
  const json = JSON.stringify(content);
  db.prepare(
    `INSERT INTO documents (id, schema_version, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version, content=excluded.content, updated_at=excluded.updated_at`
  ).run('shared', schemaVersion, json, now);
  return { ok: true, updatedAt: now };
});

await app.register(fastifyStatic, { root: webDir, prefix: '/' });

app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return reply.sendFile('index.html');
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: '0.0.0.0' });
console.log('MyMind server on http://localhost:' + port);
