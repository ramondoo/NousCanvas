// Smoke: the Secure flag on the session and OAuth state cookies.
//
// NOUSCANVAS_COOKIE_SECURE pins the flag (1 = always, 0 = never). When it is
// unset the request scheme decides: behind NOUSCANVAS_BEHIND_PROXY=1 a forwarded
// "https" must add Secure while a forwarded "http" must not (a Secure cookie
// received over HTTP is dropped by the browser, which is what makes login bounce
// back to the form). Without a trusted proxy the forwarded header is ignored.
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
      NOUSCANVAS_COOKIE_SECURE: '',
      NOUSCANVAS_BEHIND_PROXY: '',
      NOUSCANVAS_PUBLIC_URL: '',
      NOUSCANVAS_EMAIL_VERIFICATION: ''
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
/** Set-Cookie of a fresh registration, lower-cased, optionally through a proxy header. */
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

/** Set-Cookie of the OAuth state cookie (mock provider, no external calls). */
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
  // 1. Development without a proxy: plain HTTP stays usable, and a spoofed
  //    X-Forwarded-Proto must not turn the cookie Secure by itself.
  const dev = startServer('dev', {});
  await up(dev);
  out.devHttpNoSecure = !hasSecure(await registerCookie(dev));
  out.devSpoofedHttpsIgnored = !hasSecure(await registerCookie(dev, 'https'));

  // 2. Production behind a trusted proxy, with an http:// canonical URL.
  const proxied = startServer('proxied', {
    NODE_ENV: 'production',
    NOUSCANVAS_PUBLIC_URL: 'http://example.test',
    NOUSCANVAS_BEHIND_PROXY: '1',
    NOUSCANVAS_OAUTH_MOCK: '1'
  });
  await up(proxied);
  out.proxiedHttpNoSecure = !hasSecure(await registerCookie(proxied, 'http'));
  out.proxiedHttpsSecure = hasSecure(await registerCookie(proxied, 'https'));
  out.proxiedDirectNoSecure = !hasSecure(await registerCookie(proxied));
  out.oauthHttpsSecure = hasSecure(await oauthStateCookie(proxied, 'https'));
  out.oauthHttpNoSecure = !hasSecure(await oauthStateCookie(proxied, 'http'));

  // 3. An https PUBLIC_URL never downgrades: even a request seen as http gets
  //    Secure, so logging in over plain HTTP fails closed.
  const canonicalHttps = startServer('canonical-https', {
    NODE_ENV: 'production',
    NOUSCANVAS_PUBLIC_URL: 'https://example.test',
    NOUSCANVAS_BEHIND_PROXY: '1'
  });
  await up(canonicalHttps);
  out.publicHttpsNoDowngrade = hasSecure(await registerCookie(canonicalHttps, 'http'));
  out.publicHttpsDirectSecure = hasSecure(await registerCookie(canonicalHttps));

  // 4. An explicit value always wins over the canonical URL / detected scheme.
  const forcedOn = startServer('forced-on', { NOUSCANVAS_COOKIE_SECURE: '1' });
  await up(forcedOn);
  out.forcedOnSecure = hasSecure(await registerCookie(forcedOn));

  const forcedOff = startServer('forced-off', {
    NODE_ENV: 'production',
    NOUSCANVAS_PUBLIC_URL: 'https://example.test',
    NOUSCANVAS_COOKIE_SECURE: '0',
    NOUSCANVAS_BEHIND_PROXY: '1'
  });
  await up(forcedOff);
  out.forcedOffNoSecure = !hasSecure(await registerCookie(forcedOff, 'https'));

  ok = out.devHttpNoSecure && out.devSpoofedHttpsIgnored && out.proxiedHttpNoSecure &&
    out.proxiedHttpsSecure && out.proxiedDirectNoSecure && out.oauthHttpsSecure &&
    out.oauthHttpNoSecure && out.publicHttpsNoDowngrade && out.publicHttpsDirectSecure &&
    out.forcedOnSecure && out.forcedOffNoSecure;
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
