#!/usr/bin/env node
// P0 restore drill: verify a backup, restore into an isolated dir, start a
// temporary server, and smoke-test document / versions / uploads.
// Usage:
//   npm run restore:drill -- /path/to/backup
//   node scripts/restore-drill.mjs /path/to/backup --cleanup
//   node scripts/restore-drill.mjs /path/to/backup --target /path/to/data --force --no-start
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

function option(name) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--' + name) return args[i + 1];
    if (a.startsWith('--' + name + '=')) return a.slice(name.length + 3);
  }
  return null;
}
function flag(name) { return args.includes('--' + name); }
function fail(msg) { console.error('restore drill failed: ' + msg); process.exit(1); }
function usage() {
  console.error('Usage: node scripts/restore-drill.mjs <backupDir> [--target dir] [--force] [--port n] [--no-start] [--cleanup]');
  process.exit(2);
}
function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function integrity(p) {
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    const v = row ? (row.integrity_check || Object.values(row)[0]) : 'unknown';
    if (v !== 'ok') throw new Error('integrity_check = ' + v);
    return v;
  } finally { db.close(); }
}
function counts(p) {
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    const documents = tables.has('documents') ? db.prepare('SELECT count(*) AS c FROM documents').get().c : 0;
    const versions = tables.has('versions') ? db.prepare('SELECT count(*) AS c FROM versions').get().c : 0;
    let nodes = 0;
    if (tables.has('documents')) {
      // Mirror backup.mjs and the smoke test below: prefer the legacy `shared`
      // document, otherwise audit the most recently updated one.
      const row = db.prepare(
        "SELECT content FROM documents ORDER BY CASE WHEN id = 'shared' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1"
      ).get();
      try { nodes = row && row.content ? Object.keys(JSON.parse(row.content).nodes || {}).length : 0; } catch {}
    }
    return { documents, versions, nodes };
  } finally { db.close(); }
}
function listFiles(root, base, out) {
  if (!fs.existsSync(root)) return out;
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, ent.name);
    const rel = base ? path.posix.join(base, ent.name) : ent.name;
    if (ent.isDirectory()) listFiles(full, rel, out);
    else if (ent.isFile()) out.push(rel);
  }
  return out;
}
function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const backupArg = args.find((a) => !a.startsWith('--') && a !== option('target') && a !== option('port'));
if (!backupArg) usage();
const backupDir = path.resolve(backupArg);
const manifestPath = path.join(backupDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) fail('manifest.json not found in ' + backupDir);
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
// Accept both manifest formats: backups taken before the rebrand carry
// 'mymind-backup' and a mymind.db file name.
if (manifest.format !== 'nouscanvas-backup' && manifest.format !== 'mymind-backup') fail('unsupported manifest format');
const dbName = (manifest.db && manifest.db.file) || 'nouscanvas.db';
const sourceDb = path.resolve(backupDir, dbName);
if (!sourceDb.startsWith(backupDir + path.sep)) fail('invalid db path in manifest');
if (!fs.existsSync(sourceDb)) fail('backup db missing: ' + sourceDb);
if (manifest.db && manifest.db.sha256 && sha256File(sourceDb) !== manifest.db.sha256) fail('backup db sha256 mismatch');
if (manifest.db && Number.isFinite(manifest.db.bytes) && fs.statSync(sourceDb).size !== manifest.db.bytes) fail('backup db size mismatch');
const sourceIntegrity = integrity(sourceDb);
const sourceCounts = counts(sourceDb);

const uploadDirName = (manifest.uploads && manifest.uploads.dir) || 'uploads';
const sourceUploads = path.resolve(backupDir, uploadDirName);
let uploadFiles = (manifest.uploads && Array.isArray(manifest.uploads.files)) ? manifest.uploads.files : [];
for (const f of uploadFiles) {
  const full = path.resolve(backupDir, uploadDirName, ...f.path.split('/'));
  if (!full.startsWith(path.resolve(backupDir, uploadDirName) + path.sep)) fail('invalid upload path: ' + f.path);
  if (!fs.existsSync(full)) fail('backup upload missing: ' + f.path);
  if (sha256File(full) !== f.sha256) fail('upload sha256 mismatch: ' + f.path);
}

const explicitTarget = option('target');
const force = flag('force');
const cleanup = flag('cleanup');
const noStart = flag('no-start');
const liveDataDir = path.resolve(process.env.NOUSCANVAS_DATA_DIR || process.env.MYMIND_DATA_DIR || path.join(serverDir, 'data'));
let target, temporary = false;
if (explicitTarget) {
  target = path.resolve(explicitTarget);
  if (target === liveDataDir) console.error('WARN: target is the live data dir; stop the live server before restoring.');
  const oldDbs = [path.join(target, 'nouscanvas.db'), path.join(target, 'mymind.db')];
  const oldUploads = path.join(target, 'uploads');
  const occupied = oldDbs.some((p) => fs.existsSync(p)) || fs.existsSync(oldUploads);
  if (occupied && !force) fail('target already has nouscanvas.db/uploads; pass --force only after stopping the live server');
  if (occupied) {
    for (const base of oldDbs) {
      for (const f of [base, base + '-wal', base + '-shm', base + '-journal']) { try { fs.rmSync(f, { force: true }); } catch {} }
    }
    try { fs.rmSync(oldUploads, { recursive: true, force: true }); } catch {}
  }
  fs.mkdirSync(target, { recursive: true });
} else {
  target = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-restore-'));
  temporary = true;
}
const targetDb = path.join(target, 'nouscanvas.db');
const targetUploads = path.join(target, 'uploads');
const started = Date.now();
fs.copyFileSync(sourceDb, targetDb);
if (fs.existsSync(sourceUploads)) fs.cpSync(sourceUploads, targetUploads, { recursive: true });
const restoredSha = sha256File(targetDb);
if (manifest.db && manifest.db.sha256 && restoredSha !== manifest.db.sha256) fail('restored db sha256 mismatch');
const restoredIntegrity = integrity(targetDb);
const restoredCounts = counts(targetDb);
if (manifest.db) {
  if (Number.isFinite(manifest.db.documents) && restoredCounts.documents !== manifest.db.documents) fail('documents count mismatch');
  if (Number.isFinite(manifest.db.versions) && restoredCounts.versions !== manifest.db.versions) fail('versions count mismatch');
  if (Number.isFinite(manifest.db.contentNodes) && restoredCounts.nodes !== manifest.db.contentNodes) fail('content node count mismatch');
}
const restoredUploads = listFiles(targetUploads, '', []);
if (manifest.uploads && Number.isFinite(manifest.uploads.count) && restoredUploads.length !== manifest.uploads.count) fail('uploads count mismatch');

// For an isolated drill, create a temporary read-only account in the restored
// copy after the server has migrated the schema, so authenticated APIs can be
// smoke-tested. (Old pre-P4 backups do not have users until the new server starts.)
let drillCookie = '';
let drillDocId = '';

const port = Number(option('port')) || await getFreePort();
let child = null, logs = '', result = null, failure = null;
try {
  let api = null;
  if (!noStart) {
    const base = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: serverDir,
      env: { ...process.env, PORT: String(port), NOUSCANVAS_DATA_DIR: target, AI_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', (d) => { logs += String(d); });
    child.stderr.on('data', (d) => { logs += String(d); });
    let exited = false;
    child.on('exit', () => { exited = true; });
    let healthy = false;
    for (let i = 0; i < 100; i++) {
      if (exited) break;
      try { const r = await fetch(base + '/api/health'); if (r.ok) { healthy = true; break; } } catch {}
      await wait(100);
    }
    if (!healthy) throw new Error('temporary server did not become healthy');
    if (temporary) {
      const db = new DatabaseSync(targetDb);
      try {
        const doc = db.prepare("SELECT id FROM documents ORDER BY CASE WHEN id = 'shared' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1").get();
        if (doc) {
          const now = Date.now();
          const uid = 'u_restore_' + crypto.randomBytes(6).toString('hex');
          const token = crypto.randomBytes(24).toString('hex');
          const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
          db.prepare('INSERT INTO users (id, email, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(uid, uid + '@restore.local', uid, 'x', 'x', now);
          db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
            .run(doc.id, uid, 'editor', now);
          db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
            .run(tokenHash, uid, now + 3600000, now);
          drillCookie = 'nouscanvas_session=' + token;
          drillDocId = doc.id;
        }
      } finally { db.close(); }
    }

    const page = await fetch(base + '/');
    if (!page.ok) throw new Error('page http ' + page.status);
    const apiHeaders = drillCookie ? { Cookie: drillCookie } : {};
    let docRes = null, doc = null, versionsRes = null, versionsJson = null;
    if (drillDocId) {
      docRes = await fetch(base + '/api/documents/' + encodeURIComponent(drillDocId) + '/content', { headers: apiHeaders });
      doc = docRes.ok ? await docRes.json() : null;
      versionsRes = await fetch(base + '/api/documents/' + encodeURIComponent(drillDocId) + '/versions', { headers: apiHeaders });
      versionsJson = versionsRes.ok ? await versionsRes.json() : null;
    }
    const apiNodes = doc && doc.content && doc.content.nodes ? Object.keys(doc.content.nodes).length : 0;
    const apiVersions = versionsJson && Array.isArray(versionsJson.versions) ? versionsJson.versions.length : -1;
    let uploadOk = 0, uploadChecked = 0;
    for (const f of uploadFiles.slice(0, 5)) {
      const name = path.posix.basename(f.path);
      const ur = await fetch(base + '/uploads/' + encodeURIComponent(name), { headers: apiHeaders });
      uploadChecked++;
      if (ur.ok) uploadOk++;
    }
    api = {
      pageOk: true,
      documents: restoredCounts.documents,
      docId: drillDocId || null,
      docOk: !!(docRes && docRes.ok),
      nodes: apiNodes,
      versions: apiVersions,
      uploadChecked,
      uploadOk
    };
    // A backup may legitimately hold no documents yet (fresh install, or a
    // pre-P4 backup): there is nothing to compare, so only the page and upload
    // checks apply. When documents do exist they must all be verified.
    const docChecksOk = restoredCounts.documents === 0 ||
      (!!drillDocId && !!(docRes && docRes.ok && versionsRes && versionsRes.ok) &&
        apiNodes === restoredCounts.nodes && apiVersions === restoredCounts.versions);
    const ok = docChecksOk && uploadOk === uploadChecked;
    if (!ok) throw new Error('API smoke mismatch');
  }
  result = {
    ok: true,
    mode: noStart ? 'verify-only' : 'drill',
    backupDir,
    target,
    temporaryTarget: temporary,
    port: noStart ? null : port,
    source: { integrity: sourceIntegrity, ...sourceCounts, uploads: uploadFiles.length },
    restored: { integrity: restoredIntegrity, ...restoredCounts, uploads: restoredUploads.length },
    api,
    elapsedMs: Date.now() - started
  };
} catch (e) {
  failure = e;
  result = {
    ok: false,
    backupDir,
    target,
    temporaryTarget: temporary,
    error: e && e.message ? e.message : String(e),
    logs: logs.slice(-2000),
    elapsedMs: Date.now() - started
  };
} finally {
  if (child) {
    try { child.kill('SIGTERM'); } catch {}
    await wait(250);
    try { child.kill('SIGKILL'); } catch {}
  }
  if (temporary && cleanup) {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
  }
}
if (failure) {
  console.error(JSON.stringify(result));
  process.exit(1);
}
console.log(JSON.stringify(result));

