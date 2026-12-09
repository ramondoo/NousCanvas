// Local fallbacks for every AI feature.
//
// AI is optional: these functions turn the document into a summary, a Markdown
// report or a mind map using plain rules, so the product keeps working when no
// key is configured or the provider is temporarily unavailable.
import { cleanMindmapText, validDocContent } from '../lib/document-content.js';
import { isReservedKey } from '../lib/util.js';

/** Short plain-text summary used when the provider returns nothing. */
export function localDocSummary(content, title) {
  const nodes = content.nodes;
  const root = nodes[content.rootId];
  let count = 0, posts = 0, maxDepth = 0;
  const postNodes = [];
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 20) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id); count++; maxDepth = Math.max(maxDepth, depth);
    if (String(n.post || '').trim()) { posts++; if (postNodes.length < 3) postNodes.push(n); }
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  const rootText = String((root && root.text) || title || '当前文档').trim() || '当前文档';
  const branches = ((root && root.children) || []).map((id) => nodes[id]).filter(Boolean);
  const lines = [];
  lines.push('《' + rootText + '》');
  lines.push('共 ' + count + ' 个节点、' + posts + ' 条帖子，最大层级 ' + (maxDepth + 1) + ' 层。');
  if (branches.length) {
    lines.push('主要分支：');
    branches.slice(0, 8).forEach((n) => {
      const kids = (n.children || []).length;
      lines.push('• ' + (n.text || '未命名') + (kids ? '（' + kids + ' 个子节点）' : ''));
    });
    if (branches.length > 8) lines.push('• …还有 ' + (branches.length - 8) + ' 个分支');
  } else {
    lines.push('当前只有中心主题，可以继续添加子节点展开内容。');
  }
  if (postNodes.length) {
    lines.push('帖子摘录：');
    postNodes.forEach((n) => lines.push('• ' + (n.text || '节点') + '：' + String(n.post || '').trim().replace(/\s+/g, ' ').slice(0, 80)));
  }
  return lines.join('\n');
}

/** `A › B › C` path from the root to a node. */
function nodePathText(nodes, nodeId) {
  const parts = [];
  let cur = nodes[nodeId], guard = 0;
  while (cur && guard++ < 200) {
    parts.unshift(String(cur.text || '').trim() || '未命名');
    cur = cur.parentId ? nodes[cur.parentId] : null;
  }
  return parts.join(' › ') || '未命名';
}

function nodeTags(node) {
  const raw = node && (node.tags != null ? node.tags : node.labels);
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function nodeExtras(node) {
  const base = new Set(['id', 'parentId', 'text', 'children', 'refs', 'collapsed', 'post', 'tags', 'labels']);
  const out = [];
  for (const key of Object.keys(node || {})) {
    if (base.has(key) || node[key] == null || node[key] === '') continue;
    out.push('- ' + key + '：' + (typeof node[key] === 'string' ? node[key] : JSON.stringify(node[key])));
  }
  return out;
}

/** Expand the whole graph (structure, posts, tags, refs) into Markdown. */
export function buildDocumentText(content, title) {
  const nodes = content.nodes;
  const root = nodes[content.rootId];
  const rootText = String((root && root.text) || title || '当前文档').trim() || '当前文档';
  const ids = Object.keys(nodes);
  let posts = 0;
  for (const id of ids) if (String(nodes[id].post || '').trim()) posts++;
  const lines = ['# ' + rootText, '', '> 节点 ' + ids.length + ' 个 · 帖子 ' + posts + ' 条'];
  lines.push('', '## 结构总览', '');
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 30) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id);
    lines.push('  '.repeat(depth) + '- ' + (String(n.text || '').trim() || '未命名'));
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  for (const id of ids) if (!seen.has(id)) {
    lines.push('- ' + (String(nodes[id].text || '').trim() || '未命名') + '（未连接到根节点）');
  }
  lines.push('', '## 节点详情', '');
  ids.forEach((id, index) => {
    const n = nodes[id];
    if (!n) return;
    lines.push('### ' + (index + 1) + '. ' + (String(n.text || '').trim() || '未命名'));
    lines.push('- 路径：' + nodePathText(nodes, id));
    if (n.parentId && nodes[n.parentId]) lines.push('- 父节点：' + (nodes[n.parentId].text || nodes[n.parentId].id));
    const refs = Array.isArray(n.refs) ? n.refs.map((refId) => nodes[refId]).filter(Boolean) : [];
    if (refs.length) lines.push('- 引用：' + refs.map((r) => String(r.text || r.id)).join('、'));
    const tags = nodeTags(n);
    if (tags.length) lines.push('- 标签：' + tags.join('、'));
    lines.push(...nodeExtras(n));
    const post = String(n.post || '').trim();
    if (post) {
      lines.push('- 帖子：');
      post.split('\n').forEach((line) => lines.push('  > ' + line));
    }
    lines.push('');
  });
  lines.push('## 引用关系', '');
  let refCount = 0;
  for (const id of ids) {
    const n = nodes[id];
    for (const refId of (Array.isArray(n.refs) ? n.refs : [])) {
      if (!nodes[refId]) continue;
      refCount++;
      lines.push('- ' + (n.text || n.id) + ' → ' + (nodes[refId].text || refId));
    }
  }
  if (!refCount) lines.push('- 暂无引用');
  return lines.join('\n');
}

/** Local report: the full document text plus the user's focus, if any. */
export function localDocReport(content, title, instruction) {
  const text = buildDocumentText(content, title);
  if (!instruction) return text;
  return text + '\n\n## 本次关注\n\n' + String(instruction).slice(0, 1000);
}

/** A compact outline (depth <= 5) for the summary prompt. */
export function outlineForAI(content) {
  const nodes = content.nodes;
  const lines = [];
  const seen = new Set();
  function walk(id, depth) {
    if (!id || seen.has(id) || depth > 5 || lines.length > 180) return;
    const n = nodes[id];
    if (!n) return;
    seen.add(id);
    lines.push('  '.repeat(depth) + '- ' + String(n.text || '').replace(/\s+/g, ' ').slice(0, 100));
    for (const childId of (n.children || [])) walk(childId, depth + 1);
  }
  walk(content.rootId, 0);
  return lines.join('\n').slice(0, 14000);
}

/** Extract the first JSON object from a model answer. */
export function parseAITree(text) {
  const s = String(text || '');
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const tree = JSON.parse(s.slice(start, end + 1));
    if (!tree || typeof tree !== 'object') return null;
    if (!tree.title && !Array.isArray(tree.children)) return null;
    return tree;
  } catch {
    return null;
  }
}

/**
 * Sanitise a document produced by the model: safe ids, valid parent/children
 * links, no cycles. Unreachable nodes are dropped rather than trusted.
 */
export function normalizeAIDoc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw.document || raw.content || raw;
  if (!validDocContent(d)) return null;
  const src = d.nodes;
  const nodes = {};
  const baseKeys = new Set(['id', 'parentId', 'text', 'children', 'refs', 'collapsed', 'post']);
  for (const key of Object.keys(src)) {
    const n = src[key];
    if (!n || typeof n !== 'object') continue;
    const id = String(n.id || key);
    // Never let an AI answer (which is ultimately prompt-influenced) define a
    // node id or metadata key that shadows object internals.
    if (isReservedKey(id) || id.length > 200) continue;
    nodes[id] = {
      id,
      parentId: n.parentId == null ? null : String(n.parentId),
      text: String(n.text == null ? '' : n.text).slice(0, 120),
      children: Array.isArray(n.children) ? n.children.map(String).filter((x) => x !== id) : [],
      refs: Array.isArray(n.refs) ? n.refs.map(String).filter((x) => x !== id) : [],
      collapsed: !!n.collapsed,
      post: String(n.post == null ? '' : n.post)
    };
    // Keep tags and future node metadata when an AI edit returns them.
    for (const extraKey of Object.keys(n)) {
      if (!baseKeys.has(extraKey) && !isReservedKey(extraKey)) nodes[id][extraKey] = n[extraKey];
    }
  }
  const rootId = String(d.rootId);
  if (!nodes[rootId]) return null;
  for (const id of Object.keys(nodes)) {
    nodes[id].children = nodes[id].children.filter((childId) => !!nodes[childId] && childId !== id);
    nodes[id].refs = nodes[id].refs.filter((refId) => !!nodes[refId] && refId !== id);
    if (nodes[id].parentId && !nodes[nodes[id].parentId]) nodes[id].parentId = null;
  }
  // Drop cycles in parent/children links; references are intentionally allowed
  // to form a DAG and are not traversed here.
  const seen = new Set();
  function visit(id, stack) {
    if (!nodes[id] || seen.has(id) || stack.has(id)) return;
    seen.add(id);
    stack.add(id);
    for (const childId of nodes[id].children) visit(childId, stack);
    stack.delete(id);
  }
  visit(rootId, new Set());
  for (const id of Object.keys(nodes)) {
    if (!seen.has(id)) continue;
    nodes[id].children = nodes[id].children.filter((childId) => seen.has(childId));
  }
  return { rootId, nodes };
}

/** Convert a `{ title, children }` tree into a flat document (max 400 nodes). */
export function mindmapDocFromTree(title, tree) {
  const rootTitle = String(title || (tree && tree.title) || 'AI 思维图').trim().slice(0, 120) || 'AI 思维图';
  const nodes = {};
  let seq = 0;
  function add(parentId, text) {
    if (seq >= 400) return null;
    const id = parentId ? 'n' + (++seq) : 'root';
    nodes[id] = { id, parentId: parentId || null, text: String(text || '').trim().slice(0, 120) || '（空）', children: [], refs: [], collapsed: false, post: '' };
    if (parentId && nodes[parentId]) nodes[parentId].children.push(id);
    return id;
  }
  const rootId = add(null, rootTitle);
  function walk(items, parentId, depth) {
    if (!Array.isArray(items) || depth > 8) return;
    for (const item of items) {
      if (seq >= 400) return;
      if (!item) continue;
      const text = typeof item === 'string' ? item : item.text;
      if (!text) continue;
      const id = add(parentId, text);
      if (id && item && Array.isArray(item.children)) walk(item.children, id, depth + 1);
    }
  }
  if (tree && Array.isArray(tree.children)) walk(tree.children, rootId, 1);
  return { rootId, nodes };
}

/**
 * Rule-based "text to mind map": headings and bullets become levels, the first
 * line becomes the root, and a single paragraph is split into sentences.
 */
export function localMindmap(text) {
  const original = String(text || '').trim().slice(0, 20000);
  let lines = original.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => s.trim());
  let rootTitle = '文字整理';
  const firstHeading = lines.length ? /^#{1,6}\s+(.+)$/.exec(lines[0]) : null;
  if (firstHeading) {
    rootTitle = cleanMindmapText(firstHeading[1]) || rootTitle;
    lines.shift();
  } else if (lines.length > 1 && !/^([-*+]|\d+[.)])\s+/.test(lines[0])) {
    rootTitle = cleanMindmapText(lines.shift()) || rootTitle;
  }
  const tree = { title: rootTitle, children: [] };
  const stack = [{ level: 0, node: tree }];
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const bullet = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    let level, value;
    if (heading) { level = heading[1].length; value = heading[2]; }
    else if (bullet) { level = 2 + Math.floor(bullet[1].length / 2); value = bullet[3]; }
    else { level = 1; value = line; }
    value = cleanMindmapText(value);
    if (!value) continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const node = { text: value, children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
  }
  if (!tree.children.length) {
    const parts = original.split(/[。！？!?；;\n]+/).map(cleanMindmapText).filter(Boolean);
    const list = (parts.length ? parts : [rootTitle]).slice(0, 40);
    tree.children = list.map((t) => ({ text: t, children: [] }));
  }
  return { title: rootTitle, content: mindmapDocFromTree(rootTitle, tree), source: 'local' };
}
