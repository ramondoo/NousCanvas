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

/** Backfill `uploads` rows for files that predate the table. */
export function ensureLegacyUploadRows() {
  for (const ent of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const exists = db.prepare('SELECT id FROM uploads WHERE id = ?').get(ent.name);
    if (!exists) {
      db.prepare("INSERT OR IGNORE INTO uploads (id, document_id, user_id, created_at) VALUES (?, 'shared', NULL, ?)")
        .run(ent.name, Date.now());
    }
  }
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
  fs.writeFileSync(path.join(uploadsDir, id), buf);
  db.prepare('INSERT INTO uploads (id, document_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(id, docId, userId, Date.now());
  return { url: '/uploads/' + id, id };
}

/** Shared response for the per-document and legacy upload endpoints. */
export function uploadResponse(reply, docId, user, body) {
  const r = storeUpload(docId, user.id, body);
  if (r.error) return reply.code(r.status).send({ error: r.error });
  return { url: r.url, id: r.id };
}
