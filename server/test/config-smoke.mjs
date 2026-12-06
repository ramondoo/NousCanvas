// Smoke: configuration precedence. Environment variables beat the config file,
// the file beats code defaults, and only required values are fatal.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-config-'));
const envFile = path.join(root, 'custom.env');
fs.writeFileSync(envFile, 'NOUSCANVAS_EMAIL_VERIFICATION=1\nNOUSCANVAS_SMTP_PORT=2525\n');

// Start from a clean slate: inherited values would silently win over the file
// and make these cases meaningless.
const baseEnv = { ...process.env };
for (const key of ['NOUSCANVAS_CONFIG_FILE', 'MYMIND_CONFIG_FILE',
  'NOUSCANVAS_DATA_DIR', 'MYMIND_DATA_DIR',
  'NOUSCANVAS_EMAIL_VERIFICATION', 'MYMIND_EMAIL_VERIFICATION',
  'NOUSCANVAS_SMTP_HOST', 'MYMIND_SMTP_HOST',
  'NOUSCANVAS_SMTP_PORT', 'MYMIND_SMTP_PORT',
  'NOUSCANVAS_SMTP_USER', 'MYMIND_SMTP_USER',
  'NOUSCANVAS_SMTP_FROM', 'MYMIND_SMTP_FROM',
  'NOUSCANVAS_PUBLIC_URL', 'MYMIND_PUBLIC_URL',
  'NOUSCANVAS_ALLOWED_HOSTS', 'MYMIND_ALLOWED_HOSTS',
  'AI_DISABLED', 'NOUSCANVAS_AI_DISABLED', 'MYMIND_AI_DISABLED', 'AI_API_KEY']) {
  delete baseEnv[key];
}

function launch(env, tag) {
  const port = 9200 + Math.floor(Math.random() * 80);
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: {
      ...baseEnv,
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      NODE_ENV: 'development',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const state = { logs: '', exited: false, code: null };
  child.stdout.on('data', (d) => { state.logs += String(d); });
  child.stderr.on('data', (d) => { state.logs += String(d); });
  child.on('exit', (code) => { state.exited = true; state.code = code; });
  return { child, base: 'http://127.0.0.1:' + port, state, tag };
}

async function health(handle) {
  for (let i = 0; i < 80; i++) {
    if (handle.state.exited) throw new Error(handle.tag + ': exited early: ' + handle.state.logs.slice(-500));
    try {
      const r = await fetch(handle.base + '/api/health');
      if (r.ok) return r.json();
    } catch {}
    await wait(100);
  }
  throw new Error(handle.tag + ': server not healthy');
}

async function stop(handle) {
  try { handle.child.kill('SIGTERM'); } catch {}
  await wait(200);
}

async function expectExit(handle) {
  for (let i = 0; i < 80 && !handle.state.exited; i++) await wait(100);
  return { exited: handle.state.exited, code: handle.state.code, logs: handle.state.logs };
}

let ok = false;
let out = {};
try {
  // 1. Environment absent -> the config file is used.
  const fromFile = launch({ NOUSCANVAS_CONFIG_FILE: envFile, AI_DISABLED: '1' }, 'file');
  const h1 = await health(fromFile);
  await stop(fromFile);

  // 2. Environment present -> it wins over the same file.
  const fromEnv = launch({ NOUSCANVAS_CONFIG_FILE: envFile, AI_DISABLED: '1', NOUSCANVAS_EMAIL_VERIFICATION: '0' }, 'env');
  const h2 = await health(fromEnv);
  await stop(fromEnv);

  // 3. No file, required value missing -> exit 1 with an actionable message.
  const missing = launch({ NOUSCANVAS_CONFIG_FILE: path.join(root, 'nope.env'), AI_DISABLED: '' }, 'missing');
  const r3 = await expectExit(missing);

  // 4. No file, only optional values -> code defaults, healthy startup.
  const noFile = launch({ NOUSCANVAS_CONFIG_FILE: path.join(root, 'nope.env'), AI_DISABLED: '1' }, 'no-file');
  const h4 = await health(noFile);
  await stop(noFile);

  // 5. A config file that exists but cannot be read must fail loudly.
  const broken = launch({ NOUSCANVAS_CONFIG_FILE: root, AI_DISABLED: '1' }, 'broken');
  const r5 = await expectExit(broken);

  out = {
    fileUsed: h1.emailVerification === true,
    envWins: h2.emailVerification === false,
    missingRequiredExit: r3.code,
    missingRequiredMentions: /AI_API_KEY is required/.test(r3.logs),
    defaultsOk: h4.emailVerification === false,
    brokenFileExit: r5.code,
    brokenFileMentions: /cannot load config file/.test(r5.logs)
  };
  ok = out.fileUsed && out.envWins && out.missingRequiredExit === 1 && out.missingRequiredMentions &&
    out.defaultsOk && out.brokenFileExit === 1 && out.brokenFileMentions;
  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    console.error('missing logs:', r3.logs.slice(-800));
    console.error('broken logs:', r5.logs.slice(-800));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
