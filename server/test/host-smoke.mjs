// Smoke: absolute links and WebSocket Origin rules.
//
// Links always come from NOUSCANVAS_PUBLIC_URL, else loopback (development).
// WebSocket Origins must be same-origin with the request Host
// (`Host` / `X-Forwarded-Host`) or loopback; there is no extra allowlist.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-host-'));

const probe = `
Promise.all([import('./src/config.js'), import('./src/security/host.js')]).then(([cfg, host]) => {
  const ws = (origin, headers) => host.wsOriginAllowed(origin, { headers });
  const link = (headers) => { try { return host.publicBase({ headers }); } catch (e) { return e.code || 'error'; } };
  console.log(JSON.stringify({
    publicUrl: cfg.publicUrl,
    linkEvil: link({ host: 'evil.example' }),
    linkLoopback: link({ host: 'localhost:8790' }),
    canonical: ws('https://nouscanvas.com', { host: 'nouscanvas.com' }),
    canonicalViaXfh: ws('https://nouscanvas.com', { host: '127.0.0.1:8787', 'x-forwarded-host': 'nouscanvas.com' }),
    www: ws('https://www.nouscanvas.com', { host: 'www.nouscanvas.com' }),
    wwwHostRewritten: ws('https://www.nouscanvas.com', { host: '127.0.0.1:8787' }),
    evil: ws('https://evil.example', { host: 'nouscanvas.com' }),
    spoofedCredentials: ws('https://evil@nouscanvas.com', { host: 'nouscanvas.com' }),
    spoofedPath: ws('https://nouscanvas.com/app', { host: 'nouscanvas.com' }),
    nullOrigin: ws('null', { host: 'nouscanvas.com' }),
    loopback: ws('http://127.0.0.1:8787', { host: '127.0.0.1:8787' }),
    loopbackCrossHost: ws('http://127.0.0.1:8787', { host: 'nouscanvas.com' })
  }));
}).catch((e) => { console.error(e); process.exit(1); });
`;

function run(extraEnv) {
  return spawnSync(process.execPath, ['-e', probe], {
    cwd: serverDir,
    env: {
      ...process.env,
      AI_DISABLED: '1',
      NODE_ENV: 'development',
      NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-smoke-no-config.env'),
      NOUSCANVAS_DATA_DIR: dataDir,
      NOUSCANVAS_PUBLIC_URL: '',
      ...extraEnv
    },
    encoding: 'utf8'
  });
}

function result(extraEnv) {
  const r = run(extraEnv);
  if (r.status !== 0) throw new Error('probe failed: ' + r.stderr.slice(-800));
  const line = r.stdout.trim().split('\n').pop();
  return JSON.parse(line);
}

let ok = false;
let out = {};
try {
  // 1. PUBLIC_URL set: links use it; only same-origin WS pages are accepted.
  const a = result({ NOUSCANVAS_PUBLIC_URL: 'https://nouscanvas.com' });
  // 2. Development without PUBLIC_URL: links are loopback-only, WS still
  //    requires the page's Origin host to equal the request Host.
  const c = result({});

  out = {
    aLinkEvil: a.linkEvil,
    aLinkLoopback: a.linkLoopback,
    aCanonical: a.canonical,
    aCanonicalViaXfh: a.canonicalViaXfh,
    aWww: a.www,
    aWwwRewrittenHost: a.wwwHostRewritten,
    aEvil: a.evil,
    aSpoofedCredentials: a.spoofedCredentials,
    aSpoofedPath: a.spoofedPath,
    aNullOrigin: a.nullOrigin,
    aLoopback: a.loopback,
    aLoopbackCrossHost: a.loopbackCrossHost,
    cLinkEvil: c.linkEvil,
    cLinkLoopback: c.linkLoopback,
    cCanonical: c.canonical,
    cEvil: c.evil
  };
  ok = out.aLinkEvil === 'https://nouscanvas.com' &&
    out.aLinkLoopback === 'https://nouscanvas.com' && out.aCanonical === true &&
    out.aCanonicalViaXfh === true && out.aWww === true && out.aWwwRewrittenHost === false &&
    out.aEvil === false && out.aSpoofedCredentials === false && out.aSpoofedPath === false &&
    out.aNullOrigin === false && out.aLoopback === true && out.aLoopbackCrossHost === false &&
    out.cLinkEvil === 'UNTRUSTED_HOST' && out.cLinkLoopback === 'http://localhost:8790' &&
    out.cCanonical === true && out.cEvil === false;
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
} finally {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
