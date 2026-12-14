// Smoke: node-level HTTP API (add / patch / move / delete) on a real server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 9411 + Math.floor(Math.random() * 20);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-nodes-'));
const base = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: Object.assign({}, process.env, {
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    AI_DISABLED: '1',
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '0',
    // Ignore the developer's config/env so a real SMTP/AI config cannot leak in.
    NOUSCANVAS_CONFIG_FILE: path.join(os.tmpdir(), 'nouscanvas-nodes-smoke-no-config.env')
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });

async function healthy() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server not healthy');
}

function client() {
  const jar = new Map();
  async function req(p, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (jar.size) headers.Cookie = Array.from(jar, ([k, v]) => k + '=' + v).join('; ');
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + p, Object.assign({ redirect: 'manual' }, opts, { headers }));
    const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
    for (const line of set) {
      if (!line) continue;
      const pair = line.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  }
  return { req };
}

function deltaHas(list, id) {
  return Array.isArray(list) && list.includes(id);
}

let ok = false, out = {};
try {
  await healthy();
  const anon = client();
  const a = client();
  const b = client();

  // Unauthenticated access is rejected before anything else.
  const noAuth = await anon.req('/api/documents/x/nodes', {
    method: 'POST', body: JSON.stringify({ parentId: 'root', text: 'x' })
  });

  const tag = Date.now();
  const regA = await a.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'na' + tag + '@example.com', username: 'na' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const created = await a.req('/api/documents', { method: 'POST', body: JSON.stringify({ title: 'Nodes API' }) });
  const docId = created.body.document.id;
  const nodesPath = '/api/documents/' + docId + '/nodes';
  const contentOf = async () => (await a.req('/api/documents/' + docId + '/content')).body;
  const c0 = await contentOf();
  const rootId = c0.content.rootId;

  // Add: auto id, defaults filled; then a second node with custom id, index 0,
  // tags string (normalised), post and collapsed.
  const add1 = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'Alpha' }) });
  const alphaId = add1.body.node && add1.body.node.id;
  const add2 = await a.req(nodesPath, {
    method: 'POST',
    body: JSON.stringify({ parentId: rootId, id: 'custom_b', text: 'Beta', tags: 'x, y, x', post: 'hello', collapsed: true, index: 0 })
  });
  const c1 = await contentOf();
  const doc1 = c1.content;

  const addChild = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: alphaId, id: 'c1', text: 'Child' }) });
  const addGrand = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: 'c1', id: 'd1', text: 'Grand' }) });

  // Validation errors.
  const eParent = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: 'missing', text: 'x' }) });
  const eText = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId }) });
  const eField = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'x', color: 'red' }) });
  const eRefs = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'x', refs: ['nope'] }) });
  const eDup = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'x', id: 'custom_b' }) });
  const eIndex = await a.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'x', index: 99 }) });

  // Patch fields.
  const patch = await a.req(nodesPath + '/custom_b', {
    method: 'PATCH',
    body: JSON.stringify({ text: 'Beta 2', post: 'p2', tags: ['z'], collapsed: false })
  });

  // Move c1 (with d1) under custom_b at index 0, then reject cycles.
  const move = await a.req(nodesPath + '/c1', { method: 'PATCH', body: JSON.stringify({ parentId: 'custom_b', index: 0 }) });
  const moveCycle = await a.req(nodesPath + '/custom_b', { method: 'PATCH', body: JSON.stringify({ parentId: 'c1' }) });
  const moveSelf = await a.req(nodesPath + '/custom_b', { method: 'PATCH', body: JSON.stringify({ parentId: 'custom_b' }) });
  const afterMove = await contentOf();

  // Refs: valid + dedupe, self, cycle, unknown; then a ref we can watch get
  // cleaned when its target subtree is deleted.
  const refOk = await a.req(nodesPath + '/' + alphaId, { method: 'PATCH', body: JSON.stringify({ refs: ['custom_b', 'custom_b'] }) });
  const refSelf = await a.req(nodesPath + '/' + alphaId, { method: 'PATCH', body: JSON.stringify({ refs: [alphaId] }) });
  const refCycle = await a.req(nodesPath + '/c1', { method: 'PATCH', body: JSON.stringify({ refs: [rootId] }) });
  const refUnknown = await a.req(nodesPath + '/' + alphaId, { method: 'PATCH', body: JSON.stringify({ refs: ['nope'] }) });
  const refOnB = await a.req(nodesPath + '/custom_b', { method: 'PATCH', body: JSON.stringify({ refs: ['d1'] }) });

  // Root protections and root rename (also updates the document list title).
  const rootMove = await a.req(nodesPath + '/' + rootId, { method: 'PATCH', body: JSON.stringify({ parentId: alphaId }) });
  const rootDelete = await a.req(nodesPath + '/' + rootId, { method: 'DELETE' });
  const rootRename = await a.req(nodesPath + '/' + rootId, { method: 'PATCH', body: JSON.stringify({ text: 'Renamed Root' }) });
  const listAfterRename = await a.req('/api/documents');

  // Delete subtree: removes c1 + d1, drops custom_b's ref to d1.
  const del = await a.req(nodesPath + '/c1', { method: 'DELETE' });
  const afterDelete = await contentOf();
  const delAgain = await a.req(nodesPath + '/c1', { method: 'DELETE' });
  const patchMissing = await a.req(nodesPath + '/nope', { method: 'PATCH', body: JSON.stringify({ text: 'x' }) });

  // Another account has no access to this document.
  const regB = await b.req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'nb' + tag + '@example.com', username: 'nb' + tag, password: 'password123', passwordConfirm: 'password123' })
  });
  const bPatch = await b.req(nodesPath + '/' + alphaId, { method: 'PATCH', body: JSON.stringify({ text: 'hijack' }) });
  const bAdd = await b.req(nodesPath, { method: 'POST', body: JSON.stringify({ parentId: rootId, text: 'hijack' }) });

  out = {
    noAuth401: noAuth.status === 401,
    registered: regA.status === 200 && regB.status === 200 && !!docId,
    addStatus: add1.status === 201 && add2.status === 201 && addChild.status === 201 && addGrand.status === 201,
    addDefaults: !!add1.body.node && add1.body.node.parentId === rootId &&
      Array.isArray(add1.body.node.children) && add1.body.node.children.length === 0 &&
      Array.isArray(add1.body.node.refs) && add1.body.node.tags.length === 0 &&
      add1.body.node.post === '' && add1.body.node.collapsed === false,
    addCustom: !!add2.body.node && add2.body.node.id === 'custom_b' &&
      JSON.stringify(add2.body.node.tags) === JSON.stringify(['x', 'y']) &&
      add2.body.node.post === 'hello' && add2.body.node.collapsed === true,
    stored: !!(doc1.nodes[alphaId] && doc1.nodes.custom_b) &&
      doc1.nodes[rootId].children[0] === 'custom_b' && doc1.nodes[rootId].children[1] === alphaId,
    validation: eParent.status === 404 && eParent.body.code === 'parent_not_found' &&
      eText.status === 400 && eText.body.code === 'invalid_text' &&
      eField.status === 400 && eField.body.code === 'unknown_field' &&
      eRefs.status === 400 && eRefs.body.code === 'invalid_refs' &&
      eDup.status === 409 && eDup.body.code === 'duplicate_id' &&
      eIndex.status === 400 && eIndex.body.code === 'invalid_index',
    patch: patch.status === 200 && patch.body.node.text === 'Beta 2' &&
      patch.body.node.post === 'p2' && JSON.stringify(patch.body.node.tags) === JSON.stringify(['z']) &&
      patch.body.node.collapsed === false &&
      typeof patch.body.revision === 'number' && patch.body.revision > c1.revision,
    move: move.status === 200 && afterMove.content.nodes.c1.parentId === 'custom_b' &&
      afterMove.content.nodes.custom_b.children[0] === 'c1' &&
      !afterMove.content.nodes[alphaId].children.includes('c1'),
    cycles: moveCycle.status === 400 && moveCycle.body.code === 'cycle' &&
      moveSelf.status === 400 && moveSelf.body.code === 'cycle',
    refs: refOk.status === 200 && JSON.stringify(refOk.body.node.refs) === JSON.stringify(['custom_b']) &&
      refOnB.status === 200 &&
      refSelf.status === 400 && refSelf.body.code === 'invalid_refs' &&
      refCycle.status === 400 && refCycle.body.code === 'ref_cycle' &&
      refUnknown.status === 400 && refUnknown.body.code === 'invalid_refs',
    rootProtected: rootMove.status === 409 && rootMove.body.code === 'root_immovable' &&
      rootDelete.status === 409 && rootDelete.body.code === 'root_not_deletable' &&
      rootRename.status === 200 && rootRename.body.node.text === 'Renamed Root' &&
      (listAfterRename.body.documents || []).some((d) => d.id === docId && d.title === 'Renamed Root'),
    delete: del.status === 200 &&
      deltaHas(del.body.deleted, 'c1') && deltaHas(del.body.deleted, 'd1') &&
      !afterDelete.content.nodes.c1 && !afterDelete.content.nodes.d1 &&
      !afterDelete.content.nodes.custom_b.children.includes('c1') &&
      !afterDelete.content.nodes.custom_b.refs.includes('d1') &&
      delAgain.status === 404 && delAgain.body.code === 'node_not_found' &&
      patchMissing.status === 404 && patchMissing.body.code === 'node_not_found',
    permissions: bPatch.status === 403 && bAdd.status === 403
  };
  ok = Object.values(out).every(Boolean);
  if (!ok) console.error('FAIL details', JSON.stringify(out, null, 2));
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

