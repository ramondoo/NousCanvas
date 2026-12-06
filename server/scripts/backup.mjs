#!/usr/bin/env node
// P0 backup: consistent SQLite snapshot + uploads + manifest/checksums + retention.
// Usage:
//   npm run backup
//   node scripts/backup.mjs --out /path/to/backup --keep 24
//   NOUSCANVAS_DATA_DIR=/path/to/data npm run backup
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
function fail(msg) { console.error('backup failed: ' + msg); process.exit(1); }
function stamp() {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
function sqlQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }
function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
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
function fileMeta(root, rel) {
  const full = path.join(root, ...rel.split('/'));
  const st = fs.statSync(full);
  return { path: rel, bytes: st.size, sha256: sha256File(full) };
}

const DB_FILE = 'nouscanvas.db';
const LEGACY_DB_FILE = 'mymind.db';
const envDataDir = process.env.NOUSCANVAS_DATA_DIR || process.env.MYMIND_DATA_DIR;
const dataDir = path.resolve(option('data-dir') || envDataDir || path.join(serverDir, 'data'));
const backupsRoot = path.resolve(option('backups-dir') || path.join(serverDir, 'backups'));
const keep = option('keep') == null ? 24 : Number(option('keep'));
if (!Number.isFinite(keep) || keep < 0 || Math.floor(keep) !== keep) fail('--keep must be an integer >= 0');
// The database file was renamed with the rebrand; accept the legacy name too so
// a backup still works before the server has migrated it.
function pickDbPath(dir) {
  const next = path.join(dir, DB_FILE);
  if (fs.existsSync(next)) return next;
  const legacy = path.join(dir, LEGACY_DB_FILE);
  if (fs.existsSync(legacy)) return legacy;
  return next;
}
const dbPath = pickDbPath(dataDir);
const uploadsDir = path.join(dataDir, 'uploads');
if (!fs.existsSync(dbPath)) fail('database not found: ' + dbPath);

fs.mkdirSync(backupsRoot, { recursive: true });
let outDir = option('out') ? path.resolve(option('out')) : path.join(backupsRoot, 'nouscanvas-' + stamp());
if (fs.existsSync(outDir)) {
  if (option('out')) {
    if (fs.readdirSync(outDir).length > 0) fail('--out directory is not empty: ' + outDir);
  } else {
    let n = 2;
    while (fs.existsSync(outDir + '-' + n)) n++;
    outDir = outDir + '-' + n;
  }
}
fs.mkdirSync(outDir, { recursive: true });
const outDb = path.join(outDir, DB_FILE);

let db = null;
try {
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout=5000');
  let vacuumed = false, lastErr = null;
  for (let attempt = 0; attempt < 3 && !vacuumed; attempt++) {
    try {
      try { fs.rmSync(outDb, { force: true }); } catch {}
      db.exec('VACUUM INTO ' + sqlQuote(outDb));
      vacuumed = true;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (!vacuumed) throw lastErr || new Error('VACUUM INTO failed');
} finally {
  if (db) { try { db.close(); } catch {} }
}

const verifyDb = new DatabaseSync(outDb, { readOnly: true });
let integrity = 'unknown';
try {
  const row = verifyDb.prepare('PRAGMA integrity_check').get();
  integrity = row ? (row.integrity_check || Object.values(row)[0]) : 'unknown';
  if (integrity !== 'ok') throw new Error('integrity_check = ' + integrity);
} finally {
  verifyDb.close();
}

let dbAudit = { documents: 0, versions: 0, contentNodes: 0, revision: 0, updatedAt: 0 };
const auditDb = new DatabaseSync(outDb, { readOnly: true });
try {
  const tables = new Set(auditDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  dbAudit.documents = tables.has('documents') ? auditDb.prepare('SELECT count(*) AS c FROM documents').get().c : 0;
  dbAudit.versions = tables.has('versions') ? auditDb.prepare('SELECT count(*) AS c FROM versions').get().c : 0;
  if (tables.has('documents')) {
    // Audit the same document the restore drill smoke-tests: the legacy `shared`
    // document when it exists, otherwise the most recently updated one. New
    // installs create per-user starter documents, so `shared` may not exist.
    const row = auditDb.prepare(
      "SELECT content, revision, updated_at FROM documents ORDER BY CASE WHEN id = 'shared' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1"
    ).get();
    if (row) {
      dbAudit.revision = row.revision || 0;
      dbAudit.updatedAt = row.updated_at || 0;
      try {
        const doc = JSON.parse(row.content);
        dbAudit.contentNodes = doc && doc.nodes ? Object.keys(doc.nodes).length : 0;
      } catch {}
    }
  }
} finally {
  auditDb.close();
}

const uploadsOut = path.join(outDir, 'uploads');
if (fs.existsSync(uploadsDir)) fs.cpSync(uploadsDir, uploadsOut, { recursive: true });
const uploads = listFiles(uploadsOut, '', []).map((rel) => fileMeta(uploadsOut, rel));
const uploadsBytes = uploads.reduce((sum, f) => sum + f.bytes, 0);
const dbStat = fs.statSync(outDb);
const manifest = {
  format: 'nouscanvas-backup',
  version: 1,
  createdAt: new Date().toISOString(),
  createdAtMs: Date.now(),
  db: { file: DB_FILE, bytes: dbStat.size, sha256: sha256File(outDb), integrity, ...dbAudit },
  uploads: { dir: 'uploads', count: uploads.length, bytes: uploadsBytes, files: uploads }
};
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

function prune() {
  if (!(keep > 0)) return [];
  const dirs = fs.readdirSync(backupsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && (e.name.startsWith('nouscanvas-') || e.name.startsWith('mymind-')))
    .map((e) => {
      const full = path.join(backupsRoot, e.name);
      return { full, name: e.name, mtime: fs.statSync(full).mtimeMs, hasManifest: fs.existsSync(path.join(full, 'manifest.json')) };
    })
    .filter((e) => e.hasManifest)
    .sort((a, b) => b.mtime - a.mtime);
  const removed = [];
  for (const d of dirs.slice(keep)) {
    if (path.resolve(d.full) === path.resolve(outDir)) continue;
    fs.rmSync(d.full, { recursive: true, force: true });
    removed.push(d.name);
  }
  return removed;
}
const pruned = prune();
console.log(JSON.stringify({
  ok: true,
  backupDir: outDir,
  dbBytes: dbStat.size,
  dbSha256: manifest.db.sha256,
  integrity,
  documents: manifest.db.documents,
  versions: manifest.db.versions,
  contentNodes: manifest.db.contentNodes,
  uploads: manifest.uploads.count,
  uploadsBytes,
  pruned
}));

