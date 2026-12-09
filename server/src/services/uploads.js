// Image upload storage.
//
// Uploads are accepted as data URLs, so the declared MIME type is attacker
// controlled: verify the bytes really are the image they claim to be. SVG is
// text and cannot be sniffed, so it gets a conservative shape check plus a
// sandboxed CSP when it is served back.
import fs from 'node:fs';
import path from 'node:path';
import { uploadsDir } from '../config.js';
import { db } from '../db.js';
import { logError, logWarn } from '../lib/logger.js';

const ORPHAN_DIR = path.join(uploadsDir, 'orphans');

/** Map upload id -> owning document id for files still referenced by a post. */
function referencedUploadOwners() {
  const owners = new Map();
  const re = /\/uploads\/([A-Za-z0-9._-]+)/g;
  for (const row of db.prepare('SELECT id, content FROM documents').all()) {
    const text = String(row.content || '');
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text))) {
      if (!owners.has(match[1])) owners.set(match[1], row.id);
    }
  }
  return owners;
}

/**
 * Startup reconciliation between the `uploads` table and the files on disk.
 *
 * - A row without its file (or whose document is gone) is dropped.
 * - A file without a row is recovered when a document still references
 *   `/uploads/<id>`; otherwise it is moved to `uploads/orphans/` so it is kept
 *   for manual inspection instead of guessing an owner.
 */
export function reconcileUploads() {
  const files = new Set(
    fs.readdirSync(uploadsDir, { withFileTypes: true })
      .filter((ent) => ent.isFile())
      .map((ent) => ent.name)
  );
  const docIds = new Set(db.prepare('SELECT id FROM documents').all().map((row) => row.id));
  const rows = db.prepare('SELECT id, document_id FROM uploads').all();
  let removedRows = 0, recovered = 0, orphaned = 0;
  const known = new Set();

  for (const row of rows) {
    const missingFile = !files.has(row.id);
    const missingDoc = !docIds.has(row.document_id);
    if (!missingFile && !missingDoc) { known.add(row.id); continue; }
    db.prepare('DELETE FROM uploads WHERE id = ?').run(row.id);
    removedRows++;
    logWarn('[uploads] dropped row ' + row.id + ' (' + (missingFile ? 'file missing' : 'document missing') + ')');
  }

  const unknown = [...files].filter((name) => !known.has(name));
  if (!unknown.length) return { removedRows, recovered, orphaned };

  const owners = referencedUploadOwners();
  let orphanReady = false;
  for (const name of unknown) {
    const docId = owners.get(name);
    if (docId) {
      db.prepare("INSERT OR IGNORE INTO uploads (id, document_id, user_id, created_at) VALUES (?, ?, NULL, ?)")
        .run(name, docId, Date.now());
      recovered++;
      logWarn('[uploads] recovered ' + name + ' for document ' + docId);
      continue;
    }
    if (!orphanReady) {
      fs.mkdirSync(ORPHAN_DIR, { recursive: true });
      orphanReady = true;
    }
    try {
      fs.renameSync(path.join(uploadsDir, name), path.join(ORPHAN_DIR, name));
      orphaned++;
      logWarn('[uploads] moved unreferenced file to orphans/: ' + name);
    } catch (e) {
      logError(e);
    }
  }
  return { removedRows, recovered, orphaned };
}

/** Identify a raster image by its magic bytes ('' when unrecognised). */
export function sniffRasterImage(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

/** Conservative SVG check: no script, no foreignObject, no event handlers. */
export function looksLikeSafeSvg(text) {
  const s = String(text || '');
  if (!/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(s)) return false;
  if (/<script[\s>]/i.test(s)) return false;
  if (/<foreignObject[\s>]/i.test(s)) return false;
  if (/\son[a-z]+\s*=/i.test(s)) return false;
  if (/(?:xlink:)?href\s*=\s*["']\s*(?:javascript|data):/i.test(s)) return false;
  if (/<!ENTITY|<!DOCTYPE/i.test(s)) return false;
  return true;
}

/** Validate and write a data-URL image; returns `{ url, id }` or an error. */
export function storeUpload(docId, userId, body) {
  const m = /^data:(image\/(png|jpeg|jpg|gif|webp|svg\+xml));base64,(.+)$/.exec(String((body && body.dataUrl) || ''));
  if (!m) return { error: 'invalid image dataUrl', status: 400 };
  const subtype = m[2];
  const ext = subtype === 'jpeg' ? 'jpg' : (subtype === 'svg+xml' ? 'svg' : subtype);
  let buf;
  try { buf = Buffer.from(m[3], 'base64'); } catch { return { error: 'bad base64', status: 400 }; }
  if (buf.length > 10 * 1024 * 1024) return { error: 'image too large (max 10MB)', status: 413 };
  if (ext === 'svg') {
    if (!looksLikeSafeSvg(buf.toString('utf8'))) {
      return { error: 'unsupported or unsafe SVG', status: 400 };
    }
  } else if (sniffRasterImage(buf) !== ext) {
    return { error: 'file content does not match the declared image type', status: 400 };
  }
  const id = 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + ext;
  const target = path.join(uploadsDir, id);
  fs.writeFileSync(target, buf);
  try {
    db.prepare('INSERT INTO uploads (id, document_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(id, docId, userId, Date.now());
  } catch (e) {
    // Never leave a file behind when its ownership row cannot be written.
    try { fs.unlinkSync(target); } catch {}
    throw e;
  }
  return { url: '/uploads/' + id, id };
}

/** Response for the per-document upload endpoint. */
export function uploadResponse(reply, docId, user, body) {
  const r = storeUpload(docId, user.id, body);
  if (r.error) return reply.code(r.status).send({ error: r.error });
  return { url: r.url, id: r.id };
}
