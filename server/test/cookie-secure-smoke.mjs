// Smoke: the Secure flag on session and OAuth state cookies.
//
// The flag follows NODE_ENV only: production always sets it (the site must be
// served over HTTPS, otherwise browsers drop the cookie and login fails), every
// other environment omits it so plain-HTTP local development works.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ports = 9300 + Math.floor(Math.random() * 50);
let nextPort = ports;
const children = [];
const dirs = [];

function startServer(label, extraEnv) {
  const port = nextPort++;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-cookie-'));
  dirs.push(dataDir);
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      AI_DISABLED: '1',
      NODE_ENV: 'development',
      // Deterministic: neither the ambient shell nor the repository's config/env
      // may decide what this test checks.
      NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-smoke-no-config.env'),
      NOUSCANVAS_PUBLIC_URL: '',
      NOUSCANVAS_BEHIND_PROXY: '',
      NOUSCANVAS_EMAIL_VERIFICATION: '',
      NOUSCANVAS_OAUTH_MOCK: '1'
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);
  let logs = '';
  child.stdout.on('data', (d) => { logs += String(d); });
  child.stderr.on('data', (d) => { logs += String(d); });
  return { label, base: 'http://127.0.0.1:' + port, logs: () => logs };
}

async function up(server) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(server.base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error(server.label + ' not healthy');
}

let seq = 0;
async function registerCookie(server, forwardedProto) {
  seq += 1;
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedProto) headers['X-Forwarded-Proto'] = forwardedProto;
  const r = await fetch(server.base + '/api/auth/register', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      email: 'cookie' + seq + '-' + Date.now() + '@example.com',
      username: 'cookie' + seq,
      password: 'password123',
      passwordConfirm: 'password123'
    })
  });
  if (r.status !== 200) throw new Error(server.label + ' register failed ' + r.status + ' ' + (await r.text()));
  return (r.headers.get('set-cookie') || '').toLowerCase();
}

async function oauthStateCookie(server, forwardedProto) {
  const headers = forwardedProto ? { 'X-Forwarded-Proto': forwardedProto } : {};
  const r = await fetch(server.base + '/api/auth/oauth/mock/start?email=mock@example.com&sub=smoke', {
    headers,
    redirect: 'manual'
  });
  if (r.status !== 302) throw new Error(server.label + ' oauth start failed ' + r.status);
  return (r.headers.get('set-cookie') || '').toLowerCase();
}

const hasSecure = (raw) => /;\s*secure/.test(raw);

let ok = false;
const out = {};
try {
  // 1. Development: never Secure, even if a forged header claims https.
  const dev = startServer('dev', {});
  await up(dev);
  out.devCookieNoSecure = !hasSecure(await registerCookie(dev));
  out.devOauthNoSecure = !hasSecure(await oauthStateCookie(dev));

  // 2. Production: always Secure, whatever the request/proxy reports.
  const prod = startServer('prod', {
    NODE_ENV: 'production',
    NOUSCANVAS_PUBLIC_URL: 'https://example.test',
    NOUSCANVAS_BEHIND_PROXY: '1'
  });
  await up(prod);
  out.prodHttpsSecure = hasSecure(await registerCookie(prod, 'https'));
  out.prodHttpSecure = hasSecure(await registerCookie(prod, 'http'));
  out.prodPlainSecure = hasSecure(await registerCookie(prod));
  out.prodOauthSecure = hasSecure(await oauthStateCookie(prod, 'http'));

  // 3. Even an http:// PUBLIC_URL does not relax the flag in production.
  const prodHttpUrl = startServer('prod-http-url', {
    NODE_ENV: 'production',
    NOUSCANVAS_PUBLIC_URL: 'http://example.test'
  });
  await up(prodHttpUrl);
  out.prodHttpUrlSecure = hasSecure(await registerCookie(prodHttpUrl));

  ok = out.devCookieNoSecure && out.devOauthNoSecure && out.prodHttpsSecure &&
    out.prodHttpSecure && out.prodPlainSecure && out.prodOauthSecure && out.prodHttpUrlSecure;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  for (const child of children) {
    const logs = child.logs ? child.logs() : '';
    if (logs) console.error(logs.slice(-1200));
  }
  ok = false;
} finally {
  for (const child of children) child.kill('SIGTERM');
  await wait(200);
  for (const dir of dirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
