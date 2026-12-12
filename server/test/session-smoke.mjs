// Smoke: cookie sessions. Covers the cookie attributes, the per-account session
// cap (oldest sessions are dropped), and the periodic sweep of expired rows.
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 9060 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-session-'));
const base = 'http://127.0.0.1:' + port;
const GUEST_TTL_HOURS = 0.001; // 3.6s
const MAX_SESSIONS = 3;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '',
    // Ignore the developer's config/env so the cookie attributes below do not
    // depend on the machine (e.g. a NOUSCANVAS_COOKIE_SECURE=1 deployment file).
    NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-smoke-no-config.env'),
    NOUSCANVAS_GUEST_TTL_HOURS: String(GUEST_TTL_HOURS),
    NOUSCANVAS_GUEST_SWEEP_MS: '200',
    NOUSCANVAS_MAX_SESSIONS_PER_USER: String(MAX_SESSIONS),
    AI_DISABLED: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}

/** Raw cookie pair (`name=value`) from a response, or '' when absent. */
function cookieOf(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

async function postJson(p, body) {
  return fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function statusWith(cookie, p) {
  const r = await fetch(base + p, { headers: cookie ? { Cookie: cookie } : {} });
  return r.status;
}

/** DB reads are safe while the server is writing: SQLite allows concurrent readers. */
function readDb(fn) {
  const db = new DatabaseSync(path.join(dataDir, 'nouscanvas.db'), { readOnly: true });
  try { return fn(db); } finally { try { db.close(); } catch {} }
}

let ok = false, out = {};
try {
  await up();
  const tag = Date.now();
  const email = 'sess-' + tag + '@example.com';
  const account = { email, username: 'sess' + tag, password: 'password123', passwordConfirm: 'password123' };

  // 1. Account cookie: 30 days, HttpOnly, SameSite=Lax, no Secure in development.
  const reg = await postJson('/api/auth/register', account);
  const regCookie = cookieOf(reg);
  const regRaw = (reg.headers.get('set-cookie') || '').toLowerCase();
  const userId = (await reg.json()).user.id;

  // 2. Sandbox cookie: the Max-Age must match the sandbox TTL, not the 30-day default.
  const guest = await postJson('/api/guest/session', {});
  const guestCookie = cookieOf(guest);
  const guestRaw = (guest.headers.get('set-cookie') || '').toLowerCase();
  const guestMaxAge = Number((/max-age=(\d+)/.exec(guestRaw) || [])[1]);
  const guestUserId = (await guest.json()).user.id;

  // 3. Per-account cap: sign in a few more times, the oldest cookies must stop working.
  const cookies = [regCookie];
  for (let i = 0; i < MAX_SESSIONS + 1; i++) {
    await wait(5); // distinct created_at values keep the eviction order meaningful
    const r = await postJson('/api/auth/login', { email, password: account.password });
    cookies.push(cookieOf(r));
  }
  const statuses = [];
  for (const c of cookies) statuses.push(await statusWith(c, '/api/auth/me'));

  const dbSessions = readDb((db) => ({
    rows: db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(userId).n,
    hasIndex: db.prepare("SELECT name FROM pragma_index_list('sessions')").all()
      .some((row) => row.name === 'idx_sessions_expires')
  }));

  // 4. Expired rows are removed by the sweep, without anyone presenting the token:
  // wait past the sandbox TTL, then watch the row disappear from the database.
  await wait(4500);
  const deadline = Date.now() + 15000;
  let guestRows = -1;
  while (Date.now() < deadline) {
    try {
      guestRows = readDb((db) => db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?')
        .get(guestUserId).n);
    } catch { guestRows = -1; }
    if (guestRows === 0) break;
    await wait(200);
  }
  const expiredRows = readDb((db) => db.prepare('SELECT count(*) AS n FROM sessions WHERE expires_at <= ?')
    .get(Date.now()).n);
  const guestAfter = await statusWith(guestCookie, '/api/auth/me');

  out = {
    regCookie: !!regCookie,
    maxAge30d: /max-age=2592000/.test(regRaw),
    httpOnly: /httponly/.test(regRaw),
    sameSiteLax: /samesite=lax/.test(regRaw),
    pathRoot: /path=\//.test(regRaw),
    noSecureInDev: !/secure/.test(regRaw),
    guestCookie: !!guestCookie,
    guestMaxAge,
    guestMaxAgeMatchesTtl: guestMaxAge === Math.round(GUEST_TTL_HOURS * 3600),
    meStatuses: statuses.join(','),
    dbSessionRows: dbSessions.rows,
    expiresIndex: dbSessions.hasIndex,
    guestSessionRows: guestRows,
    expiredRows,
    guestExpired: guestAfter === 401
  };
  const expected = ['401', '401', '200', '200', '200'].join(',');
  ok = out.regCookie && out.maxAge30d && out.httpOnly && out.sameSiteLax && out.pathRoot &&
    out.noSecureInDev && out.guestCookie && out.guestMaxAgeMatchesTtl &&
    out.meStatuses === expected && out.dbSessionRows === MAX_SESSIONS &&
    out.expiresIndex && out.guestSessionRows === 0 && out.expiredRows === 0 && out.guestExpired;
  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    if (logs) console.error(logs.slice(-1500));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error(logs.slice(-1500));
} finally {
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
