// Smoke: upload lifecycle and startup reconciliation between disk and DB.
//
// Covers:
//   - upload stores a file plus an ownership row and serves it to members only
//   - deleting a document removes its rows and files
//   - startup drops rows whose file/document is gone, recovers files still
//     referenced by a post, and moves unreferenced files to uploads/orphans/
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-uploads-'));
const dataDir = path.join(root, 'data');
const uploadsDir = path.join(dataDir, 'uploads');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_DATA_URL = 'data:image/png;base64,' + PNG_B64;
const PNG_BYTES = Buffer.from(PNG_B64, 'base64');

// Isolate from the developer's config/env and from inherited values.
const baseEnv = { ...process.env };
for (const key of ['NOUSCANVAS_CONFIG_FILE', 'NOUSCANVAS_DATA_DIR', 'NOUSCANVAS_EMAIL_VERIFICATION',
  'AI_API_KEY', 'AI_DISABLED', 'NOUSCANVAS_GUEST']) delete baseEnv[key];

let child = null;
let base = '';
let logs = '';
let cookie = '';

function startServer() {
  const port = 9500 + Math.floor(Math.random() * 300);
  base = 'http://127.0.0.1:' + port;
  logs = '';
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: {
      ...baseEnv,
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      NOUSCANVAS_CONFIG_FILE: path.join(root, 'missing.env'),
      NOUSCANVAS_EMAIL_VERIFICATION: '0',
      NOUSCANVAS_GUEST: '0',
      AI_DISABLED: '1',
      NODE_ENV: 'development'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => { logs += String(d); });
  child.stderr.on('data', (d) => { logs += String(d); });
}

async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) return;
    } catch {}
    await wait(100);
  }
  throw new Error('server not healthy:\n' + logs.slice(-800));
}

async function stopServer() {
  if (!child) return;
  try { child.kill('SIGTERM'); } catch {}
  await wait(350);
  child = null;
}

async function api(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + pathname, { ...options, headers });
  let body = null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) body = await res.json().catch(() => null);
  return { status: res.status, body };
}

let ok = false;
const out = {};
try {
  startServer();
  await waitHealth();

  // 1. Register (verification off) and upload an image to the starter document.
  const email = 'uploads-' + Date.now() + '@example.com';
  const reg = await fetch(base + '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, username: 'uploads-' + Date.now(), password: 'password123', passwordConfirm: 'password123' })
  });
  const regBody = await reg.json();
  cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
  const docId = regBody.documents[0].id;

  const uploaded = await api('/api/documents/' + encodeURIComponent(docId) + '/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl: PNG_DATA_URL })
  });
  out.uploadStatus = uploaded.status;
  const fileId = uploaded.body && uploaded.body.id;
  out.uploadedId = fileId;
  out.fileWritten = !!fileId && fs.existsSync(path.join(uploadsDir, fileId));
  const served = await fetch(base + uploaded.body.url, { headers: { Cookie: cookie } });
  out.servedStatus = served.status;
  out.servedBytes = (await served.arrayBuffer()).byteLength;

  await stopServer();

  // 2. Build three reconciliation cases while the server is stopped:
  //    - a row whose file is gone
  //    - a file still referenced by a post (recovery from a missing row)
  //    - a file nobody references (goes to uploads/orphans/)
  const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));
  db.prepare("INSERT INTO uploads (id, document_id, user_id, created_at) VALUES (?, ?, NULL, ?)")
    .run('img_missing.png', docId, Date.now());
  const recoveredId = 'img_recovered.png';
  fs.writeFileSync(path.join(uploadsDir, recoveredId), PNG_BYTES);
  const row = db.prepare('SELECT content FROM documents WHERE id = ?').get(docId);
  const doc = JSON.parse(row.content);
  doc.nodes[doc.rootId].post = (doc.nodes[doc.rootId].post || '') + '\n![recovered](/uploads/' + recoveredId + ')';
  db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(JSON.stringify(doc), docId);
  db.close();
  const orphanId = 'img_orphan.png';
  fs.writeFileSync(path.join(uploadsDir, orphanId), PNG_BYTES);

  // 3. Restart: reconciliation recovers the referenced file, orphans the other
  //    and drops the dangling row.
  startServer();
  await waitHealth();

  out.orphanMoved = !fs.existsSync(path.join(uploadsDir, orphanId)) &&
    fs.existsSync(path.join(uploadsDir, 'orphans', orphanId));
  const recoveredFile = await fetch(base + '/uploads/' + recoveredId, { headers: { Cookie: cookie } });
  out.recoveredStatus = recoveredFile.status;
  out.recoveredBytes = (await recoveredFile.arrayBuffer()).byteLength;
  const stillThere = await fetch(base + '/uploads/' + fileId, { headers: { Cookie: cookie } });
  out.originalAfterRestart = stillThere.status;
  const missing = await api('/uploads/img_missing.png');
  out.missingStatus = missing.status;
  out.servedWasPng = out.servedStatus === 200 && out.servedBytes === PNG_BYTES.length;
  out.recoveredWasPng = out.recoveredStatus === 200 && out.recoveredBytes === PNG_BYTES.length;

  // 4. Deleting the document removes the original and the recovered file.
  const deleted = await api('/api/documents/' + encodeURIComponent(docId), { method: 'DELETE' });
  out.deleteStatus = deleted.status;
  out.originalRemoved = !fs.existsSync(path.join(uploadsDir, fileId));
  out.recoveredRemoved = !fs.existsSync(path.join(uploadsDir, recoveredId));
  out.orphanKept = fs.existsSync(path.join(uploadsDir, 'orphans', orphanId));

  await stopServer();

  // 5. The database must agree with the filesystem.
  const db2 = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'));
  out.docRowsLeft = db2.prepare('SELECT count(*) AS c FROM uploads WHERE document_id = ?').get(docId).c;
  out.missingRowLeft = !!db2.prepare('SELECT id FROM uploads WHERE id = ?').get('img_missing.png');
  out.orphanRowLeft = !!db2.prepare('SELECT id FROM uploads WHERE id = ?').get(orphanId);
  db2.close();

  ok = out.uploadStatus === 200 && out.fileWritten && out.servedWasPng &&
    out.orphanMoved && out.recoveredWasPng && out.originalAfterRestart === 200 &&
    out.missingStatus === 404 && out.deleteStatus === 200 &&
    out.originalRemoved && out.recoveredRemoved && out.orphanKept &&
    out.docRowsLeft === 0 && !out.missingRowLeft && !out.orphanRowLeft;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  console.error('server logs:', logs.slice(-1200));
} finally {
  await stopServer();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
