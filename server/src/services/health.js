// Runtime probes.
//
// Liveness is IO-free: it only proves the process answers, so it can never turn a
// flaky dependency into a restart loop. Readiness performs real IO, so the write
// probe is cached — a Docker HEALTHCHECK every 30s would otherwise dirty the
// SQLite file thousands of times a day. Failures are never cached: recovery must
// show up in the very next probe.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, uploadsDir, webDir } from '../config.js';
import { db } from '../db.js';
import { logWarn } from '../lib/logger.js';

const WRITE_PROBE_MS = 5 * 60 * 1000;
const MIN_FREE_BYTES = 200 * 1024 * 1024;
let lastWrite = { at: 0, ok: true };

/** The process answered, so it is alive; liveness must never touch a dependency. */
export function liveness() {
  return { ok: true };
}

function checkDatabase() {
  // A constant SELECT never reads a data page, so it cannot see corruption;
  // read from a real table instead.
  db.prepare('SELECT count(*) AS n FROM documents').get();
  // SQLite only demands write access when a page actually changes (BEGIN
  // IMMEDIATE does NOT detect a read-only store), so write the header back.
  if (lastWrite.ok && Date.now() - lastWrite.at < WRITE_PROBE_MS) return;
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    db.exec('PRAGMA user_version = ' + version);
    lastWrite = { at: Date.now(), ok: true };
  } catch (e) {
    lastWrite = { at: Date.now(), ok: false };
    throw e;
  }
}

/**
 * Every dependency whose failure means the app cannot serve its core function.
 * Optional features (SMTP, the AI upstream) are deliberately absent: neither is
 * required to edit or save a document, and checking them would let a third party
 * take this service out of rotation.
 */
export function readiness() {
  const checks = {};
  const run = (name, code, fn) => {
    try {
      fn();
      checks[name] = 'ok';
    } catch (e) {
      // The body stays terse (this endpoint is unauthenticated); the detail goes
      // to the log.
      checks[name] = code;
      logWarn('[health] ' + name + ' check failed: ' + (e && e.message ? e.message : e));
    }
  };
  run('database', 'database_unavailable', checkDatabase);
  run('storage', 'storage_readonly', () => {
    fs.accessSync(dataDir, fs.constants.W_OK);
    fs.accessSync(uploadsDir, fs.constants.W_OK);
  });
  run('disk', 'disk_low', () => {
    const s = fs.statfsSync(dataDir);
    if (s.bavail * s.bsize < MIN_FREE_BYTES) throw new Error('low free space on ' + dataDir);
  });
  run('web', 'web_missing', () => fs.accessSync(path.join(webDir, 'editor.html'), fs.constants.R_OK));
  const ok = Object.values(checks).every((v) => v === 'ok');
  return { ok, checks };
}
