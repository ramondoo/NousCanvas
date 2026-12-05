/*
 * MyMind M0 spike core v2 (classic script -> global MM).
 * Supports normal children AND reference children (reuse a node/subtree, DAG).
 * Projection expands placements into an instance tree; layout works on instances.
 * Pure logic, no DOM.
 */
var MM = (function () {
  'use strict';

  // ----------------------------- Measurement -----------------------------
  var CHAR_W = 8, LINE_H = 20, PAD_X = 14, PAD_Y = 8, MIN_W = 44, MAX_TEXT_W = 260;
  function approxMeasure(text) {
    var s = String(text == null ? '' : text), lines = s.split('\n'), w = 0;
    for (var i = 0; i < lines.length; i++) { var lw = lines[i].length * CHAR_W; if (lw > w) w = lw; }
    var width = Math.max(MIN_W, Math.min(MAX_TEXT_W, w + PAD_X * 2));
    return { w: width, h: lines.length * LINE_H + PAD_Y * 2 };
  }
  var measureFn = approxMeasure;
  function setMeasurer(fn) { measureFn = fn || approxMeasure; }
  function measure(text) { return measureFn(text); }

  // ------------------------------- Model --------------------------------
  // Node.children : normal child ids (owned; child.parentId === node.id)
  // Node.refs     : reference child ids (reuse an existing node/subtree; does NOT reparent it)
  function makeNode(id, parentId, text) {
    return { id: id, parentId: parentId || null, text: text, post: '', children: [], refs: [], collapsed: false };
  }
  function makeDoc(rootId, nodes) { return { rootId: rootId, nodes: nodes }; }

  // Reachability over children + refs (for cycle checks).
  function reachable(doc, fromId, toId) {
    var seen = {}, stack = [fromId];
    while (stack.length) {
      var id = stack.pop();
      if (id === toId) return true;
      if (seen[id] || !doc.nodes[id]) continue;
      seen[id] = true;
      var n = doc.nodes[id], i;
      for (i = 0; i < n.children.length; i++) stack.push(n.children[i]);
      for (i = 0; i < n.refs.length; i++) stack.push(n.refs[i]);
    }
    return false;
  }
  function wouldCreateCycle(doc, parentNodeId, targetNodeId) {
    if (parentNodeId === targetNodeId) return true;
    return reachable(doc, targetNodeId, parentNodeId);
  }
  function addReference(doc, parentNodeId, targetNodeId) {
    var p = doc.nodes[parentNodeId], t = doc.nodes[targetNodeId];
    if (!p || !t) return false;
    if (wouldCreateCycle(doc, parentNodeId, targetNodeId)) return false;
    p.refs.push(targetNodeId);
    return true;
  }
  function normalSubtreeSize(doc, id) {
    var seen = {}, stack = [id], n = 0;
    while (stack.length) {
      var x = stack.pop();
      if (seen[x] || !doc.nodes[x]) continue; seen[x] = true; n++;
      var node = doc.nodes[x];
      for (var i = 0; i < node.children.length; i++) stack.push(node.children[i]);
    }
    return n;
  }

  function searchNodes(doc, keyword, limit) {
    var kw = String(keyword == null ? '' : keyword).trim().toLowerCase();
    var lim = limit || 200, out = [];
    for (var id in doc.nodes) {
      var n = doc.nodes[id];
      if (kw && n.text.toLowerCase().indexOf(kw) < 0 && id.toLowerCase().indexOf(kw) < 0) continue;
      out.push({ id: id, text: n.text, parentId: n.parentId });
      if (out.length >= lim) break;
    }
    return out;
  }
  function canReference(doc, parentNodeId, targetNodeId) {
    if (!doc.nodes[parentNodeId] || !doc.nodes[targetNodeId]) return false;
    return !wouldCreateCycle(doc, parentNodeId, targetNodeId);
  }

  // ------------------------------ Sample data ---------------------------
  function generateTree(opts) {
    opts = opts || {};
    var target = Math.max(1, opts.count || 300);
    var depthLevels = opts.depth || 6;
    var seed = opts.seed || 20240611;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
    var nodes = {}, root = makeNode('n0', null, '中心主题');
    nodes[root.id] = root;
    var frontier = [root], idSeq = 1, level = 1;
    while (idSeq < target && level <= depthLevels) {
      var next = [];
      for (var i = 0; i < frontier.length && idSeq < target; i++) {
        var p = frontier[i];
        var nChild = (level === 1) ? 6 : (2 + Math.floor(rnd() * 3));
        if (idSeq + nChild > target) nChild = target - idSeq;
        for (var c = 0; c < nChild && idSeq < target; c++) {
          var id = 'n' + (idSeq++);
          var extra = Math.floor(rnd() * 12);
          var label = '主题' + id + (extra ? ' ' + new Array(extra + 1).join('·') : '');
          var node = makeNode(id, p.id, label);
          nodes[id] = node; p.children.push(id); next.push(node);
        }
      }
      frontier = next; level++;
    }
    var doc = { rootId: root.id, nodes: nodes };
    // Seed a few references (reuse small subtrees) to demonstrate duplication solving.
    var ids = Object.keys(nodes).filter(function (id) { return id !== root.id; });
    var want = Math.min(5, Math.max(1, Math.floor(ids.length / 60)));
    var tries = 0, added = 0;
    while (added < want && tries < ids.length * 3 && ids.length > 2) {
      tries++;
      var t = ids[Math.floor(rnd() * ids.length)];
      var par = ids[Math.floor(rnd() * ids.length)];
      if (!t || !par || t === par) continue;
      if (normalSubtreeSize(doc, t) > 25) continue;
      if (addReference(doc, par, t)) added++;
    }
    return doc;
  }

  // --------------------------- Instance tree ----------------------------
  function buildInstanceTree(doc, opts) {
    opts = opts || {};
    var maxInstances = opts.maxInstances || 100000;
    var instances = {}, order = [], cycles = 0, truncated = 0;
    var rootIid = 'root';
    instances[rootIid] = { iid: rootIid, nodeId: doc.rootId, kind: 'root', parentIid: null, children: [], depth: 1 };
    order.push(rootIid);
    function walk(iid, stack) {
      var inst = instances[iid], node = doc.nodes[inst.nodeId], childIdx = 0;
      function pushChild(targetId, kind) {
        if (order.length >= maxInstances) { truncated++; return; }
        var cid = iid + '#' + (childIdx++);
        var child = { iid: cid, nodeId: targetId, kind: kind, parentIid: iid, children: [], depth: inst.depth + 1 };
        instances[cid] = child; order.push(cid); inst.children.push(cid);
        if (stack[targetId]) { cycles++; return; }   // cycle guard: do not descend
        stack[targetId] = true; walk(cid, stack); delete stack[targetId];
      }
      var i;
      for (i = 0; i < node.children.length; i++) pushChild(node.children[i], 'normal');
      for (i = 0; i < node.refs.length; i++) pushChild(node.refs[i], 'ref');
    }
    var stack = {}; stack[doc.rootId] = true;
    walk(rootIid, stack);
    return { rootId: rootIid, instances: instances, order: order, cycles: cycles, truncated: truncated };
  }

  // Focus (instance) + depth limit + collapse -> visible instance view.
  function applyView(doc, tree, opts) {
    opts = opts || {};
    var focus = (opts.focusInstanceId && tree.instances[opts.focusInstanceId]) ? opts.focusInstanceId : tree.rootId;
    var depthLimit = (opts.depthLimit == null || opts.depthLimit <= 0) ? Infinity : opts.depthLimit;
    var visible = {}, childrenOf = {}, nodeOf = {}, kindOf = {}, depthOf = {}, hasHidden = {}, order = [];
    function walk(iid, depth) {
      var inst = tree.instances[iid], node = doc.nodes[inst.nodeId];
      visible[iid] = true; nodeOf[iid] = inst.nodeId; kindOf[iid] = inst.kind; depthOf[iid] = depth; order.push(iid);
      childrenOf[iid] = [];
      if (depth >= depthLimit) { if (inst.children.length) hasHidden[iid] = true; return; }
      if (node.collapsed) { if (inst.children.length) hasHidden[iid] = true; return; }
      for (var i = 0; i < inst.children.length; i++) { var cid = inst.children[i]; childrenOf[iid].push(cid); walk(cid, depth + 1); }
    }
    walk(focus, 1);
    return { rootId: focus, visible: visible, childrenOf: childrenOf, nodeOf: nodeOf, kindOf: kindOf, depthOf: depthOf, hasHidden: hasHidden, order: order, tree: tree };
  }

  function computeBreadcrumb(doc, tree, focusIid) {
    var path = [], cur = focusIid, guard = 0;
    while (cur && tree.instances[cur] && guard++ < 100000) {
      var inst = tree.instances[cur];
      path.unshift({ iid: inst.iid, nodeId: inst.nodeId, text: doc.nodes[inst.nodeId].text, kind: inst.kind });
      cur = inst.parentIid;
    }
    return path;
  }

  // Home instance of a node: follow the normal parent chain from root.
  function findHomeInstance(doc, tree, nodeId) {
    if (!doc.nodes[nodeId]) return null;
    if (nodeId === doc.rootId) return tree.rootId;
    var chain = [], cur = doc.nodes[nodeId];
    while (cur && cur.parentId) { chain.unshift(cur.id); cur = doc.nodes[cur.parentId]; }
    var iid = tree.rootId;
    for (var i = 0; i < chain.length; i++) {
      var kids = tree.instances[iid].children, found = null;
      for (var j = 0; j < kids.length; j++) {
        var k = kids[j];
        if (tree.instances[k].kind === 'normal' && tree.instances[k].nodeId === chain[i]) { found = k; break; }
      }
      if (!found) return null;
      iid = found;
    }
    return iid;
  }

  // --------------------------- Editing ops -----------------------------
  function cloneDoc(doc) {
    var nodes = {};
    for (var id in doc.nodes) {
      var n = doc.nodes[id];
      nodes[id] = { id: n.id, parentId: n.parentId, text: n.text, post: n.post || '', children: n.children.slice(), refs: n.refs.slice(), collapsed: !!n.collapsed };
    }
    return { rootId: doc.rootId, nodes: nodes };
  }
  // Snapshot-based history (spike). Production: inverse commands / op-log.
  function History(max) { this.max = max || 100; this.past = []; this.future = []; }
  History.prototype.record = function (before) { this.past.push(before); if (this.past.length > this.max) this.past.shift(); this.future.length = 0; };
  History.prototype.canUndo = function () { return this.past.length > 0; };
  History.prototype.canRedo = function () { return this.future.length > 0; };
  History.prototype.undo = function (current) { if (!this.past.length) return null; var prev = this.past.pop(); this.future.push(cloneDoc(current)); return prev; };
  History.prototype.redo = function (current) { if (!this.future.length) return null; var next = this.future.pop(); this.past.push(cloneDoc(current)); return next; };

  function nextId(doc) {
    var max = 0;
    for (var id in doc.nodes) { var m = /^n(\d+)$/.exec(id); if (m) { var v = parseInt(m[1], 10); if (v > max) max = v; } }
    return 'n' + (max + 1);
  }
  function genId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return 'n' + crypto.randomUUID();
    return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function addChild(doc, parentNodeId, text) {
    var p = doc.nodes[parentNodeId]; if (!p) return null;
    var id = genId(), n = makeNode(id, parentNodeId, text == null ? '新节点' : text);
    doc.nodes[id] = n; p.children.push(id); return id;
  }
  function addSibling(doc, nodeId, text) {
    var node = doc.nodes[nodeId]; if (!node || !node.parentId) return null;
    var p = doc.nodes[node.parentId], idx = p.children.indexOf(nodeId);
    var id = genId(), n = makeNode(id, node.parentId, text == null ? '新节点' : text);
    doc.nodes[id] = n; p.children.splice(idx + 1, 0, id); return id;
  }
  function setText(doc, nodeId, text) { var n = doc.nodes[nodeId]; if (!n) return false; n.text = String(text); return true; }
  function deleteNode(doc, nodeId) {
    var node = doc.nodes[nodeId]; if (!node || !node.parentId) return false;
    var dead = {};
    (function walk(n) { if (!n) return; dead[n.id] = true; for (var i = 0; i < n.children.length; i++) walk(doc.nodes[n.children[i]]); })(node);
    var p = doc.nodes[node.parentId], idx = p.children.indexOf(nodeId);
    if (idx >= 0) p.children.splice(idx, 1);
    for (var id in dead) delete doc.nodes[id];
    for (var hid in doc.nodes) {
      var hn = doc.nodes[hid];
      if (!hn.refs || !hn.refs.length) continue;
      var keep = [];
      for (var r = 0; r < hn.refs.length; r++) if (!dead[hn.refs[r]]) keep.push(hn.refs[r]);
      hn.refs = keep;
    }
    return true;
  }

  function canMove(doc, nodeId, newParentId) {
    if (!doc.nodes[nodeId] || !doc.nodes[newParentId]) return false;
    if (nodeId === doc.rootId || nodeId === newParentId) return false;
    return !reachable(doc, nodeId, newParentId);
  }
  function moveNode(doc, nodeId, newParentId, index) {
    if (!canMove(doc, nodeId, newParentId)) return false;
    var node = doc.nodes[nodeId], oldP = doc.nodes[node.parentId];
    var i = oldP.children.indexOf(nodeId);
    if (i >= 0) oldP.children.splice(i, 1);
    var np = doc.nodes[newParentId];
    var idx = (index == null || index < 0 || index > np.children.length) ? np.children.length : index;
    np.children.splice(idx, 0, nodeId);
    node.parentId = newParentId;
    return true;
  }
  // Deep-copy source subtree under target parent (new ids; refs kept as links).
  function pasteSubtree(doc, targetParentId, sourceNodeId, index) {
    var src = doc.nodes[sourceNodeId], tp = doc.nodes[targetParentId];
    if (!src || !tp) return null;
    function copyNode(s, parentId) {
      var id = genId();
      var n = makeNode(id, parentId, s.text);
      n.collapsed = !!s.collapsed;
      n.refs = s.refs.slice();
      doc.nodes[id] = n;
      for (var j = 0; j < s.children.length; j++) n.children.push(copyNode(doc.nodes[s.children[j]], id));
      return id;
    }
    var newId = copyNode(src, targetParentId);
    var idx = (index == null || index < 0 || index > tp.children.length) ? tp.children.length : index;
    tp.children.splice(idx, 0, newId);
    return newId;
  }

  function serializeSubtree(doc, nodeId) {
    var n = doc.nodes[nodeId]; if (!n) return null;
    function ser(x) {
      return { text: x.text, post: x.post || '', collapsed: !!x.collapsed, refs: x.refs.slice(), children: x.children.map(function (cid) { return ser(doc.nodes[cid]); }) };
    }
    return ser(n);
  }
  function insertSerialized(doc, targetParentId, data, index) {
    var tp = doc.nodes[targetParentId]; if (!tp || !data) return null;
    function build(d, parentId) {
      var id = genId();
      var n = makeNode(id, parentId, d.text);
      n.collapsed = !!d.collapsed;
      n.post = d.post || '';
      n.refs = (d.refs || []).filter(function (t) { return !!doc.nodes[t]; });
      doc.nodes[id] = n;
      for (var i = 0; i < (d.children || []).length; i++) n.children.push(build(d.children[i], id));
      return id;
    }
    var newId = build(data, targetParentId);
    var idx = (index == null || index < 0 || index > tp.children.length) ? tp.children.length : index;
    tp.children.splice(idx, 0, newId);
    return newId;
  }

  // ------------------------------- Layout -------------------------------
  var H_GAP = 52, V_GAP = 14;

  function computeBlockHeights(doc, view, iid, out) {
    var m = measure(doc.nodes[view.nodeOf[iid]].text);
    out.size[iid] = m;
    var kids = view.childrenOf[iid] || []; out.kids[iid] = kids;
    var stack = 0;
    for (var i = 0; i < kids.length; i++) stack += computeBlockHeights(doc, view, kids[i], out);
    if (kids.length > 1) stack += V_GAP * (kids.length - 1);
    var block = Math.max(m.h, stack); out.block[iid] = block; return block;
  }

  function placeSubtree(doc, view, iid, left, top, dir, out) {
    var m = out.size[iid], block = out.block[iid];
    var cy = top + block / 2;
    out.pos[iid] = { x: left, y: cy - m.h / 2, w: m.w, h: m.h, cy: cy, dir: dir };
    var kids = out.kids[iid] || [];
    if (!kids.length) return;
    var stack = 0;
    for (var i = 0; i < kids.length; i++) stack += out.block[kids[i]];
    stack += V_GAP * (kids.length - 1);
    var cursor = top + (block - stack) / 2;
    for (var j = 0; j < kids.length; j++) {
      var cid = kids[j], cm = out.size[cid];
      var childLeft = dir > 0 ? (left + m.w + H_GAP) : (left - H_GAP - cm.w);
      placeSubtree(doc, view, cid, childLeft, cursor, dir, out);
      cursor += out.block[cid] + V_GAP;
    }
  }

  function buildEdges(doc, view, rootIid, out) {
    out.edges = [];
    function rec(iid) {
      var kids = out.kids[iid] || [], p = out.pos[iid];
      for (var i = 0; i < kids.length; i++) {
        var cid = kids[i], c = out.pos[cid], d = c.dir;
        var x1 = d > 0 ? (p.x + p.w) : p.x;
        var x2 = d > 0 ? c.x : (c.x + c.w);
        out.edges.push({ from: iid, to: cid, x1: x1, y1: p.cy, x2: x2, y2: c.cy, dir: d, kind: view.kindOf[cid] });
        rec(cid);
      }
    }
    rec(rootIid);
  }

  function finalize(out) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, n = 0;
    for (var iid in out.pos) {
      var p = out.pos[iid]; n++;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + p.w > maxX) maxX = p.x + p.w;
      if (p.y + p.h > maxY) maxY = p.y + p.h;
    }
    out.bounds = { minX: minX, minY: minY, maxX: maxX, maxY: maxY, w: maxX - minX, h: maxY - minY };
    out.count = n; return out;
  }

  function layoutRight(doc, view) {
    var out = { size: {}, block: {}, kids: {}, pos: {}, edges: [] };
    var rootIid = view.rootId, block = computeBlockHeights(doc, view, rootIid, out);
    placeSubtree(doc, view, rootIid, 0, -block / 2, 1, out);
    buildEdges(doc, view, rootIid, out);
    return finalize(out);
  }

  function layoutBalanced(doc, view) {
    var out = { size: {}, block: {}, kids: {}, pos: {}, edges: [] };
    var rootIid = view.rootId;
    computeBlockHeights(doc, view, rootIid, out);
    var rootSize = out.size[rootIid], children = out.kids[rootIid] || [];
    var left = [], right = [], lh = 0, rh = 0, i;
    for (i = 0; i < children.length; i++) {
      var cid = children[i], bh = out.block[cid] + V_GAP;
      if (lh <= rh) { left.push(cid); lh += bh; } else { right.push(cid); rh += bh; }
    }
    out.pos[rootIid] = { x: 0, y: -rootSize.h / 2, w: rootSize.w, h: rootSize.h, cy: 0, dir: 0 };
    function placeGroup(group, dir) {
      if (!group.length) return;
      var stack = 0, k;
      for (k = 0; k < group.length; k++) stack += out.block[group[k]];
      stack += V_GAP * (group.length - 1);
      var cursor = -stack / 2;
      for (k = 0; k < group.length; k++) {
        var gid = group[k], gm = out.size[gid];
        var childLeft = dir > 0 ? (rootSize.w + H_GAP) : (-H_GAP - gm.w);
        placeSubtree(doc, view, gid, childLeft, cursor, dir, out);
        cursor += out.block[gid] + V_GAP;
      }
    }
    placeGroup(right, 1); placeGroup(left, -1);
    buildEdges(doc, view, rootIid, out);
    return finalize(out);
  }

  function layout(doc, view, mode) {
    return mode === 'balanced' ? layoutBalanced(doc, view) : layoutRight(doc, view);
  }

  // ------------------------------ Geometry ------------------------------
  function hitTest(layoutResult, wx, wy) {
    var pos = layoutResult.pos;
    for (var iid in pos) {
      var p = pos[iid];
      if (wx >= p.x && wx <= p.x + p.w && wy >= p.y && wy <= p.y + p.h) return iid;
    }
    return null;
  }
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function findOverlaps(layoutResult) {
    var ids = Object.keys(layoutResult.pos), hits = [];
    for (var i = 0; i < ids.length; i++) {
      for (var j = i + 1; j < ids.length; j++) {
        if (rectsOverlap(layoutResult.pos[ids[i]], layoutResult.pos[ids[j]])) hits.push([ids[i], ids[j]]);
      }
    }
    return hits;
  }

  return {
    measure: measure, approxMeasure: approxMeasure, setMeasurer: setMeasurer,
    makeDoc: makeDoc, makeNode: makeNode, generateTree: generateTree,
    addReference: addReference, wouldCreateCycle: wouldCreateCycle, normalSubtreeSize: normalSubtreeSize,
    searchNodes: searchNodes, canReference: canReference,
    buildInstanceTree: buildInstanceTree, applyView: applyView, computeBreadcrumb: computeBreadcrumb,
    findHomeInstance: findHomeInstance,
    cloneDoc: cloneDoc, History: History, nextId: nextId,
    addChild: addChild, addSibling: addSibling, setText: setText, deleteNode: deleteNode,
    canMove: canMove, moveNode: moveNode, pasteSubtree: pasteSubtree,
    serializeSubtree: serializeSubtree, insertSerialized: insertSerialized,
    layout: layout, layoutRight: layoutRight, layoutBalanced: layoutBalanced,
    hitTest: hitTest, findOverlaps: findOverlaps, H_GAP: H_GAP, V_GAP: V_GAP
  };


})();
