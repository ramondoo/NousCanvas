// Smoke: email verification is off by default (no SMTP, no confirmation step).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const port = 9011 + Math.floor(Math.random() * 30);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-emailoff-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  // Empty value = the documented default (verification off).
  env: { ...process.env, PORT: String(port), NOUSCANVAS_DATA_DIR: dataDir, AI_DISABLED: '1', NOUSCANVAS_EMAIL_VERIFICATION: '', NODE_ENV: 'development' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Wait until the server answers on liveness, then read its public switches.
async function capabilities() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (!r.ok) continue;
      const caps = await fetch(base + '/api/capabilities');
      return await caps.json();
    } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}
let cookie = '';
async function req(p, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (cookie) headers.Cookie = cookie;
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + p, Object.assign({}, opts, { headers }));
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, setCookie: set };
}

let ok = false, out = {};
try {
  const h = await capabilities();
  const tag = Date.now();
  const u = { email: 'off-' + tag + '@example.com', username: 'off-' + tag, password: 'password123' };
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: u.email, username: u.username, password: u.password, passwordConfirm: u.password })
  });
  const me = await req('/api/auth/me');
  const duplicate = await req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: u.email, username: u.username, password: u.password, passwordConfirm: u.password })
  });
  const resend = await req('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: u.email }) });
  const badPassword = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: u.email, password: 'wrongpass1' }) });
  const logout = await req('/api/auth/logout', { method: 'POST' });
  const meAfterLogout = await req('/api/auth/me');
  const login = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: u.email, password: u.password }) });
  out = {
    healthOff: h.emailVerification === false,
    registerStatus: reg.status,
    verificationRequired: !!(reg.body && reg.body.verification_required),
    registerCookie: !!reg.setCookie,
    registerUser: !!(reg.body && reg.body.user && reg.body.user.email === u.email),
    registerDocs: reg.body && reg.body.documents ? reg.body.documents.length : -1,
    meStatus: me.status,
    meUser: !!(me.body && me.body.user && me.body.user.email === u.email),
    duplicateStatus: duplicate.status,
    resendStatus: resend.status,
    resendDisabled: !!(resend.body && /disabled/.test(String(resend.body.message || ''))),
    resendNoDevUrl: !(resend.body && resend.body.devVerificationUrl),
    badPasswordStatus: badPassword.status,
    logoutStatus: logout.status,
    meAfterLogoutStatus: meAfterLogout.status,
    loginStatus: login.status,
    loginDocs: login.body && login.body.documents ? login.body.documents.length : -1,
    outboxCreated: fs.existsSync(path.join(dataDir, 'outbox'))
  };
  ok = out.healthOff && out.registerStatus === 200 && !out.verificationRequired && out.registerCookie &&
    out.registerUser && out.registerDocs === 1 && out.meStatus === 200 && out.meUser &&
    out.duplicateStatus === 409 && out.resendStatus === 200 && out.resendDisabled && out.resendNoDevUrl &&
    out.badPasswordStatus === 401 && out.logoutStatus === 200 && out.meAfterLogoutStatus === 401 &&
    out.loginStatus === 200 && out.loginDocs === 1 && !out.outboxCreated;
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
