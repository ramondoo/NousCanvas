// Smoke: the probe split. Liveness never touches a dependency, readiness does,
// and readiness recovers on the next call because failures are not cached.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 9055 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-health-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: { ...process.env, PORT: String(port), NOUSCANVAS_DATA_DIR: dataDir, AI_DISABLED: '1', NODE_ENV: 'development' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(p) {
  const r = await fetch(base + p);
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, cacheControl: r.headers.get('cache-control') };
}

async function up() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}

let ok = false, out = {};
try {
  await up();
  const health = await get('/api/health');
  const caps = await get('/api/capabilities');
  const ready = await get('/api/ready');

  // Readiness must fail while liveness keeps answering, so a storage problem
  // drains traffic instead of restarting a process that is perfectly alive.
  fs.chmodSync(dataDir, 0o555);
  const degraded = await get('/api/ready');
  const healthWhileDegraded = await get('/api/health');
  fs.chmodSync(dataDir, 0o755);
  const recovered = await get('/api/ready');

  const capsText = JSON.stringify(caps.body);
  const checks = (r) => (r.body && r.body.checks) || {};
  const allOk = (r) => r.status === 200 && !!r.body && r.body.ok === true &&
    Object.values(checks(r)).every((v) => v === 'ok');
  out = {
    healthStatus: health.status,
    healthBodyOnlyOk: JSON.stringify(health.body) === JSON.stringify({ ok: true }),
    healthNoStore: health.cacheControl === 'no-store',
    capsStatus: caps.status,
    capsFields: ['emailVerification', 'guest', 'guestTtlHours', 'unverifiedTtlHours', 'oauthProviders']
      .every((k) => Object.hasOwn(caps.body || {}, k)),
    capsNoSecrets: !/secret|password|token|client_id/i.test(capsText),
    readyStatus: ready.status,
    readyAllOk: allOk(ready),
    readyChecks: Object.keys(checks(ready)).sort().join(','),
    degradedStatus: degraded.status,
    degradedStorage: checks(degraded).storage,
    degradedStillAlive: healthWhileDegraded.status === 200 && healthWhileDegraded.body.ok === true,
    recoveredStatus: recovered.status,
    recoveredAllOk: allOk(recovered)
  };
  ok = out.healthStatus === 200 && out.healthBodyOnlyOk && out.healthNoStore &&
    out.capsStatus === 200 && out.capsFields && out.capsNoSecrets &&
    out.readyStatus === 200 && out.readyAllOk && out.readyChecks === 'database,disk,storage,web' &&
    out.degradedStatus === 503 && out.degradedStorage === 'storage_readonly' &&
    out.degradedStillAlive && out.recoveredStatus === 200 && out.recoveredAllOk;
  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    if (logs) console.error(logs.slice(-1500));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error(logs.slice(-1500));
} finally {
  try { fs.chmodSync(dataDir, 0o755); } catch {}
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
