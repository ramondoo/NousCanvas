// Shared Yjs document projection used by the browser bundle and the server.
// The Yjs constructor is passed in so this module has no node_modules coupling.
//
// Schema:
//   meta:  Y.Map { rootId }
//   nodes: Y.Map<nodeId, Y.Map { id, parentId, text:Y.Text, post:Y.Text,
//                               tags:Y.Array<string>, children:Y.Array<string>,
//                               refs:Y.Array<string>, collapsed }>

// Tags are a plain list of short labels. Trim, drop empties and remove
// case-insensitive duplicates so a node never shows the same tag twice.
export function normalizeTagArray(raw) {
  const out = [];
  const seen = new Set();
  if (raw == null) return out;
  const list = Array.isArray(raw) ? raw : String(raw).split(/[,，]/);
  for (const item of list) {
    const tag = String(item == null ? '' : item).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export function createYDoc(Y, content) {
  const ydoc = new Y.Doc();
  if (content) hydrateYDoc(Y, ydoc, content);
  return ydoc;
}

export function hydrateYDoc(Y, ydoc, content) {
  const meta = ydoc.getMap('meta');
  const nodesMap = ydoc.getMap('nodes');
  ydoc.transact(() => {
    meta.set('rootId', content && content.rootId ? String(content.rootId) : null);
    const nodes = (content && content.nodes) || {};
    for (const id of Object.keys(nodes)) {
      const n = nodes[id] || {};
      const m = new Y.Map();
      m.set('id', id);
      m.set('parentId', n.parentId == null ? null : String(n.parentId));
      m.set('collapsed', !!n.collapsed);
      const text = new Y.Text();
      if (n.text) text.insert(0, String(n.text));
      m.set('text', text);
      const post = new Y.Text();
      if (n.post) post.insert(0, String(n.post));
      m.set('post', post);
      const tags = new Y.Array();
      const tagValues = normalizeTagArray(n.tags);
      if (tagValues.length) tags.insert(0, tagValues);
      m.set('tags', tags);
      const children = new Y.Array();
      if (Array.isArray(n.children) && n.children.length) children.insert(0, n.children.map(String));
      m.set('children', children);
      const refs = new Y.Array();
      if (Array.isArray(n.refs) && n.refs.length) refs.insert(0, n.refs.map(String));
      m.set('refs', refs);
      nodesMap.set(id, m);
    }
  }, 'init');
}

export function projectYDoc(ydoc) {
  const meta = ydoc.getMap('meta');
  const nodesMap = ydoc.getMap('nodes');
  // Null-prototype map: a node id such as "__proto__" then stays a plain entry
  // instead of rewriting the projection object's prototype.
  const nodes = Object.create(null);
  nodesMap.forEach((m, id) => {
    if (!m || typeof m.get !== 'function') return;
    const text = m.get('text');
    const post = m.get('post');
    const tags = m.get('tags');
    const children = m.get('children');
    const refs = m.get('refs');
    nodes[id] = {
      id,
      parentId: m.get('parentId') == null ? null : m.get('parentId'),
      text: text && typeof text.toString === 'function' ? text.toString() : '',
      post: post && typeof post.toString === 'function' ? post.toString() : '',
      tags: tags && typeof tags.toArray === 'function' ? normalizeTagArray(tags.toArray()) : [],
      children: children && typeof children.toArray === 'function' ? children.toArray() : [],
      refs: refs && typeof refs.toArray === 'function' ? refs.toArray() : [],
      collapsed: !!m.get('collapsed')
    };
  });
  return { rootId: meta.get('rootId') || null, nodes };
}

export function applyTextToYText(ytext, value) {
  const next = String(value == null ? '' : value);
  const old = ytext.toString();
  if (old === next) return;
  let start = 0;
  const max = Math.min(old.length, next.length);
  while (start < max && old.charCodeAt(start) === next.charCodeAt(start)) start++;
  let oldEnd = old.length, newEnd = next.length;
  while (oldEnd > start && newEnd > start && old.charCodeAt(oldEnd - 1) === next.charCodeAt(newEnd - 1)) {
    oldEnd--; newEnd--;
  }
  if (oldEnd > start) ytext.delete(start, oldEnd - start);
  if (newEnd > start) ytext.insert(start, next.slice(start, newEnd));
}

function lcsStable(a, b) {
  const n = a.length, m = b.length;
  const dp = [];
  for (let i = 0; i <= n; i++) dp[i] = new Int32Array(m + 1);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const stable = {};
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { stable[a[i]] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return stable;
}

export function applyStringArray(Y, yarray, values) {
  const next = (values || []).map(String);
  const old = yarray.toArray().map(String);
  if (old.length === next.length && old.every((v, i) => v === next[i])) return;
  const stable = lcsStable(old, next);
  for (let i = old.length - 1; i >= 0; i--) {
    if (!stable[old[i]]) yarray.delete(i, 1);
  }
  let cursor = 0;
  for (let i = 0; i < next.length; i++) {
    const id = next[i];
    if (stable[id]) {
      const idx = yarray.toArray().indexOf(id);
      if (idx >= 0) { cursor = idx + 1; continue; }
    }
    yarray.insert(cursor, [id]);
    cursor++;
  }
}


export function syncDocToY(Y, ydoc, doc, origin) {
  if (!doc || !doc.nodes) return;
  const meta = ydoc.getMap('meta');
  const nodesMap = ydoc.getMap('nodes');
  ydoc.transact(() => {
    const rootId = doc.rootId == null ? null : String(doc.rootId);
    if (meta.get('rootId') !== rootId) meta.set('rootId', rootId);
    const target = doc.nodes || {};
    const stale = [];
    nodesMap.forEach((_, id) => { if (!target[id]) stale.push(id); });
    for (const id of stale) nodesMap.delete(id);
    for (const id of Object.keys(target)) {
      const n = target[id] || {};
      let m = nodesMap.get(id);
      if (!m || typeof m.get !== 'function') {
        m = new Y.Map();
        m.set('id', id);
        m.set('parentId', null);
        m.set('collapsed', false);
        m.set('text', new Y.Text());
        m.set('post', new Y.Text());
        m.set('tags', new Y.Array());
        m.set('children', new Y.Array());
        m.set('refs', new Y.Array());
        nodesMap.set(id, m);
      }
      const parentId = n.parentId == null ? null : String(n.parentId);
      if (m.get('parentId') !== parentId) m.set('parentId', parentId);
      if (!!m.get('collapsed') !== !!n.collapsed) m.set('collapsed', !!n.collapsed);
      let text = m.get('text');
      if (!text || typeof text.toString !== 'function') { text = new Y.Text(); m.set('text', text); }
      applyTextToYText(text, n.text == null ? '' : n.text);
      let post = m.get('post');
      if (!post || typeof post.toString !== 'function') { post = new Y.Text(); m.set('post', post); }
      applyTextToYText(post, n.post == null ? '' : n.post);
      let tags = m.get('tags');
      if (!tags || typeof tags.toArray !== 'function') { tags = new Y.Array(); m.set('tags', tags); }
      applyStringArray(Y, tags, normalizeTagArray(n.tags));
      let children = m.get('children');
      if (!children || typeof children.toArray !== 'function') { children = new Y.Array(); m.set('children', children); }
      applyStringArray(Y, children, n.children || []);
      let refs = m.get('refs');
      if (!refs || typeof refs.toArray !== 'function') { refs = new Y.Array(); m.set('refs', refs); }
      applyStringArray(Y, refs, n.refs || []);
    }
  }, origin || 'local');
}

export function toBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== 'undefined' && Buffer.from) return Buffer.from(arr).toString('base64');
  let s = '';
  for (let i = 0; i < arr.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromBase64(text) {
  if (typeof Buffer !== 'undefined' && Buffer.from) return new Uint8Array(Buffer.from(String(text), 'base64'));
  const bin = atob(String(text));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
