// Smoke: admin dashboard. Covers the access rules (401 / 403 / 302 / 404), the
// aggregate payload (users, documents, growth series) and the ai_calls log that
// every provider attempt now writes: a fake upstream reports usage on success
// and 500s on demand, so both the ok and the failed paths are exercised.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const doc = {
  rootId: 'r',
  nodes: {
    r: { id: 'r', parentId: null, text: 'Root', children: ['a'], refs: [], collapsed: false },
    a: { id: 'a', parentId: 'r', text: 'Branch', children: [], refs: [], collapsed: false }
  }
};

// ---- fake AI upstream ------------------------------------------------------
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (raw.indexOf('FAIL_ME') >= 0) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: 'upstream boom' }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'OPENAI_OK' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
    }));
  });
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamPort = upstream.address().port;

// ---- target server ---------------------------------------------------------
const port = 9160 + Math.floor(Math.random() * 30);
const base = 'http://127.0.0.1:' + port;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-admin-'));
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '',
    NOUSCANVAS_ADMIN_EMAILS: 'admin@example.com',
    AI_DISABLED: '0',
    AI_API_STYLE: 'openai',
    AI_BASE_URL: 'http://127.0.0.1:' + upstreamPort,
    AI_MODEL: 'admin-test-model',
    AI_API_KEY: 'test-key'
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
  return { status: res.status, cookie: cookieOf(res) };
}

async function stats(cookie, days) {
  const res = await fetch(base + '/api/admin/stats' + (days ? '?days=' + days : ''), {
    headers: cookie ? { Cookie: cookie } : {}
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function ask(cookie, title) {
  const res = await fetch(base + '/api/ai/summary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ content: doc, title })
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

  const user = await register('user@example.com', 'normaluser');
  const admin = await register('admin@example.com', 'adminuser');
  const guestRes = await fetch(base + '/api/guest/session', { method: 'POST' });
  const guest = { status: guestRes.status, cookie: cookieOf(guestRes) };

  // --- access control -------------------------------------------------------
  const anonStats = await stats('');
  const userStats = await stats(user.cookie);

  // One browser (visitor cookie) opening three counted pages: home, admin, home.
  const homeAnon = await fetch(base + '/', { redirect: 'manual' });
  const visitorCookie = cookieOf(homeAnon);
  const visitorCookieSet = /nouscanvas_vid=/.test(String(homeAnon.headers.get('set-cookie') || ''));
  const userPage = await fetch(base + '/admin', {
    redirect: 'manual', headers: { Cookie: user.cookie + '; ' + visitorCookie }
  });
  const adminPage = await fetch(base + '/admin', {
    redirect: 'manual', headers: { Cookie: admin.cookie + '; ' + visitorCookie }
  });
  const adminPageHtml = adminPage.status === 200 ? await adminPage.text() : '';
  const directHtml = await fetch(base + '/admin.html', { redirect: 'manual' });
  const homeAgain = await fetch(base + '/', { redirect: 'manual', headers: { Cookie: visitorCookie } });

  // --- aggregates before any AI call ---------------------------------------
  const before = await stats(admin.cookie, 7);

  // --- AI usage: one success, one upstream failure -------------------------
  const happy = await ask(admin.cookie, 'ok');
  const failing = await ask(admin.cookie, 'FAIL_ME');
  const after = await stats(admin.cookie, 7);
  const lastDay = ((after.body.growth && after.body.growth.ai) || []).slice(-1)[0] || {};

  out = {
    register: { user: user.status, admin: admin.status, guest: guest.status },
    anonStats: anonStats.status,
    userStats: userStats.status,
    userPage: userPage.status,
    adminPage: adminPage.status,
    adminPageHasTitle: adminPageHtml.indexOf('管理后台') >= 0,
    adminPageHasNoAdminsCard: adminPageHtml.indexOf('adUsersAdmins') === -1,
    directHtml: directHtml.status,
    home: homeAnon.status,
    homeAgain: homeAgain.status,
    visitorCookieSet: visitorCookieSet,
    visits: (function (v) {
      var visits = v || {};
      var byPath = (visits.byPath || []).reduce(function (acc, p) { acc[p.path] = p; return acc; }, {});
      var byDay = visits.byDay || [];
      var last = byDay[byDay.length - 1] || {};
      return {
        total: visits.total,
        today: visits.today,
        last7d: visits.last7d,
        uniqueTotal: visits.uniqueTotal,
        uniqueToday: visits.uniqueToday,
        unique7d: visits.unique7d,
        byDayCount: byDay.length,
        byDayVisitors: last.visitors,
        home: (byPath['/'] || {}).count,
        admin: (byPath['/admin'] || {}).count,
        homeVisitors: (byPath['/'] || {}).visitors,
        adminVisitors: (byPath['/admin'] || {}).visitors
      };
    })(before.body.visits),
    before: {
      days: before.body.days,
      users: before.body.users,
      documents: before.body.documents,
      aiTotal: before.body.ai && before.body.ai.total,
      aiSince: before.body.ai && before.body.ai.since,
      growthUsers: ((before.body.growth && before.body.growth.users) || []).length
    },
    system: (function (s) {
      var sys = s || {};
      var disk = sys.disk || {};
      var mem = sys.memory || {};
      var cpu = sys.cpu || {};
      return {
        hasDisk: !!sys.disk,
        diskTotal: disk.total || 0,
        diskFree: disk.free || 0,
        diskUsed: disk.used || 0,
        memTotal: mem.total || 0,
        memUsed: mem.used || 0,
        memPercent: mem.usedPercent,
        cpuCores: cpu.cores || 0,
        cpuPercent: cpu.usedPercent,
        loadCount: (cpu.loadavg || []).length
      };
    })(before.body.system),
    ai: {
      happyStatus: happy.status,
      happySource: happy.body.source,
      failStatus: failing.status,
      failSource: failing.body.source
    },
    after: {
      aiTotal: after.body.ai && after.body.ai.total,
      aiFailed: after.body.ai && after.body.ai.failed,
      aiToday: after.body.ai && after.body.ai.today,
      aiTokens: after.body.ai && after.body.ai.totalTokens,
      promptTokens: after.body.ai && after.body.ai.promptTokens,
      completionTokens: after.body.ai && after.body.ai.completionTokens,
      since: !!(after.body.ai && after.body.ai.since),
      byKind: after.body.ai && after.body.ai.byKind,
      lastDayCalls: lastDay.count,
      lastDayTokens: lastDay.tokens,
      growthAi: ((after.body.growth && after.body.growth.ai) || []).length
    }
  };

  const u = out.before.users || {};
  ok = out.register.user === 200 && out.register.admin === 200 && out.register.guest === 200 &&
    out.anonStats === 401 && out.userStats === 403 &&
    out.userPage === 302 && out.adminPage === 200 && out.adminPageHasTitle && out.directHtml === 404 &&
    out.adminPageHasNoAdminsCard && out.home === 200 && out.homeAgain === 200 && out.visitorCookieSet &&
    out.before.days === 7 && out.before.growthUsers === 7 &&
    out.visits.total === 3 && out.visits.today === 3 && out.visits.last7d === 3 &&
    out.visits.uniqueTotal === 1 && out.visits.uniqueToday === 1 && out.visits.unique7d === 1 &&
    out.visits.byDayCount === 7 && out.visits.byDayVisitors === 1 &&
    out.visits.home === 2 && out.visits.admin === 1 &&
    out.visits.homeVisitors === 1 && out.visits.adminVisitors === 1 &&
    out.system.hasDisk && out.system.diskTotal > 0 && out.system.diskUsed > 0 &&
    out.system.diskUsed + out.system.diskFree === out.system.diskTotal &&
    out.system.memTotal > 0 && out.system.memUsed >= 0 &&
    out.system.cpuCores >= 1 && out.system.loadCount === 3 &&
    (out.system.cpuPercent === null || (out.system.cpuPercent >= 0 && out.system.cpuPercent <= 100)) &&
    u.total >= 3 && u.guests >= 1 && u.admins === undefined && u.verified >= 2 &&
    out.before.documents.total >= 2 && out.before.aiTotal === 0 && out.before.aiSince === null &&
    out.ai.happyStatus === 200 && out.ai.happySource === 'ai' &&
    out.ai.failStatus === 200 && out.ai.failSource === 'local' &&
    out.after.aiTotal === 2 && out.after.aiFailed === 1 && out.after.aiToday >= 1 &&
    out.after.aiTokens === 30 && out.after.promptTokens === 20 && out.after.completionTokens === 10 &&
    out.after.since === true && out.after.growthAi === 7 &&
    out.after.lastDayCalls >= 2 && out.after.lastDayTokens === 30 &&
    Array.isArray(out.after.byKind) && out.after.byKind.length === 1 && out.after.byKind[0].kind === 'summary';

  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    console.error('server logs:', logs.slice(-1200));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error('server logs:', logs.slice(-1200));
} finally {
  child.kill('SIGTERM');
  upstream.close();
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);

