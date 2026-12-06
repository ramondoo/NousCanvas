#!/usr/bin/env node
// Record the product demo with Safari (macOS) and build docs assets.
//   node scripts/record-demo.mjs [--dry-run] [--keep]
// Needs: Safari "允许远程自动化" enabled once (Safari 设置 → 高级 → 显示网页开发者功能,
// then 开发 menu → 允许远程自动化), plus ffmpeg (or pip install imageio-ffmpeg).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');
const keep = process.argv.includes('--keep');
const PORT = 8799;
const DRIVER_PORT = 46001;
const BASE = 'http://127.0.0.1:' + PORT;
const WORK = path.join(os.tmpdir(), 'nouscanvas-demo');
const FRAMES = path.join(WORK, 'frames');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-demo-data-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[demo]', ...a);

function demoDocument() {
  const n = (id, parentId, text, extra) => Object.assign({ id, parentId, text, children: [], refs: [], collapsed: false }, extra || {});
  const nodes = {
    r: n('r', null, '产品规划'),
    n1: n('n1', 'r', '目标用户'), n11: n('n11', 'n1', '独立开发者'), n12: n('n12', 'n1', '小团队负责人'),
    n2: n('n2', 'r', '核心场景'), n21: n('n21', 'n2', '快速整理思路'), n22: n('n22', 'n2', '把想法讲清楚'),
    n3: n('n3', 'r', '下一步', { post: '## 本周要做\n\n- 邀请三位用户试用\n- 收集第一轮反馈\n- **重点**：确认「帖子」是否比纯节点更好用' }),
    n31: n('n31', 'n3', '发出第一版邀请'), n32: n('n32', 'n3', '整理反馈清单'),
    n4: n('n4', 'r', '风险'), n41: n('n41', 'n4', '功能过多导致上手变难')
  };
  nodes.r.children = ['n1', 'n2', 'n3', 'n4'];
  nodes.n1.children = ['n11', 'n12'];
  nodes.n2.children = ['n21', 'n22'];
  nodes.n3.children = ['n31', 'n32'];
  nodes.n4.children = ['n41'];
  return { rootId: 'r', nodes };
}

function demoDocument2() {
  return {
    rootId: 'r',
    nodes: {
      r: { id: 'r', parentId: null, text: '读书笔记', children: ['a', 'b'], refs: [], collapsed: false },
      a: { id: 'a', parentId: 'r', text: '第一部分', children: ['a1'], refs: [], collapsed: false },
      a1: { id: 'a1', parentId: 'a', text: '关键结论', children: [], refs: [], collapsed: false },
      b: { id: 'b', parentId: 'r', text: '第二部分', children: [], refs: [], collapsed: false }
    }
  };
}

let server = null;
async function startServer() {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(root, 'server'),
    env: { ...process.env, PORT: String(PORT), NOUSCANVAS_DATA_DIR: dataDir, AI_DISABLED: '1', NOUSCANVAS_EMAIL_VERIFICATION: '', NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  server.stdout.on('data', (d) => { logs += d; });
  server.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + logs.slice(-400));
}

async function seed() {
  const email = 'demo@nouscanvas.local';
  const password = 'nouscanvas-demo-2026';
  const reg = await fetch(BASE + '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, username: '演示用户', password, passwordConfirm: password })
  });
  if (!reg.ok) throw new Error('register ' + reg.status);
  const cookie = String(reg.headers.get('set-cookie') || '').split(';')[0];
  const docId = (await reg.json()).documents[0].id;
  const h = { 'Content-Type': 'application/json', Cookie: cookie, 'X-Client-Id': 'demo-seed' };
  const put = (id, content) => fetch(BASE + '/api/documents/' + encodeURIComponent(id) + '/content', {
    method: 'PUT', headers: h, body: JSON.stringify({ schemaVersion: 1, content })
  });
  const commit = (id, message) => fetch(BASE + '/api/documents/' + encodeURIComponent(id) + '/versions', {
    method: 'POST', headers: h, body: JSON.stringify({ message, authorName: '演示用户' })
  });
  await put(docId, demoDocument());
  await commit(docId, '初稿：目标用户与核心场景');
  const second = demoDocument();
  second.nodes.n3.post += '\n\n---\n\n补充：先把邀请流程跑通。';
  await put(docId, second);
  await commit(docId, '补充下一步细节');

  const created = await fetch(BASE + '/api/documents', {
    method: 'POST', headers: h, body: JSON.stringify({ title: '读书笔记' })
  });
  if (created.ok) {
    const body = await created.json();
    const doc2 = body.id || (body.doc && body.doc.id);
    if (doc2) await put(doc2, demoDocument2());
  }
  log('seeded', email, docId);
  return { email, password, docId };
}

let sid = null;
let driver = null;
async function wd(method, pathname, body) {
  const res = await fetch('http://127.0.0.1:' + DRIVER_PORT + pathname, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (json.value && json.value.error) throw new Error(json.value.error + ': ' + json.value.message);
  return json.value;
}

async function startDriver() {
  try { execFileSync('pkill', ['-f', 'safaridriver -p ' + DRIVER_PORT], { stdio: 'ignore' }); } catch {}
  driver = spawn('safaridriver', ['-p', String(DRIVER_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  driver.stdout.on('data', () => {});
  driver.stderr.on('data', () => {});
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch('http://127.0.0.1:' + DRIVER_PORT + '/status')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('safaridriver did not start');
}

async function newSession() {
  const value = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } });
  sid = value.sessionId;
  await wd('POST', '/session/' + sid + '/window/rect', { x: 40, y: 40, width: 1280, height: 820 });
  return value;
}

const exec = (script) => wd('POST', `/session/${sid}/execute/sync`, { script, args: [] });
const goto = (url) => wd('POST', `/session/${sid}/url`, { url });
const shot = async () => Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64');

// Click the first visible element whose text starts with `want`.
function clickText(want) {
  return exec(`(function(){
    var want = ${JSON.stringify(want)};
    var all = document.querySelectorAll('button,.item,.crumb span,.result,.visit-item,.doc-row,.member-row');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!el || el.offsetParent === null) continue;
      if ((el.textContent || '').trim().indexOf(want) === 0) { el.click(); return true; }
    }
    return false;
  })()`);
}

// Click an element by id; returns false when it is missing or hidden.
const clickSel = (id) => exec(`(function(){
  var el = document.getElementById(${JSON.stringify(id)});
  if (!el || el.offsetParent === null) return false;
  el.click(); return true;
})()`);

// ---- capture --------------------------------------------------------------
let capturing = false;
const frames = [];
const marks = {};
function mark(name) { marks[name] = Date.now(); log('mark', name); }

async function captureLoop() {
  while (capturing) {
    const started = Date.now();
    try {
      const buf = await shot();
      const file = path.join(FRAMES, String(frames.length).padStart(5, '0') + '.png');
      fs.writeFileSync(file, buf);
      frames.push({ file, ts: started });
    } catch (e) {
      log('capture stopped:', e.message);
      return;
    }
    const spent = Date.now() - started;
    if (spent < 120) await sleep(120 - spent);
  }
}

// Run a DOM script and report false instead of throwing when the target is absent.
async function tryExec(label, script) {
  try {
    const ok = await exec(script);
    if (ok === false) log('skip (not found):', label);
    return ok;
  } catch (e) {
    log('skip (error):', label, e.message);
    return false;
  }
}

async function waitFor(script, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await exec(script)) return true; } catch {}
    await sleep(150);
  }
  return false;
}

const typeInto = (selector, value) => exec(`(function(){
  var el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  el.focus(); el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);

const pressKey = (k, code) => exec(`(function(){
  // Drop focus first: the search box can keep it after its modal closes, and the
  // app ignores shortcuts while an input is focused.
  try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
  var el = document.body;
  el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, code: ${JSON.stringify(code || k)}, bubbles: true, cancelable: true }));
  return true;
})()`);

// The canvas has no DOM nodes: select a node through the search box, which
// selects and centers it, so the node is then at the canvas centre.
async function selectBySearch(text) {
  await tryExec('open search', 'return window.__mmOpenSearch ? (window.__mmOpenSearch(), true) : false');
  await sleep(250);
  await typeInto('#searchInput', text);
  await sleep(300);
  return tryExec('click first result', `(function(){
    var el = document.querySelector('#searchResults .result');
    if (!el) return false;
    el.click(); return true;
  })()`);
}

const canvasCenter = `(function(){
  var c = document.getElementById('c');
  var r = c.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`;

async function contextMenuAtCenter() {
  return exec(`(function(){
    var c = document.getElementById('c'), r = c.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
    return true;
  })()`);
}

async function clickContains(text) {
  return exec(`(function(){
    var want = ${JSON.stringify(text)};
    var all = document.querySelectorAll('button,.item,.crumb span,.result,.visit-item,.docs-item');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!el || el.offsetParent === null) continue;
      if ((el.textContent || '').indexOf(want) >= 0) { el.click(); return true; }
    }
    return false;
  })()`);
}

async function inlineEdit(text) {
  const open = await waitFor('return !!document.querySelector(".inline-edit")', 3000);
  if (!open) { log('skip (no inline editor):', text); return false; }
  // Type straight into the inline input and confirm there: Safari drops focus on
  // background windows, so relying on document.activeElement is unreliable.
  const ok = await tryExec('type inline', `(function(){
    var el = document.querySelector('.inline-edit');
    if (!el) return false;
    el.value = ${JSON.stringify(text)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(350);
  if (await exec('return !!document.querySelector(".inline-edit")')) {
    log('inline editor still open after', text);
    return false;
  }
  return ok;
}

// ---- the demo storyboard -------------------------------------------------
async function director(creds) {
  await goto(BASE + '/');
  await waitFor('return !!document.getElementById("authEmail") && !document.getElementById("authPage").hidden', 15000);
  await sleep(800);
  await typeInto('#authEmail', creds.email);
  await sleep(250);
  await typeInto('#authPassword', creds.password);
  await sleep(450);
  await tryExec('submit login', 'return document.getElementById("authSubmit").click(), true');
  await waitFor('return !document.getElementById("authPage") || document.getElementById("authPage").hidden', 15000);
  await sleep(1400);
  mark('app');

  await clickSel('fileBtn'); await sleep(400);
  await clickText('我的文档'); await sleep(1200);
  mark('docs');
  // The list holds a second document, so pick the seeded one by exact title.
  await waitFor(`(function(){
    var rows = document.querySelectorAll('#docsList .doc-row');
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i].querySelector('.d-title');
      if (t && (t.textContent || '').trim() === '产品规划') { rows[i].click(); return true; }
    }
    return false;
  })()`, 6000);
  await sleep(1600);

  await selectBySearch('核心场景'); await sleep(900);
  mark('addChild');
  await pressKey('Tab'); await sleep(500);
  await inlineEdit('用户访谈');
  await sleep(700);
  await pressKey('Enter'); await sleep(500);
  await inlineEdit('整理访谈问题');
  await sleep(700);
  mark('addSibling');

  await selectBySearch('下一步'); await sleep(700);
  mark('post');
  await contextMenuAtCenter(); await sleep(500);
  await clickContains('编辑帖子'); await sleep(400);
  await waitFor('return !!document.querySelector("#postEditor .ProseMirror, #postFallback:not([hidden])")', 8000);
  await sleep(1500);
  await clickSel('postClose'); await sleep(600);
  mark('postDone');

  await clickSel('historyBtn'); await sleep(600);
  await waitFor('return !!document.querySelector("#versionsList .versions-item")', 6000);
  mark('versions');
  await sleep(2000);
  mark('diff');
  await tryExec('open diff', `(function(){
    var rows = document.querySelectorAll('#versionsList .versions-item');
    if (!rows.length) return false;
    var btns = rows[0].querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      if ((btns[i].textContent || '').trim() === '对比') { btns[i].click(); return true; }
    }
    return false;
  })()`);
  await sleep(2400);
  await clickSel('diffClose'); await sleep(600);
  await tryExec('close versions', 'return document.getElementById("versionsClose").click(), true');

  await clickSel('displayBtn'); await sleep(500);
  mark('layout');
  await clickContains('平衡图'); await sleep(1500);
  mark('end');
}

// ---- asset build ---------------------------------------------------------
function ffmpegBin() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  try { execFileSync('which', ['ffmpeg'], { stdio: 'pipe' }); return 'ffmpeg'; } catch {}
  const out = execFileSync('python3', ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim();
  if (!out || !fs.existsSync(out)) throw new Error('ffmpeg not found (install ffmpeg, or pip install imageio-ffmpeg)');
  return out;
}

function buildAssets() {
  if (frames.length < 10) throw new Error('too few frames captured: ' + frames.length);
  const ff = ffmpegBin();
  const docsDir = path.join(root, 'docs');
  const imagesDir = path.join(docsDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  const run = (a) => execFileSync(ff, a, { stdio: 'inherit' });

  const list = [];
  for (let i = 0; i < frames.length; i++) {
    const dur = i + 1 < frames.length ? (frames[i + 1].ts - frames[i].ts) / 1000 : 0.4;
    list.push(`file '${frames[i].file}'`, 'duration ' + Math.max(0.05, dur).toFixed(3));
  }
  list.push(`file '${frames[frames.length - 1].file}'`);
  const listFile = path.join(WORK, 'list.txt');
  fs.writeFileSync(listFile, list.join('\n') + '\n');

  // The video is only an intermediate for cutting the GIFs, so keep it in the
  // temp work dir: only docs/images/*.gif are meant to be committed.
  const mp4 = path.join(WORK, 'demo.mp4');
  run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-vsync', 'vfr', '-vf', 'scale=1280:-2:flags=lanczos', '-c:v', 'libx264', '-crf', '22',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
  log('wrote', mp4, (fs.statSync(mp4).size / 1048576).toFixed(1) + 'MB');

  const t0 = frames[0].ts;
  const segs = [
    ['demo-edit', 'addChild', 3.6],
    ['demo-post', 'post', 4.0],
    ['demo-versions', 'versions', 2.8],
    ['demo-diff', 'diff', 3.2]
  ];
  for (const [name, from, len] of segs) {
    if (!marks[from]) { log('skip gif (no mark):', name); continue; }
    const start = Math.max(1, (marks[from] - t0) / 1000 - 0.4);
    const pal = path.join(WORK, name + '.png');
    const gif = path.join(imagesDir, name + '.gif');
    run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-t', String(len), '-i', mp4,
      '-vf', 'fps=12,scale=900:-2:flags=lanczos,palettegen=max_colors=128:stats_mode=diff', pal]);
    run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-t', String(len), '-i', mp4, '-i', pal,
      '-lavfi', 'fps=12,scale=900:-2:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
      '-loop', '0', gif]);
    log('wrote', gif, (fs.statSync(gif).size / 1024).toFixed(0) + 'KB');
  }
}

// ---- main ---------------------------------------------------------------
function cleanup() {
  try { if (sid) execFileSync('curl', ['-s', '-m', '3', '-X', 'DELETE', 'http://127.0.0.1:' + DRIVER_PORT + '/session/' + sid]); } catch {}
  try { if (driver) driver.kill('SIGKILL'); } catch {}
  try { if (server) server.kill('SIGTERM'); } catch {}
  try { if (!keep) fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}

let code = 0;
try {
  await startServer();
  const creds = await seed();
  await startDriver();
  await newSession();
  if (dryRun) {
    await goto(BASE + '/');
    await sleep(2500);
    fs.mkdirSync(WORK, { recursive: true });
    const file = path.join(WORK, 'dry-run.png');
    fs.writeFileSync(file, await shot());
    log('dry run screenshot:', file);
  } else {
    fs.mkdirSync(FRAMES, { recursive: true });
    capturing = true;
    const loop = captureLoop();
    try { await director(creds); } catch (e) { log('director stopped early:', e.message); }
    capturing = false;
    await loop;
    buildAssets();
  }
} catch (e) {
  console.error('[demo] FAILED:', e && e.message ? e.message : e);
  code = 1;
} finally {
  cleanup();
}
process.exit(code);
