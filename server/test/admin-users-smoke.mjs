// Smoke: admin user list + verification resend.
//
// Runs the server with email verification ON and no SMTP, so every registration
// stays "unverified" until its link is opened and the link is echoed back as
// `devVerificationUrl` (the outbox path). Covers:
//   - access rules (anon 401 / non-admin 403 / admin 200)
//   - pagination (limit/offset, total, clamping)
//   - resend for an unverified account, then 409 once it verifies
//   - guest and unknown ids are rejected
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 9190 + Math.floor(Math.random() * 30);
const base = 'http://127.0.0.1:' + port;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-admin-users-'));
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    // Isolate from the repository's config/env: it may hold real SMTP
    // credentials, and this test must only write the development outbox.
    NOUSCANVAS_CONFIG_FILE: path.join(dataDir, 'no-env-file'),
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '1',
    NOUSCANVAS_ADMIN_EMAILS: 'admin@example.com',
    AI_DISABLED: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });

function cookieOf(res) { return String(res.headers.get('set-cookie') || '').split(';')[0]; }

async function register(email, username) {
  const res = await fetch(base + '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, username, password: 'password123', passwordConfirm: 'password123' })
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, cookie: cookieOf(res), body };
}

async function apiUsers(cookie, query) {
  const res = await fetch(base + '/api/admin/users' + (query ? '?' + query : ''), {
    headers: cookie ? { Cookie: cookie } : {}
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function sendVerification(cookie, id) {
  const res = await fetch(base + '/api/admin/users/' + encodeURIComponent(id) + '/send-verification', {
    method: 'POST',
    headers: cookie ? { Cookie: cookie } : {}
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

let ok = false;
let out = {};
try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    try { healthy = (await fetch(base + '/api/health')).ok; } catch {}
    if (!healthy) await wait(100);
  }
  if (!healthy) throw new Error('server not healthy: ' + logs.slice(-400));

  // Admin registers unverified, then proves the address through its dev link.
  const admin = await register('admin@example.com', 'adminuser');
  const user = await register('user@example.com', 'normaluser');
  const guestRes = await fetch(base + '/api/guest/session', { method: 'POST' });
  const guest = { status: guestRes.status, cookie: cookieOf(guestRes), body: await guestRes.json().catch(() => ({})) };

  const adminVerify = await fetch(admin.body.devVerificationUrl, { redirect: 'manual' });
  const adminMe = await fetch(base + '/api/auth/me', { headers: { Cookie: admin.cookie } })
    .then((r) => r.json()).catch(() => ({}));
  const guestId = guest.body && guest.body.user && guest.body.user.id;

  // --- access control -------------------------------------------------------
  const anonList = await apiUsers('');
  const userList = await apiUsers(user.cookie);
  const adminList = await apiUsers(admin.cookie);
  const adminPage = await fetch(base + '/admin', { headers: { Cookie: admin.cookie } });
  const adminHtml = adminPage.status === 200 ? await adminPage.text() : '';

  // --- pagination -----------------------------------------------------------
  const page1 = await apiUsers(admin.cookie, 'limit=1&offset=0');
  const page2 = await apiUsers(admin.cookie, 'limit=1&offset=1');
  const clamped = await apiUsers(admin.cookie, 'limit=500&offset=-5');
  const total = adminList.body.total;
  const ids = (adminList.body.users || []).map((u) => u.id);
  const rowUser = (adminList.body.users || []).find((u) => u.email === 'user@example.com') || {};
  const rowGuest = (adminList.body.users || []).find((u) => u.id === guestId) || {};

  // --- resend verification --------------------------------------------------
  const sent = await sendVerification(admin.cookie, rowUser.id);
  const userVerify = sent.body.devVerificationUrl
    ? await fetch(sent.body.devVerificationUrl, { redirect: 'manual' })
    : { status: 0 };
  const afterVerifyList = await apiUsers(admin.cookie);
  const rowAfter = (afterVerifyList.body.users || []).find((u) => u.id === rowUser.id) || {};
  const userMe = await fetch(base + '/api/auth/me', { headers: { Cookie: user.cookie } })
    .then((r) => r.json()).catch(() => ({}));

  const resendVerified = await sendVerification(admin.cookie, rowUser.id);
  const resendGuest = await sendVerification(admin.cookie, guestId);
  const resendMissing = await sendVerification(admin.cookie, 'u_does_not_exist');
  const resendAnon = await sendVerification('', rowUser.id);

  out = {
    register: { admin: admin.status, user: user.status, guest: guest.status },
    adminVerify: adminVerify.status,
    adminIsAdmin: !!(adminMe.user && adminMe.user.isAdmin),
    guestId: !!guestId,
    adminPage: adminPage.status,
    adminPageHasUserList: adminHtml.indexOf('adUserRows') >= 0 && adminHtml.indexOf('用户列表') >= 0,
    list: {
      anon: anonList.status,
      nonAdmin: userList.status,
      admin: adminList.status,
      total,
      count: ids.length,
      hasUser: !!rowUser.id,
      hasGuest: !!rowGuest.id,
      userUnverified: rowUser.emailVerified === false,
      userHasCreatedAt: typeof rowUser.createdAt === 'number' && rowUser.createdAt > 0,
      userHasLastLogin: typeof rowUser.lastLoginAt === 'number' && rowUser.lastLoginAt > 0,
      guestIsGuest: rowGuest.isGuest === true
    },
    pages: {
      first: page1.status, firstCount: (page1.body.users || []).length,
      second: page2.status, secondCount: (page2.body.users || []).length,
      distinct: page1.body.users?.[0]?.id !== page2.body.users?.[0]?.id,
      clampedLimit: clamped.body.limit,
      clampedOffset: clamped.body.offset,
      clampedCount: (clamped.body.users || []).length
    },
    send: {
      status: sent.status,
      ok: sent.body.ok === true,
      email: sent.body.email,
      hasDevUrl: typeof sent.body.devVerificationUrl === 'string',
      verifyStatus: userVerify.status,
      verifiedInList: rowAfter.emailVerified === true,
      verifiedInMe: userMe.user ? userMe.user.isVerified : null,
      again: resendVerified.status,
      againError: resendVerified.body.error,
      guest: resendGuest.status,
      guestError: resendGuest.body.error,
      missing: resendMissing.status,
      anon: resendAnon.status
    }
  };

  ok = out.register.admin === 200 && out.register.user === 200 && out.register.guest === 200 &&
    out.adminVerify === 302 && out.adminIsAdmin && out.guestId &&
    out.adminPage === 200 && out.adminPageHasUserList &&
    out.list.anon === 401 && out.list.nonAdmin === 403 && out.list.admin === 200 &&
    out.list.total >= 3 && out.list.count === out.list.total &&
    out.list.hasUser && out.list.hasGuest && out.list.userUnverified &&
    out.list.userHasCreatedAt && out.list.userHasLastLogin && out.list.guestIsGuest &&
    out.pages.first === 200 && out.pages.firstCount === 1 &&
    out.pages.second === 200 && out.pages.secondCount === 1 && out.pages.distinct &&
    out.pages.clampedLimit === 100 && out.pages.clampedOffset === 0 && out.pages.clampedCount >= 1 &&
    out.send.status === 200 && out.send.ok && out.send.email === 'user@example.com' &&
    out.send.hasDevUrl && out.send.verifyStatus === 302 &&
    out.send.verifiedInList && out.send.verifiedInMe === true &&
    out.send.again === 409 && out.send.againError === 'email already verified' &&
    out.send.guest === 409 && /guest accounts/i.test(out.send.guestError || '') &&
    out.send.missing === 404 && out.send.anon === 401;

  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    console.error('server logs:', logs.slice(-1200));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error('server logs:', logs.slice(-1200));
} finally {
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
