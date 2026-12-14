// Pure map operations on the portable document projection `{ rootId, nodes }`.
//
// Invariants kept here (mirrors web/core.js):
//   - `node.children` owns its children: every child's `parentId === node.id`.
//   - `node.refs` are reference edges (a DAG); they never reparent a node.
//   - A node is reachable via children + refs; both are walked for cycle checks.
//   - The root node cannot be moved or deleted.
//
// Nothing in this module touches the database, Yjs or HTTP, so the rules can be
// reused by importers or future batch APIs and tested in isolation.
import { normalizeTagArray } from '../../../shared/yjs-model.js';
import { isReservedKey, newId } from './util.js';

export const MAX_NODE_TEXT = 5000;
export const MAX_NODE_POST = 200000;
export const MAX_TAG_LENGTH = 120;
export const MAX_TAGS_PER_NODE = 100;
export const MAX_REFS_PER_NODE = 1000;
const MAX_ID_LENGTH = 200;

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (code, error) => ({ ok: false, code, error });

/** Deep copy of a document projection (JSON is the wire format everywhere). */
export function cloneContent(content) {
  return JSON.parse(JSON.stringify(content));
}

/** A safe node id: non-empty, bounded, no whitespace/control chars, not reserved. */
export function validNodeId(id) {
  if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH) return false;
  if (isReservedKey(id)) return false;
  return !/[\s\u0000-\u001f]/.test(id);
}

/** Reachability over children + refs. `ignoreRefsOf` skips one node's ref edges. */
function reachable(content, fromId, toId, ignoreRefsOf) {
  const seen = new Set();
  const stack = [fromId];
  while (stack.length) {
    const id = stack.pop();
    if (id === toId) return true;
    if (seen.has(id) || !has(content.nodes, id)) continue;
    seen.add(id);
    const node = content.nodes[id];
    if (!isObject(node)) continue;
    if (Array.isArray(node.children)) for (const child of node.children) stack.push(String(child));
    if (id !== ignoreRefsOf && Array.isArray(node.refs)) for (const ref of node.refs) stack.push(String(ref));
  }
  return false;
}

function normalizeText(raw, required) {
  if (typeof raw !== 'string') return fail('invalid_text', 'text must be a string');
  if (raw.length > MAX_NODE_TEXT) return fail('invalid_text', 'text is too long (max ' + MAX_NODE_TEXT + ' chars)');
  if (required && !raw.trim()) return fail('invalid_text', 'text required');
  return { ok: true, value: raw };
}

function normalizePost(raw) {
  if (raw == null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return fail('invalid_post', 'post must be a string');
  if (raw.length > MAX_NODE_POST) return fail('invalid_post', 'post is too long (max ' + MAX_NODE_POST + ' chars)');
  return { ok: true, value: raw };
}

function normalizeTags(raw) {
  if (raw != null && !Array.isArray(raw) && typeof raw !== 'string') {
    return fail('invalid_tags', 'tags must be an array of strings or a comma separated string');
  }
  const list = normalizeTagArray(raw);
  if (list.length > MAX_TAGS_PER_NODE) return fail('invalid_tags', 'too many tags (max ' + MAX_TAGS_PER_NODE + ')');
  for (const tag of list) {
    if (tag.length > MAX_TAG_LENGTH) return fail('invalid_tags', 'tag is too long (max ' + MAX_TAG_LENGTH + ' chars)');
  }
  return { ok: true, value: list };
}

function normalizeCollapsed(raw) {
  if (typeof raw !== 'boolean') return fail('invalid_collapsed', 'collapsed must be a boolean');
  return { ok: true, value: raw };
}

// Validate a full replacement of `nodeId`'s refs. The cycle check runs on the
// graph with the node's own old refs removed, because they are being replaced.
function normalizeRefs(content, nodeId, raw) {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail('invalid_refs', 'refs must be an array of node ids');
  if (raw.length > MAX_REFS_PER_NODE) return fail('invalid_refs', 'too many refs (max ' + MAX_REFS_PER_NODE + ')');
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string' || !validNodeId(item)) return fail('invalid_refs', 'invalid ref id');
    if (item === nodeId) return fail('invalid_refs', 'a node cannot reference itself');
    if (!has(content.nodes, item)) return fail('invalid_refs', 'ref target not found: ' + item);
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  for (const target of out) {
    if (reachable(content, target, nodeId, nodeId)) return fail('ref_cycle', 'ref would create a cycle');
  }
  return { ok: true, value: out };
}

const ADD_FIELDS = new Set(['parentId', 'text', 'post', 'tags', 'refs', 'collapsed', 'index', 'id']);
const PATCH_FIELDS = new Set(['text', 'post', 'tags', 'refs', 'collapsed', 'parentId', 'index']);

function rejectUnknown(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return fail('unknown_field', 'unknown field: ' + key);
  }
  return null;
}

/**
 * Append a new child under `parentId`. Mutates `content` and returns
 * `{ ok: true, node }` or `{ ok: false, code, error }` without partial writes
 * on validation failures (callers pass a working copy; see services/nodes.js).
 */
export function addNode(content, input) {
  if (!isObject(content) || !isObject(content.nodes)) return fail('invalid_document', 'document is invalid');
  if (!isObject(input)) return fail('invalid_body', 'request body must be a JSON object');
  const unknown = rejectUnknown(input, ADD_FIELDS);
  if (unknown) return unknown;

  if (!validNodeId(input.parentId)) return fail('invalid_parent', 'valid parentId required');
  const parentId = input.parentId;
  if (!has(content.nodes, parentId) || !isObject(content.nodes[parentId])) {
    return fail('parent_not_found', 'parent node not found');
  }
  const parent = content.nodes[parentId];

  let id;
  if (input.id !== undefined) {
    if (!validNodeId(input.id)) return fail('invalid_id', 'invalid node id');
    if (has(content.nodes, input.id)) return fail('duplicate_id', 'node id already exists');
    id = input.id;
  } else {
    do { id = newId('n_'); } while (has(content.nodes, id));
  }

  const text = normalizeText(input.text, true);
  if (!text.ok) return text;
  const post = normalizePost(input.post);
  if (!post.ok) return post;
  const tags = normalizeTags(input.tags);
  if (!tags.ok) return tags;
  let collapsed = false;
  if (input.collapsed !== undefined) {
    const c = normalizeCollapsed(input.collapsed);
    if (!c.ok) return c;
    collapsed = c.value;
  }
  let refs = [];
  if (input.refs !== undefined) {
    const r = normalizeRefs(content, id, input.refs);
    if (!r.ok) return r;
    refs = r.value;
  }

  const siblings = Array.isArray(parent.children) ? parent.children : [];
  let index = siblings.length;
  if (input.index !== undefined) {
    if (!Number.isInteger(input.index) || input.index < 0 || input.index > siblings.length) {
      return fail('invalid_index', 'index must be an integer between 0 and ' + siblings.length);
    }
    index = input.index;
  }

  const node = { id, parentId, text: text.value, post: post.value, tags: tags.value, children: [], refs, collapsed };
  siblings.splice(index, 0, id);
  parent.children = siblings;
  content.nodes[id] = node;
  return { ok: true, node };
}

/**
 * Update fields and/or move a node. `parentId` + `index` move the node in the
 * ownership tree; `index` alone reorders it among its current siblings. All
 * validation completes before any mutation is applied.
 */
export function updateNode(content, nodeId, patch) {
  if (!isObject(content) || !isObject(content.nodes)) return fail('invalid_document', 'document is invalid');
  if (!validNodeId(nodeId)) return fail('invalid_id', 'invalid node id');
  if (!has(content.nodes, nodeId) || !isObject(content.nodes[nodeId])) return fail('node_not_found', 'node not found');
  const node = content.nodes[nodeId];
  if (!isObject(patch)) return fail('invalid_body', 'request body must be a JSON object');
  const unknown = rejectUnknown(patch, PATCH_FIELDS);
  if (unknown) return unknown;
  if (!Object.keys(patch).length) return fail('invalid_body', 'at least one field is required');

  const updates = {};
  if (patch.text !== undefined) {
    const t = normalizeText(patch.text, false);
    if (!t.ok) return t;
    updates.text = t.value;
  }
  if (patch.post !== undefined) {
    const p = normalizePost(patch.post);
    if (!p.ok) return p;
    updates.post = p.value;
  }
  if (patch.tags !== undefined) {
    const t = normalizeTags(patch.tags);
    if (!t.ok) return t;
    updates.tags = t.value;
  }
  if (patch.collapsed !== undefined) {
    const c = normalizeCollapsed(patch.collapsed);
    if (!c.ok) return c;
    updates.collapsed = c.value;
  }
  if (patch.refs !== undefined) {
    const r = normalizeRefs(content, nodeId, patch.refs);
    if (!r.ok) return r;
    updates.refs = r.value;
  }

  let movePlan = null;
  if (patch.parentId !== undefined || patch.index !== undefined) {
    let targetParentId = node.parentId == null ? null : String(node.parentId);
    if (patch.parentId !== undefined) {
      if (nodeId === content.rootId) return fail('root_immovable', 'root node cannot be moved');
      if (!validNodeId(patch.parentId)) return fail('invalid_parent', 'valid parentId required');
      if (!has(content.nodes, patch.parentId) || !isObject(content.nodes[patch.parentId])) {
        return fail('parent_not_found', 'parent node not found');
      }
      // Moving under itself or anything reachable from it would create a cycle.
      if (patch.parentId === nodeId || reachable(content, nodeId, patch.parentId)) {
        return fail('cycle', 'cannot move a node under itself or its descendant');
      }
      targetParentId = patch.parentId;
    }
    const newParent = targetParentId && has(content.nodes, targetParentId) ? content.nodes[targetParentId] : null;
    if (!isObject(newParent)) return fail('parent_not_found', 'parent node not found');
    const rest = (Array.isArray(newParent.children) ? newParent.children : []).filter((id) => String(id) !== nodeId);
    let index = rest.length;
    if (patch.index !== undefined) {
      if (!Number.isInteger(patch.index) || patch.index < 0 || patch.index > rest.length) {
        return fail('invalid_index', 'index must be an integer between 0 and ' + rest.length);
      }
      index = patch.index;
    }
    movePlan = { targetParentId, newParent, rest, index };
  }

  Object.assign(node, updates);
  if (movePlan) {
    const oldParent = node.parentId != null && has(content.nodes, String(node.parentId))
      ? content.nodes[String(node.parentId)] : null;
    if (isObject(oldParent) && Array.isArray(oldParent.children)) {
      const at = oldParent.children.indexOf(nodeId);
      if (at >= 0) oldParent.children.splice(at, 1);
    }
    movePlan.rest.splice(movePlan.index, 0, nodeId);
    movePlan.newParent.children = movePlan.rest;
    node.parentId = movePlan.targetParentId;
  }
  return { ok: true, node };
}

/**
 * Delete a node and its owned subtree (children edges only; refs are dropped
 * from every remaining node). The root node is never deletable.
 */
export function deleteSubtree(content, nodeId) {
  if (!isObject(content) || !isObject(content.nodes)) return fail('invalid_document', 'document is invalid');
  if (!validNodeId(nodeId)) return fail('invalid_id', 'invalid node id');
  if (!has(content.nodes, nodeId) || !isObject(content.nodes[nodeId])) return fail('node_not_found', 'node not found');
  if (nodeId === content.rootId) return fail('root_not_deletable', 'root node cannot be deleted');

  const deleted = [];
  const dead = new Set();
  const stack = [nodeId];
  while (stack.length) {
    const id = stack.pop();
    if (dead.has(id) || !has(content.nodes, id)) continue;
    dead.add(id);
    deleted.push(id);
    const n = content.nodes[id];
    if (isObject(n) && Array.isArray(n.children)) {
      for (const child of n.children) stack.push(String(child));
    }
  }
  for (const id of deleted) delete content.nodes[id];
  for (const id of Object.keys(content.nodes)) {
    const n = content.nodes[id];
    if (!isObject(n)) continue;
    if (Array.isArray(n.children)) {
      const next = n.children.filter((child) => !dead.has(String(child)));
      if (next.length !== n.children.length) n.children = next;
    }
    if (Array.isArray(n.refs)) {
      const next = n.refs.filter((ref) => !dead.has(String(ref)));
      if (next.length !== n.refs.length) n.refs = next;
    }
  }
  return { ok: true, deleted };
}


