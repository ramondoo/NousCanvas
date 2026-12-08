#!/usr/bin/env node
/*
 * Nous Canvas — standalone SMTP tester (temporary tool).
 *
 * A self-contained little web app: it reads config/env, shows the SMTP settings it
 * found, and lets you type a recipient + body and send a real test mail. Nothing is
 * written back to config/env and the main server is not touched: this process runs
 * on its own port and goes away when you Ctrl-C it.
 *
 * Usage:
 *   cd server && node scripts/smtp-test.mjs                  # http://127.0.0.1:8790
 *   node scripts/smtp-test.mjs --port 9000
 *   node scripts/smtp-test.mjs --env /opt/nouscanvas/config/env
 *   node scripts/smtp-test.mjs --host 0.0.0.0               # reachable from outside
 *
 * No authentication on purpose: it is a throwaway tool. Prefer --host 127.0.0.1 +
 * an SSH tunnel when the box is remote.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, '..', '..');

function argValue(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return fallback;
}
const PORT = Number(argValue('port', process.env.SMTP_TEST_PORT || 8790));
const HOST = argValue('host', '127.0.0.1');
const ENV_PATH = path.resolve(argValue('env', process.env.NOUSCANVAS_CONFIG_FILE || path.join(repoDir, 'config', 'env')));

// ---- env file ------------------------------------------------------------
// Minimal .env reader: KEY=value, # comments, optional surrounding quotes.
function readEnvFile(file) {
  const out = { path: file, exists: false, error: '', values: {} };
  try {
    const text = fs.readFileSync(file, 'utf8');
    out.exists = true;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      if (!key) continue;
      let value = line.slice(eq + 1).trim();
      if (value.length > 1 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1);
      }
      out.values[key] = value;
    }
  } catch (e) {
    out.exists = fs.existsSync(file);
    if (out.exists) out.error = e && e.message ? e.message : String(e);
  }
  return out;
}
// The project prefix is NOUSCANVAS_*; the bare name is accepted as a fallback so a
// hand-written env file still works.
const KEYS = {
  host: ['NOUSCANVAS_SMTP_HOST', 'SMTP_HOST'],
  port: ['NOUSCANVAS_SMTP_PORT', 'SMTP_PORT'],
  secure: ['NOUSCANVAS_SMTP_SECURE', 'SMTP_SECURE'],
  user: ['NOUSCANVAS_SMTP_USER', 'SMTP_USER'],
  pass: ['NOUSCANVAS_SMTP_PASS', 'SMTP_PASS'],
  from: ['NOUSCANVAS_SMTP_FROM', 'SMTP_FROM'],
  verification: ['NOUSCANVAS_EMAIL_VERIFICATION', 'EMAIL_VERIFICATION'],
  publicUrl: ['NOUSCANVAS_PUBLIC_URL', 'PUBLIC_URL']
};
// File value wins when non-empty, otherwise the process environment is used (that
// is how a container usually injects SMTP settings). The page shows which one won.
function resolveValue(file, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(file.values, name) && file.values[name] !== '') {
      return { key: name, value: file.values[name], source: 'file' };
    }
  }
  for (const name of names) {
    const v = process.env[name];
    if (v != null && v !== '') return { key: name, value: v, source: 'process' };
  }
  return { key: names[0], value: '', source: 'none' };
}
function loadConfig() {
  const file = readEnvFile(ENV_PATH);
  const raw = {};
  const sources = {};
  const keys = {};
  for (const field of Object.keys(KEYS)) {
    const r = resolveValue(file, KEYS[field]);
    raw[field] = r.value;
    sources[field] = r.source;
    keys[field] = r.key;
  }
  const port = Number(raw.port || 587) || 587;
  const smtp = {
    host: String(raw.host || '').trim(),
    port,
    secure: String(raw.secure || '') === '1' || port === 465,
    user: String(raw.user || '').trim(),
    hasPass: !!String(raw.pass || ''),
    passLength: String(raw.pass || '').length,
    from: String(raw.from || '').trim(),
    fromAddress: String(raw.from || raw.user || '').trim(),
    verification: /^(1|true|yes|on)$/i.test(String(raw.verification || '')),
    publicUrl: String(raw.publicUrl || '').trim()
  };
  return {
    envFile: { path: file.path, exists: file.exists, error: file.error },
    smtp,
    sources,
    keys,
    raw,
    configured: !!(smtp.host && smtp.fromAddress)
  };
}
function makeTransport(cfg) {
  return nodemailer.createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: cfg.smtp.secure,
    auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: String(cfg.raw.pass || '') } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000
  });
}
function errorPayload(e) {
  return {
    code: String((e && e.code) || ''),
    message: String((e && e.message) || e || 'unknown error'),
    command: String((e && e.command) || ''),
    response: String((e && e.response) || ''),
    stack: String((e && e.stack) || '').split('\n').slice(0, 8).join('\n')
  };
}
async function sendTest(cfg, mail) {
  const started = Date.now();
  const info = await makeTransport(cfg).sendMail({
    from: cfg.smtp.fromAddress,
    to: mail.to,
    subject: mail.subject,
    text: mail.text
  });
  return {
    ok: true,
    to: mail.to,
    elapsedMs: Date.now() - started,
    messageId: info && info.messageId ? String(info.messageId) : '',
    accepted: (info && info.accepted) || [],
    rejected: (info && info.rejected) || [],
    response: info && info.response ? String(info.response) : ''
  };
}

// ---- page ----------------------------------------------------------------
const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SMTP 测试 · Nous Canvas</title>
<style>
  :root { --ink:#0f172a; --muted:#64748b; --line:#e2e8f0; --accent:#2563eb; --warn:#b45309; }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px; background:#f8fafc; color:var(--ink);
    font:13px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
  .wrap { max-width: 780px; margin: 0 auto; }
  h1 { font-size:18px; margin:0 0 2px; }
  .sub { color:var(--muted); margin:0 0 16px; font-size:12px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px; margin-bottom:16px; }
  .card h2 { font-size:12px; letter-spacing:.04em; text-transform:uppercase; color:var(--muted); margin:0 0 10px; }
  table { width:100%; border-collapse:collapse; }
  td { padding:5px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
  tr:last-child td { border-bottom:0; }
  td.k { color:var(--muted); width:150px; white-space:nowrap; }
  td.s { color:var(--muted); width:110px; font-size:11px; white-space:nowrap; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
  ul.warn { margin:8px 0 0; padding-left:18px; color:var(--warn); }
  label { display:block; margin:10px 0 0; color:var(--muted); }
  input, textarea { width:100%; margin-top:4px; padding:8px 10px; border:1px solid var(--line);
    border-radius:8px; font:13px/1.5 inherit; color:var(--ink); background:#fff; }
  textarea { resize:vertical; min-height:130px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
  .row { display:flex; gap:8px; margin-top:12px; }
  button { padding:8px 16px; border:1px solid var(--line); border-radius:8px; background:#fff; font-size:13px; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button:disabled { opacity:.5; cursor:default; }
  #result { background:#0b1220; color:#cbd5e1; border-radius:10px; padding:12px; min-height:80px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; white-space:pre-wrap;
    word-break:break-word; margin:0; }
  .hint { color:var(--muted); font-size:12px; margin-top:8px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>SMTP 测试</h1>
  <p class="sub">读取 <code id="envPath">…</code>（只读，不会写入）</p>

  <div class="card">
    <h2>当前配置</h2>
    <table><tbody id="cfg"><tr><td class="k">—</td><td>读取中…</td><td class="s"></td></tr></tbody></table>
    <div id="warnBox"></div>
  </div>

  <form class="card" id="form">
    <h2>发送测试邮件</h2>
    <label>收件人<input id="to" type="email" placeholder="you@example.com" required autocomplete="off" /></label>
    <label>主题<input id="subject" type="text" /></label>
    <label>正文<textarea id="body" spellcheck="false"></textarea></label>
    <div class="row">
      <button id="sendBtn" class="primary" type="submit">发送</button>
      <button id="reloadBtn" type="button">重新读取配置</button>
    </div>
    <div class="hint">点「发送」会真的投递一封邮件。</div>
  </form>

  <div class="card">
    <h2>结果</h2>
    <pre id="result">（还没有发送）</pre>
  </div>
</div>
<script>
(function () {
  'use strict';
  var cfgEl = document.getElementById('cfg');
  var warnBox = document.getElementById('warnBox');
  var envPath = document.getElementById('envPath');
  var toEl = document.getElementById('to');
  var subjectEl = document.getElementById('subject');
  var bodyEl = document.getElementById('body');
  var resultEl = document.getElementById('result');
  var sendBtn = document.getElementById('sendBtn');
  var reloadBtn = document.getElementById('reloadBtn');

  function nowStamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
      + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function show(text) { resultEl.textContent = text; }
  function sourceLabel(cfg, field) {
    if (cfg.sources[field] === 'file') return 'env 文件';
    if (cfg.sources[field] === 'process') return '进程环境';
    return '未配置';
  }
  function render(cfg) {
    envPath.textContent = cfg.envFile.path
      + (cfg.envFile.exists ? '' : '（文件不存在）')
      + (cfg.envFile.error ? '（' + cfg.envFile.error + '）' : '');
    var s = cfg.smtp;
    var rows = [
      ['SMTP_HOST', s.host || '(空)', 'host'],
      ['SMTP_PORT', String(s.port), 'port'],
      ['SMTP_SECURE', s.secure ? '1 (隐式 TLS)' : '0 (STARTTLS)', 'secure'],
      ['SMTP_USER', s.user || '(空)', 'user'],
      ['SMTP_PASS', s.hasPass ? '已设置（' + s.passLength + ' 字符）' : '(空)', 'pass'],
      ['发件人 From', s.fromAddress || '(空)', 'from'],
      ['邮箱验证开关', s.verification ? '1 (开启)' : '0 (关闭)', 'verification'],
      ['PUBLIC_URL', s.publicUrl || '(空)', 'publicUrl']
    ];
    cfgEl.innerHTML = '';
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      var k = document.createElement('td'); k.className = 'k'; k.textContent = r[0];
      var v = document.createElement('td'); v.className = 'mono'; v.textContent = r[1];
      var src = document.createElement('td'); src.className = 's'; src.textContent = sourceLabel(cfg, r[2]);
      tr.appendChild(k); tr.appendChild(v); tr.appendChild(src);
      cfgEl.appendChild(tr);
    });
    var warnings = [];
    if (!cfg.envFile.exists) warnings.push('env 文件不存在：' + cfg.envFile.path);
    if (!s.host) warnings.push('没有 SMTP_HOST：无法发送（在 env 里配置 NOUSCANVAS_SMTP_HOST）。');
    if (!s.fromAddress) warnings.push('没有发件人：配置 NOUSCANVAS_SMTP_FROM 或 NOUSCANVAS_SMTP_USER。');
    if (s.user && !s.hasPass) warnings.push('有 SMTP_USER 但没有 SMTP_PASS：认证大概率失败。');
    if (s.secure && s.port === 587) warnings.push('SMTP_SECURE=1 配 587 端口：587 一般是 STARTTLS，应设 0。');
    if (s.verification && !s.host) warnings.push('邮箱验证开着但 SMTP 没配：生产环境注册会直接 503。');
    warnBox.innerHTML = '';
    if (warnings.length) {
      var ul = document.createElement('ul');
      ul.className = 'warn';
      warnings.forEach(function (w) { var li = document.createElement('li'); li.textContent = w; ul.appendChild(li); });
      warnBox.appendChild(ul);
    }
    if (!toEl.value && s.fromAddress) toEl.value = s.fromAddress;
    if (!subjectEl.value) subjectEl.value = 'Nous Canvas SMTP 测试';
    if (!bodyEl.value) {
      bodyEl.value = '这是一封来自 Nous Canvas SMTP 测试页面的邮件。\\n\\n'
        + '发送时间：' + nowStamp() + '\\n'
        + '服务器：' + s.host + ':' + s.port + (s.secure ? ' (TLS)' : ' (STARTTLS)') + '\\n'
        + '发件人：' + (s.fromAddress || '(空)') + '\\n\\n'
        + '如果你收到了这封邮件，说明 SMTP 配置可用。\\n';
    }
  }

  function loadConfig() {
    reloadBtn.disabled = true;
    return fetch('/api/config', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(render)
      .catch(function (e) { show('读取配置失败：' + e); })
      .then(function () { reloadBtn.disabled = false; });
  }

  document.getElementById('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var to = (toEl.value || '').trim();
    if (!to) { show('请填写收件人。'); toEl.focus(); return; }
    sendBtn.disabled = true;
    show('发送中…');
    fetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: to, subject: (subjectEl.value || '').trim(), text: bodyEl.value || '' })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      var b = res.body || {};
      if (b.ok) {
        show('发送成功\\n\\n'
          + '收件人：' + b.to + '\\n'
          + 'messageId：' + (b.messageId || '(空)') + '\\n'
          + 'accepted：' + JSON.stringify(b.accepted || []) + '\\n'
          + 'rejected：' + JSON.stringify(b.rejected || []) + '\\n'
          + '服务器响应：' + (b.response || '(空)') + '\\n'
          + '耗时：' + b.elapsedMs + 'ms\\n\\n'
          + '去收件箱看看（顺便检查垃圾邮件目录）。');
        return;
      }
      var err = b.error || {};
      var out = '发送失败' + (err.code ? ' [' + err.code + ']' : '') + '\\n\\n'
        + '消息：' + (err.message || '未知错误') + '\\n';
      if (err.command) out += '命令：' + err.command + '\\n';
      if (err.response) out += '服务器响应：' + err.response + '\\n';
      if (b.elapsedMs != null) out += '耗时：' + b.elapsedMs + 'ms\\n';
      if (err.stack) out += '\\n' + err.stack;
      show(out);
    }).catch(function (err) {
      show('请求失败：' + (err && err.message ? err.message : err));
    }).then(function () { sendBtn.disabled = false; });
  });

  reloadBtn.addEventListener('click', loadConfig);
  loadConfig();
})();
</script>
</body>
</html>
`;


// ---- http ----------------------------------------------------------------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/config') {
      const cfg = loadConfig();
      // Only the presence/length of the password is exposed, never the value.
      sendJson(res, 200, {
        envFile: cfg.envFile,
        smtp: cfg.smtp,
        sources: cfg.sources,
        keys: cfg.keys,
        configured: cfg.configured
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/send') {
      let body = {};
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return sendJson(res, 400, { ok: false, error: { message: 'invalid JSON body' } });
      }
      const to = String(body.to || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        return sendJson(res, 400, { ok: false, error: { code: 'EBADTO', message: '收件人地址不合法' } });
      }
      const cfg = loadConfig();
      if (!cfg.smtp.host) {
        return sendJson(res, 200, { ok: false, error: { code: 'ENOCONFIG', message: 'env 里没有 SMTP_HOST' } });
      }
      if (!cfg.smtp.fromAddress) {
        return sendJson(res, 200, { ok: false, error: { code: 'ENOCONFIG', message: 'env 里没有发件人（SMTP_FROM / SMTP_USER）' } });
      }
      const subject = String(body.subject || '').trim().slice(0, 200)
        || ('Nous Canvas SMTP 测试 · ' + new Date().toISOString());
      const text = String(body.text || '');
      const started = Date.now();
      try {
        const out = await sendTest(cfg, { to, subject, text });
        console.log('[smtp-test] sent to ' + to + ' via ' + cfg.smtp.host + ':' + cfg.smtp.port
          + ' (' + out.elapsedMs + 'ms, ' + (out.response || out.messageId) + ')');
        return sendJson(res, 200, out);
      } catch (e) {
        console.error('[smtp-test] send failed: ' + (e && e.code ? e.code + ' ' : '') + (e && e.message ? e.message : e));
        return sendJson(res, 200, { ok: false, to, elapsedMs: Date.now() - started, error: errorPayload(e) });
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    console.error('[smtp-test] request failed:', e);
    try { sendJson(res, 500, { ok: false, error: { message: String((e && e.message) || e) } }); } catch {}
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('[smtp-test] port ' + PORT + ' is already in use; try --port ' + (PORT + 1));
    process.exit(1);
  }
  console.error('[smtp-test] server error: ' + (err && err.message ? err.message : err));
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const cfg = loadConfig();
  console.log('[smtp-test] env file: ' + cfg.envFile.path + (cfg.envFile.exists ? '' : '  (MISSING)'));
  console.log('[smtp-test] smtp: ' + (cfg.smtp.host ? cfg.smtp.host + ':' + cfg.smtp.port + (cfg.smtp.secure ? ' TLS' : ' STARTTLS') : '(not configured)')
    + (cfg.smtp.user ? '  user=' + cfg.smtp.user : '')
    + '  from=' + (cfg.smtp.fromAddress || '(none)'));
  console.log('[smtp-test] open http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '/');
});

