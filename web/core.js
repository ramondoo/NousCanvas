/*
 * Nous Canvas core v2 (classic script -> global MM).
 * Supports normal children AND reference children (reuse a node/subtree, DAG).
 * Projection expands placements into an instance tree; layout works on instances.
 * Pure logic, no DOM.
 */
var MM = (function () {
  'use strict';

  // Sample/default node labels follow the UI language when i18n.js is loaded
  // (browser), and stay Chinese in the pure-logic test harness.
  function tr(text) {
    return (typeof window !== 'undefined' && window.T) ? window.T(text) : text;
  }

  // ----------------------------- Measurement -----------------------------
  var CHAR_W = 8, LINE_H = 20, PAD_X = 14, PAD_Y = 8, MIN_W = 44, MAX_TEXT_W = 260;
  var TAG_LINE_H = 15, TAG_CHAR_W = 6;

  // Greedy line wrapping for node labels. Explicit `\n` starts a new paragraph;
  // inside a paragraph a line breaks at spaces (Latin words stay intact unless
  // one word alone is wider than `maxWidth`) and between any characters when a
  // CJK character would overflow. `widthOf(line)` returns the rendered width.
  function wrapTextLines(text, maxWidth, widthOf) {
    var max = Number(maxWidth);
    if (!(max > 0)) max = Infinity;
    var measure = typeof widthOf === 'function' ? widthOf : function (s) { return s.length * CHAR_W; };
    var out = [];
    var paragraphs = String(text == null ? '' : text).split('\n');
    for (var pi = 0; pi < paragraphs.length; pi++) {
      var chars = Array.from(paragraphs[pi]);
      if (!chars.length) { out.push(''); continue; }
      var line = '';
      for (var i = 0; i < chars.length; i++) {
        var ch = chars[i];
        if (ch === '\r') continue;
        if (line && measure(line + ch) > max) {
          if (ch === ' ') { out.push(line); line = ''; continue; }
          var sp = line.lastIndexOf(' ');
          if (sp > 0) {
            var head = line.slice(0, sp);
            var tail = line.slice(sp + 1);
            out.push(head);
            if (measure(tail + ch) > max) {
              if (tail) out.push(tail);
              line = ch;
            } else {
              line = tail + ch;
            }
          } else {
            out.push(line);
            line = ch;
          }
        } else {
          line += ch;
        }
      }
      out.push(line);
    }
    return out;
  }

  function approxMeasure(text, tags) {
    var s = String(text == null ? '' : text);
    var lines = wrapTextLines(s, MAX_TEXT_W, function (line) { return line.length * CHAR_W; });
    var w = 0;
    for (var i = 0; i < lines.length; i++) { var lw = lines[i].length * CHAR_W; if (lw > w) w = lw; }
    var tagList = normalizeTags(tags), tagW = 0;
    if (tagList.length) tagW = tagList.join(' · ').length * TAG_CHAR_W;
    if (tagW > w) w = tagW;
    var width = Math.max(MIN_W, Math.min(MAX_TEXT_W, w + PAD_X * 2));
    var height = lines.length * LINE_H + PAD_Y * 2 + (tagList.length ? TAG_LINE_H : 0);
    return { w: width, h: height };
  }
  var measureFn = approxMeasure;
  function setMeasurer(fn) { measureFn = fn || approxMeasure; }
  function measure(text, tags) { return measureFn(text, tags); }

  // ------------------------------- Model --------------------------------
  // Node.children : normal child ids (owned; child.parentId === node.id)
  // Node.refs     : reference child ids (reuse an existing node/subtree; does NOT reparent it)
  function makeNode(id, parentId, text) {
    return { id: id, parentId: parentId || null, text: text, post: '', tags: [], children: [], refs: [], collapsed: false };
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
      if (kw && n.text.toLowerCase().indexOf(kw) < 0) continue;
      out.push({ id: id, text: n.text, parentId: n.parentId, tags: nodeTags(n) });
      if (out.length >= lim) break;
    }
    return out;
  }
  // ------------------------------- Tags ---------------------------------
  // Tags are short labels attached to a node. They are compared case-
  // insensitively but keep the original spelling for display.
  function normalizeTags(tags) {
    var out = [], seen = {};
    if (tags == null) return out;
    if (!Array.isArray(tags)) tags = String(tags).split(/[,，]/);
    for (var i = 0; i < tags.length; i++) {
      var t = String(tags[i] == null ? '' : tags[i]).trim();
      if (!t) continue;
      var key = t.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true; out.push(t);
    }
    return out;
  }
  function nodeTags(node) { return normalizeTags(node && node.tags); }
  // All tags in the document, most used first, then alphabetical. Used both
  // for autocomplete and to recognize bare tag names inside a search query.
  function collectTags(doc) {
    var byKey = {}, list = [], nodes = (doc && doc.nodes) || {};
    for (var id in nodes) {
      var tags = nodeTags(nodes[id]);
      for (var i = 0; i < tags.length; i++) {
        var key = tags[i].toLowerCase();
        if (!byKey[key]) { byKey[key] = { name: tags[i], count: 0 }; list.push(byKey[key]); }
        byKey[key].count++;
      }
    }
    list.sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
    return list;
  }
  // Results for the tag picker under the input: matching existing tags plus,
  // when the typed value has no exact existing tag, a first "new tag" row.
  function tagSuggestionsForNode(doc, nodeId, keyword, limit) {
    var node = doc && doc.nodes ? doc.nodes[nodeId] : null;
    if (!node) return { keyword: '', exact: false, results: [] };
    var applied = {}, tags = nodeTags(node), i;
    for (i = 0; i < tags.length; i++) applied[tags[i].toLowerCase()] = true;
    var raw = String(keyword == null ? '' : keyword).replace(/^[#＃]+/, '').trim();
    var kw = raw.toLowerCase();
    var all = collectTags(doc);
    var exact = false, matches = [];
    for (i = 0; i < all.length; i++) {
      var key = all[i].name.toLowerCase();
      if (kw && key === kw) exact = true;
      if (applied[key]) continue;
      if (kw && key.indexOf(kw) < 0) continue;
      matches.push(all[i]);
    }
    var results = [];
    if (kw && !exact) results.push({ name: raw, count: 0, isNew: true });
    var lim = limit || 12;
    for (i = 0; i < matches.length && results.length < lim; i++) {
      results.push({ name: matches[i].name, count: matches[i].count, isNew: false });
    }
    return { keyword: raw, exact: exact, results: results };
  }
  function setNodeTags(doc, nodeId, tags) {
    var n = doc.nodes[nodeId]; if (!n) return false;
    n.tags = normalizeTags(tags); return true;
  }
  function addNodeTag(doc, nodeId, tag) {
    var n = doc.nodes[nodeId]; if (!n) return false;
    var t = String(tag == null ? '' : tag).trim().replace(/^[#＃]+/, '').trim();
    if (!t) return false;
    var tags = nodeTags(n), key = t.toLowerCase();
    for (var i = 0; i < tags.length; i++) if (tags[i].toLowerCase() === key) return false;
    tags.push(t); n.tags = tags; return true;
  }
  function removeNodeTag(doc, nodeId, tag) {
    var n = doc.nodes[nodeId]; if (!n) return false;
    var key = String(tag == null ? '' : tag).trim().toLowerCase();
    var tags = nodeTags(n), keep = [], removed = false;
    for (var i = 0; i < tags.length; i++) {
      if (tags[i].toLowerCase() === key) removed = true;
      else keep.push(tags[i]);
    }
    if (!removed) return false;
    n.tags = keep; return true;
  }
  // --------------------------- Tag-aware search -------------------------
  // Query syntax (terms are separated by whitespace, double quotes group):
  //   keyword          name/id substring
  //   #tag / tag       include a tag (a bare term that exactly matches an
  //                    existing tag is treated as a tag, otherwise keyword)
  //   No tag / -tag / !tag   exclude a tag
  // Multiple includes are ANDed; multiple excludes remove matches.
  function tokenizeSearchQuery(query) {
    var s = String(query == null ? '' : query), out = [], buf = '', quoted = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '"') { quoted = !quoted; continue; }
      if (!quoted && /\s/.test(ch)) {
        if (buf) { out.push(buf); buf = ''; }
        continue;
      }
      buf += ch;
    }
    if (buf) out.push(buf);
    return out;
  }
  function parseSearchQuery(query, knownTags) {
    var tokens = tokenizeSearchQuery(query);
    var lookup = {};
    for (var i = 0; i < (knownTags || []).length; i++) {
      var kt = knownTags[i];
      var name = typeof kt === 'string' ? kt : (kt && kt.name);
      if (name) lookup[String(name).toLowerCase()] = String(name);
    }
    var parsed = { includeTags: [], excludeTags: [], keywords: [] };
    var pendingNo = false;
    function addTag(name, neg) {
      name = String(name == null ? '' : name).trim();
      if (!name) return;
      var known = lookup[name.toLowerCase()];
      var value = known || name;
      var list = neg ? parsed.excludeTags : parsed.includeTags;
      for (var j = 0; j < list.length; j++) if (list[j].toLowerCase() === value.toLowerCase()) return;
      list.push(value);
    }
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t], neg = pendingNo; pendingNo = false;
      var m = /^(?:no|not)\s+(.+)$/i.exec(tok);
      if (m) { neg = !neg; tok = m[1].trim(); }
      if (/^(?:no|not)$/i.test(tok)) { pendingNo = true; continue; }
      var guard = 0;
      while (tok && guard++ < 4 && (tok.charAt(0) === '-' || tok.charAt(0) === '!')) {
        neg = !neg; tok = tok.slice(1).trim();
      }
      if (/^(?:no|not)$/i.test(tok)) { pendingNo = true; continue; }
      if (!tok) continue;
      var explicitTag = tok.charAt(0) === '#' || tok.charAt(0) === '＃';
      if (explicitTag) tok = tok.slice(1).trim();
      if (!tok) continue;
      if (explicitTag || lookup[tok.toLowerCase()] || neg) { addTag(tok, neg); continue; }
      parsed.keywords.push(tok);
    }
    return parsed;
  }
  function matchesSearchQuery(node, parsed) {
    if (!node || !parsed) return false;
    var tags = nodeTags(node), i, keys = [];
    for (i = 0; i < tags.length; i++) keys.push(tags[i].toLowerCase());
    for (i = 0; i < parsed.includeTags.length; i++) {
      if (keys.indexOf(parsed.includeTags[i].toLowerCase()) < 0) return false;
    }
    for (i = 0; i < parsed.excludeTags.length; i++) {
      if (keys.indexOf(parsed.excludeTags[i].toLowerCase()) >= 0) return false;
    }
    if (parsed.keywords.length) {
      var hay = String(node.text == null ? '' : node.text).toLowerCase();
      for (i = 0; i < parsed.keywords.length; i++) {
        if (hay.indexOf(parsed.keywords[i].toLowerCase()) < 0) return false;
      }
    }
    return true;
  }
  function searchNodesAdvanced(doc, query, limit) {
    var knownTags = collectTags(doc);
    var parsed = parseSearchQuery(query, knownTags);
    var lim = limit || 200, out = [];
    for (var id in doc.nodes) {
      var n = doc.nodes[id];
      if (!matchesSearchQuery(n, parsed)) continue;
      out.push({ id: id, text: n.text, parentId: n.parentId, tags: nodeTags(n) });
      if (out.length >= lim) break;
    }
    return { results: out, parsed: parsed, knownTags: knownTags };
  }

  // Search used by the two-field dialog: name keywords AND included tags,
  // minus any excluded tags. All conditions are ANDed; an empty field is
  // simply ignored.
  function nameKeywords(name) {
    var s = String(name == null ? '' : name).trim();
    return s ? s.split(/\s+/).filter(Boolean) : [];
  }
  function searchNodesFiltered(doc, opts, limit) {
    opts = opts || {};
    var keywords = nameKeywords(opts.name);
    var includeTags = normalizeTags(opts.includeTags);
    var excludeTags = normalizeTags(opts.excludeTags);
    var incKeys = [], excKeys = [], i;
    for (i = 0; i < includeTags.length; i++) incKeys.push(includeTags[i].toLowerCase());
    for (i = 0; i < excludeTags.length; i++) excKeys.push(excludeTags[i].toLowerCase());
    var lim = limit || 200, out = [];
    if (!doc || !doc.nodes) return { results: out, keywords: keywords, includeTags: includeTags, excludeTags: excludeTags };
    for (var id in doc.nodes) {
      var n = doc.nodes[id];
      if (keywords.length) {
        var hay = String(n.text == null ? '' : n.text).toLowerCase();
        var okName = true;
        for (i = 0; i < keywords.length; i++) {
          if (hay.indexOf(keywords[i].toLowerCase()) < 0) { okName = false; break; }
        }
        if (!okName) continue;
      }
      var tags = nodeTags(n), tagKeys = [];
      for (i = 0; i < tags.length; i++) tagKeys.push(tags[i].toLowerCase());
      var okTags = true;
      for (i = 0; i < incKeys.length; i++) {
        if (tagKeys.indexOf(incKeys[i]) < 0) { okTags = false; break; }
      }
      if (okTags) {
        for (i = 0; i < excKeys.length; i++) {
          if (tagKeys.indexOf(excKeys[i]) >= 0) { okTags = false; break; }
        }
      }
      if (!okTags) continue;
      out.push({ id: id, text: n.text, parentId: n.parentId, tags: tags });
      if (out.length >= lim) break;
    }
    return { results: out, keywords: keywords, includeTags: includeTags, excludeTags: excludeTags };
  }
  // Tag candidates for the search dialog: existing tags matching the typed
  // fragment, minus tags already selected (included or excluded).
  function tagSuggestionsForSearch(doc, keyword, selectedTags, limit) {
    var raw = String(keyword == null ? '' : keyword).replace(/^[#＃]+/, '').trim();
    if (!raw) return [];
    var kw = raw.toLowerCase(), selected = {}, i;
    for (i = 0; i < (selectedTags || []).length; i++) {
      selected[String(selectedTags[i]).toLowerCase()] = true;
    }
    var all = collectTags(doc), out = [];
    var lim = limit || 8;
    for (i = 0; i < all.length && out.length < lim; i++) {
      var key = all[i].name.toLowerCase();
      if (selected[key]) continue;
      if (key.indexOf(kw) < 0) continue;
      out.push({ name: all[i].name, count: all[i].count });
    }
    return out;
  }

  // Tag filter for the canvas view. Returns null when no filter is active.
  // Rules:
  //   - a node with an excluded tag and its whole subtree are hidden;
  //   - when include tags are present, matching nodes + their descendants +
  //     their ancestor path stay visible (other branches are pruned);
  //   - when only exclude tags are present, every node outside the excluded
  //     subtrees stays visible;
  //   - if include tags match nothing, only the root stays visible.
  function filterVisibleNodes(doc, opts) {
    opts = opts || {};
    var includeTags = normalizeTags(opts.includeTags);
    var excludeTags = normalizeTags(opts.excludeTags);
    if (!includeTags.length && !excludeTags.length) return null;
    var incKeys = [], excKeys = [], i;
    for (i = 0; i < includeTags.length; i++) incKeys.push(includeTags[i].toLowerCase());
    for (i = 0; i < excludeTags.length; i++) excKeys.push(excludeTags[i].toLowerCase());
    var nodes = (doc && doc.nodes) || {};
    var blocked = {}, seen = {}, id;
    function blockSubtree(startId) {
      var stack = [startId];
      while (stack.length) {
        var cur = stack.pop();
        if (!cur || seen[cur] || !nodes[cur]) continue;
        seen[cur] = true; blocked[cur] = true;
        var n = nodes[cur], j;
        for (j = 0; j < n.children.length; j++) stack.push(n.children[j]);
        for (j = 0; j < n.refs.length; j++) stack.push(n.refs[j]);
      }
    }
    for (id in nodes) {
      var tags = nodeTags(nodes[id]), hit = false;
      var keys = [];
      for (i = 0; i < tags.length; i++) keys.push(tags[i].toLowerCase());
      for (i = 0; i < excKeys.length; i++) if (keys.indexOf(excKeys[i]) >= 0) { hit = true; break; }
      if (hit) blockSubtree(id);
    }
    var visible = {}, matches = {}, matchCount = 0;
    for (id in nodes) {
      if (blocked[id]) continue;
      if (!incKeys.length) { visible[id] = true; continue; }
      var tagList = nodeTags(nodes[id]), tagKeys = [];
      for (i = 0; i < tagList.length; i++) tagKeys.push(tagList[i].toLowerCase());
      var ok = true;
      for (i = 0; i < incKeys.length; i++) {
        if (tagKeys.indexOf(incKeys[i]) < 0) { ok = false; break; }
      }
      if (ok) { matches[id] = true; matchCount++; }
    }
    function markPath(nodeId) {
      var cur = nodeId, guard = 0;
      while (cur && nodes[cur] && !blocked[cur] && guard++ < 10000) {
        visible[cur] = true;
        cur = nodes[cur].parentId;
      }
    }
    function markSubtree(startId) {
      var stack = [startId], local = {};
      while (stack.length) {
        var cur = stack.pop();
        if (!cur || local[cur] || !nodes[cur] || blocked[cur]) continue;
        local[cur] = true; visible[cur] = true;
        var n = nodes[cur], j;
        for (j = 0; j < n.children.length; j++) stack.push(n.children[j]);
        for (j = 0; j < n.refs.length; j++) stack.push(n.refs[j]);
      }
    }
    if (incKeys.length) {
      if (!matchCount) {
        if (doc && nodes[doc.rootId] && !blocked[doc.rootId]) visible[doc.rootId] = true;
      } else {
        for (id in matches) {
          markPath(id);
          markSubtree(id);
        }
      }
    }
    // The center node is structural context; keep it even when its subtree is
    // fully filtered out (otherwise the canvas would be empty and un-recoverable).
    if (doc && nodes[doc.rootId]) visible[doc.rootId] = true;
    return { visible: visible, matchCount: matchCount, includeTags: includeTags, excludeTags: excludeTags };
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
    var nodes = {}, root = makeNode('n0', null, tr('中心主题'));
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
          var label = tr('主题') + id + (extra ? ' ' + new Array(extra + 1).join('·') : '');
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
    var nodeFilter = opts.visibleNodes || null;
    var visible = {}, childrenOf = {}, nodeOf = {}, kindOf = {}, depthOf = {}, hasHidden = {}, order = [];
    function walk(iid, depth) {
      var inst = tree.instances[iid];
      if (nodeFilter && !nodeFilter[inst.nodeId]) return;
      var node = doc.nodes[inst.nodeId];
      visible[iid] = true; nodeOf[iid] = inst.nodeId; kindOf[iid] = inst.kind; depthOf[iid] = depth; order.push(iid);
      childrenOf[iid] = [];
      var kids = [], i;
      for (i = 0; i < inst.children.length; i++) {
        var cid = inst.children[i];
        if (nodeFilter && !nodeFilter[tree.instances[cid].nodeId]) continue;
        kids.push(cid);
      }
      if (!kids.length) return;
      if (depth >= depthLimit || node.collapsed) { hasHidden[iid] = true; return; }
      for (i = 0; i < kids.length; i++) { childrenOf[iid].push(kids[i]); walk(kids[i], depth + 1); }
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
      nodes[id] = { id: n.id, parentId: n.parentId, text: n.text, post: n.post || '', tags: normalizeTags(n.tags), children: n.children.slice(), refs: n.refs.slice(), collapsed: !!n.collapsed };
    }
    return { rootId: doc.rootId, nodes: nodes };
  }
  // Snapshot-based history (undo/redo).
  function History(max) { this.max = max || 100; this.past = []; this.future = []; }
  History.prototype.record = function (before) { this.past.push(before); if (this.past.length > this.max) this.past.shift(); this.future.length = 0; };
  History.prototype.canUndo = function () { return this.past.length > 0; };
  History.prototype.canRedo = function () { return this.future.length > 0; };
  History.prototype.undo = function (current) { if (!this.past.length) return null; var prev = this.past.pop(); this.future.push(cloneDoc(current)); return prev; };
  History.prototype.redo = function (current) { if (!this.future.length) return null; var next = this.future.pop(); this.past.push(cloneDoc(current)); return next; };

  function genId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return 'n' + crypto.randomUUID();
    return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function addChild(doc, parentNodeId, text) {
    var p = doc.nodes[parentNodeId]; if (!p) return null;
    var id = genId(), n = makeNode(id, parentNodeId, text == null ? tr('新节点') : text);
    doc.nodes[id] = n; p.children.push(id); return id;
  }
  function addSibling(doc, nodeId, text) {
    var node = doc.nodes[nodeId]; if (!node || !node.parentId) return null;
    var p = doc.nodes[node.parentId], idx = p.children.indexOf(nodeId);
    var id = genId(), n = makeNode(id, node.parentId, text == null ? tr('新节点') : text);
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
      n.tags = normalizeTags(s.tags);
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
      return { text: x.text, post: x.post || '', tags: normalizeTags(x.tags), collapsed: !!x.collapsed, refs: x.refs.slice(), children: x.children.map(function (cid) { return ser(doc.nodes[cid]); }) };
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
      n.tags = normalizeTags(d.tags);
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
    var node = doc.nodes[view.nodeOf[iid]];
    var m = measure(node.text, nodeTags(node));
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

  // ------------------------------- Diff ---------------------------------
  // Shared LCS core: emit equal/delete/insert ops between two string arrays.
  function lcsOps(a, b) {
    var n = a.length, m = b.length, ops = [], i, j;
    if (n && m) {
      var dp = [];
      for (i = 0; i <= n; i++) dp[i] = new Int32Array(m + 1);
      for (i = n - 1; i >= 0; i--) {
        for (j = m - 1; j >= 0; j--) {
          dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      i = 0; j = 0;
      while (i < n && j < m) {
        if (a[i] === b[j]) { ops.push({ type: 'equal', text: a[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: 'delete', text: a[i] }); i++; }
        else { ops.push({ type: 'insert', text: b[j] }); j++; }
      }
      while (i < n) { ops.push({ type: 'delete', text: a[i] }); i++; }
      while (j < m) { ops.push({ type: 'insert', text: b[j] }); j++; }
      return ops;
    }
    for (i = 0; i < n; i++) ops.push({ type: 'delete', text: a[i] });
    for (j = 0; j < m; j++) ops.push({ type: 'insert', text: b[j] });
    return ops;
  }

  // Set of values that stay in order (LCS) between two arrays.
  function lcsStable(a, b) {
    var ops = lcsOps(a, b), stable = {}, i;
    for (i = 0; i < ops.length; i++) if (ops[i].type === 'equal') stable[ops[i].text] = true;
    return stable;
  }

  // Line-level LCS diff for post Markdown. Returns equal/insert/delete ops.
  function diffPostLines(baseText, targetText) {
    function splitLines(s) { s = String(s == null ? '' : s); return s === '' ? [] : s.split('\n'); }
    var a = splitLines(baseText), b = splitLines(targetText), ops = [], i;
    var start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
      ops.push({ type: 'equal', text: a[start] }); start++;
    }
    var endA = a.length, endB = b.length, suffix = [];
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      suffix.unshift({ type: 'equal', text: a[endA - 1] }); endA--; endB--;
    }
    var midA = a.slice(start, endA), midB = b.slice(start, endB);
    if (midA.length * midB.length > 400000) {
      // Coarse fallback for pathological posts: replace the middle block.
      for (i = 0; i < midA.length; i++) ops.push({ type: 'delete', text: midA[i] });
      for (i = 0; i < midB.length; i++) ops.push({ type: 'insert', text: midB[i] });
    } else {
      ops = ops.concat(lcsOps(midA, midB));
    }
    ops = ops.concat(suffix);
    var bi = 1, ti = 1, added = 0, removed = 0;
    for (i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type === 'equal') { op.baseLine = bi++; op.targetLine = ti++; }
      else if (op.type === 'delete') { op.baseLine = bi++; op.targetLine = null; removed++; }
      else { op.baseLine = null; op.targetLine = ti++; added++; }
    }
    return { ops: ops, addedLines: added, removedLines: removed, baseLines: a.length, targetLines: b.length };
  }

  function refsDiff(baseRefs, targetRefs) {
    var a = baseRefs || [], b = targetRefs || [], inA = {}, inB = {}, i;
    for (i = 0; i < a.length; i++) inA[a[i]] = true;
    for (i = 0; i < b.length; i++) inB[b[i]] = true;
    var added = [], removed = [];
    for (i = 0; i < b.length; i++) if (!inA[b[i]]) added.push(b[i]);
    for (i = 0; i < a.length; i++) if (!inB[a[i]]) removed.push(a[i]);
    return { added: added, removed: removed, changed: added.length > 0 || removed.length > 0 };
  }

  // Structural diff between two documents. One entry per changed node.
  function diffDocuments(baseDoc, targetDoc) {
    var bd = baseDoc || { rootId: null, nodes: {} };
    var td = targetDoc || { rootId: null, nodes: {} };
    var bn = bd.nodes || {}, tn = td.nodes || {};
    var entries = [], byId = {}, order = [], seen = {}, id, i;
    for (id in tn) { if (!seen[id]) { seen[id] = true; order.push(id); } }
    for (id in bn) { if (!seen[id]) { seen[id] = true; order.push(id); } }
    var orderMap = {};
    for (i = 0; i < order.length; i++) orderMap[order[i]] = i;
    var stats = { added: 0, removed: 0, text: 0, post: 0, moved: 0, reordered: 0, refs: 0, tags: 0, total: 0 };
    function addKind(e, kind) {
      if (e.kinds.indexOf(kind) < 0) { e.kinds.push(kind); stats[kind]++; }
    }
    function ensure(nodeId) {
      if (byId[nodeId]) return byId[nodeId];
      var b = bn[nodeId], t = tn[nodeId];
      var e = {
        nodeId: nodeId,
        kinds: [],
        text: t ? t.text : (b ? b.text : ''),
        baseText: b ? b.text : null,
        targetText: t ? t.text : null,
        baseParentId: b ? b.parentId : null,
        targetParentId: t ? t.parentId : null,
        basePost: b ? String(b.post || '') : '',
        targetPost: t ? String(t.post || '') : '',
        baseTags: b ? normalizeTags(b.tags) : [],
        targetTags: t ? normalizeTags(t.tags) : [],
        tagsAdded: [],
        tagsRemoved: [],
        postDiff: null,
        refsAdded: [],
        refsRemoved: [],
        side: t ? 'target' : 'base'
      };
      byId[nodeId] = e; entries.push(e);
      return e;
    }
    for (i = 0; i < order.length; i++) {
      id = order[i];
      var b = bn[id], t = tn[id];
      if (!b) {
        var ea = ensure(id);
        addKind(ea, 'added');
        if (ea.targetPost) ea.postDiff = diffPostLines('', ea.targetPost);
        continue;
      }
      if (!t) {
        var er = ensure(id);
        addKind(er, 'removed');
        if (er.basePost) er.postDiff = diffPostLines(er.basePost, '');
        continue;
      }
      if (String(b.text == null ? '' : b.text) !== String(t.text == null ? '' : t.text)) addKind(ensure(id), 'text');
      if (String(b.post || '') !== String(t.post || '')) {
        var ep = ensure(id);
        addKind(ep, 'post');
        ep.postDiff = diffPostLines(b.post || '', t.post || '');
      }
      if (b.parentId !== t.parentId) addKind(ensure(id), 'moved');
      var rd = refsDiff(b.refs, t.refs);
      if (rd.changed) {
        var ef = ensure(id);
        addKind(ef, 'refs');
        ef.refsAdded = rd.added;
        ef.refsRemoved = rd.removed;
      }
      var bTags = normalizeTags(b.tags), tTags = normalizeTags(t.tags);
      var bTagKeys = {}, tTagKeys = {}, ti;
      for (ti = 0; ti < bTags.length; ti++) bTagKeys[bTags[ti].toLowerCase()] = bTags[ti];
      for (ti = 0; ti < tTags.length; ti++) tTagKeys[tTags[ti].toLowerCase()] = tTags[ti];
      var tagsAdded = [], tagsRemoved = [];
      for (ti = 0; ti < tTags.length; ti++) if (!bTagKeys[tTags[ti].toLowerCase()]) tagsAdded.push(tTags[ti]);
      for (ti = 0; ti < bTags.length; ti++) if (!tTagKeys[bTags[ti].toLowerCase()]) tagsRemoved.push(bTags[ti]);
      if (tagsAdded.length || tagsRemoved.length) {
        var et = ensure(id);
        addKind(et, 'tags');
        et.tagsAdded = tagsAdded;
        et.tagsRemoved = tagsRemoved;
      }
    }
    // Children order within the same parent: mark nodes not in the LCS as reordered.
    for (var pid in bn) {
      if (!tn[pid]) continue;
      var bc = bn[pid].children || [], tc = tn[pid].children || [];
      var bCommon = [], tCommon = [], x;
      for (x = 0; x < bc.length; x++) {
        var cid = bc[x];
        if (bn[cid] && tn[cid] && bn[cid].parentId === pid && tn[cid].parentId === pid) bCommon.push(cid);
      }
      for (x = 0; x < tc.length; x++) {
        var tid = tc[x];
        if (bn[tid] && tn[tid] && bn[tid].parentId === pid && tn[tid].parentId === pid) tCommon.push(tid);
      }
      var stable = lcsStable(bCommon, tCommon);
      for (x = 0; x < bCommon.length; x++) {
        if (!stable[bCommon[x]]) addKind(ensure(bCommon[x]), 'reordered');
      }
    }
    entries.sort(function (a, b2) { return orderMap[a.nodeId] - orderMap[b2.nodeId]; });
    stats.total = entries.length;
    return { stats: stats, entries: entries };
  }

  // ------------------------------ Geometry ------------------------------
  // Layout results can legitimately be missing while a document is loading,
  // switching or just closed (the canvas stays interactive). Never assume a
  // layout result was passed in, otherwise pointer handlers throw
  // "Cannot read properties of null (reading 'pos')".
  function hitTest(layoutResult, wx, wy) {
    var pos = layoutResult && layoutResult.pos;
    if (!pos) return null;
    for (var iid in pos) {
      var p = pos[iid];
      if (!p) continue;
      if (wx >= p.x && wx <= p.x + p.w && wy >= p.y && wy <= p.y + p.h) return iid;
    }
    return null;
  }
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function findOverlaps(layoutResult) {
    var pos = (layoutResult && layoutResult.pos) || {}, hits = [];
    var ids = Object.keys(pos);
    for (var i = 0; i < ids.length; i++) {
      for (var j = i + 1; j < ids.length; j++) {
        if (rectsOverlap(pos[ids[i]], pos[ids[j]])) hits.push([ids[i], ids[j]]);
      }
    }
    return hits;
  }

  return {
    measure: measure, approxMeasure: approxMeasure, setMeasurer: setMeasurer, wrapTextLines: wrapTextLines,
    makeDoc: makeDoc, makeNode: makeNode, generateTree: generateTree,
    addReference: addReference, wouldCreateCycle: wouldCreateCycle, normalSubtreeSize: normalSubtreeSize,
    searchNodes: searchNodes, searchNodesAdvanced: searchNodesAdvanced,
    searchNodesFiltered: searchNodesFiltered,
    filterVisibleNodes: filterVisibleNodes,
    tagSuggestionsForSearch: tagSuggestionsForSearch,
    parseSearchQuery: parseSearchQuery, matchesSearchQuery: matchesSearchQuery,
    normalizeTags: normalizeTags, nodeTags: nodeTags, collectTags: collectTags,
    tagSuggestionsForNode: tagSuggestionsForNode,
    setNodeTags: setNodeTags, addNodeTag: addNodeTag, removeNodeTag: removeNodeTag,
    canReference: canReference,
    buildInstanceTree: buildInstanceTree, applyView: applyView, computeBreadcrumb: computeBreadcrumb,
    findHomeInstance: findHomeInstance,
    cloneDoc: cloneDoc, History: History,
    addChild: addChild, addSibling: addSibling, setText: setText, deleteNode: deleteNode,
    canMove: canMove, moveNode: moveNode, pasteSubtree: pasteSubtree,
    serializeSubtree: serializeSubtree, insertSerialized: insertSerialized,
    diffDocuments: diffDocuments, diffPostLines: diffPostLines, refsDiff: refsDiff,
    layout: layout, layoutRight: layoutRight, layoutBalanced: layoutBalanced,
    hitTest: hitTest, findOverlaps: findOverlaps, H_GAP: H_GAP, V_GAP: V_GAP
  };


})();
