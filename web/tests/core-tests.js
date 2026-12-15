/*
 * M0 core logic self-tests v2 (normal + reference nodes).
 * Run: cat core.js tests/core-tests.js > /tmp/t.js && osascript -l JavaScript /tmp/t.js
 */
(function () {
  'use strict';
  var passed = 0, failed = 0, fails = [];
  function ok(cond, msg) { if (cond) { passed++; } else { failed++; fails.push('FAIL: ' + msg); } }
  function eq(a, b, msg) { ok(a === b, msg + ' (expected ' + b + ', got ' + a + ')'); }
  function log(s) { console.log(s); }

  // Base tree: R -> A(A1(A1x), A2), B(B1)  => 7 nodes
  function base() {
    var n = {};
    function mk(id, p, t) { var x = { id: id, parentId: p, text: t, children: [], refs: [], collapsed: false }; n[id] = x; if (p) n[p].children.push(id); return x; }
    mk('R', null, 'Root'); mk('A', 'R', 'A'); mk('B', 'R', 'B');
    mk('A1', 'A', 'A1'); mk('A2', 'A', 'A2'); mk('B1', 'B', 'B1'); mk('A1x', 'A1', 'A1x');
    return { rootId: 'R', nodes: n };
  }
  function childOfNode(tree, parentIid, nodeId) {
    var ch = tree.instances[parentIid].children;
    for (var i = 0; i < ch.length; i++) if (tree.instances[ch[i]].nodeId === nodeId) return ch[i];
    return null;
  }

  // ---- normal tree (no refs) ----
  var d = base();
  var t = MM.buildInstanceTree(d, {});
  eq(t.order.length, 7, 'no-ref instance count = 7');
  eq(t.cycles, 0, 'no cycles');
  eq(MM.applyView(d, t, {}).order.length, 7, 'applyView all = 7');
  eq(MM.applyView(d, t, { depthLimit: 1 }).order.length, 1, 'depth1 = 1');
  eq(MM.applyView(d, t, { depthLimit: 2 }).order.length, 3, 'depth2 = 3');
  eq(MM.applyView(d, t, { depthLimit: 3 }).order.length, 6, 'depth3 = 6');
  d.nodes.A.collapsed = true;
  eq(MM.applyView(d, MM.buildInstanceTree(d, {}), {}).order.length, 4, 'collapse A = 4');
  d.nodes.A.collapsed = false;
  eq(MM.computeBreadcrumb(d, t, 'root#0#0#0').map(function (x) { return x.nodeId; }).join('>'), 'R>A>A1>A1x', 'breadcrumb normal');

  // ---- reference child: B refs A ----
  ok(MM.addReference(d, 'B', 'A'), 'add ref B->A ok');
  t = MM.buildInstanceTree(d, {});
  eq(t.order.length, 11, 'ref B->A instance count = 11 (7 + A subtree of 4)');
  var refA = null, k;
  for (k in t.instances) if (t.instances[k].kind === 'ref' && t.instances[k].nodeId === 'A') refA = k;
  ok(!!refA, 'reference instance of A exists');
  var homeA = MM.findHomeInstance(d, t, 'A');
  eq(t.instances[homeA].nodeId, 'A', 'home instance of A is A');
  ok(homeA !== refA, 'reference instance differs from home instance');
  eq(t.instances[MM.findHomeInstance(d, t, 'A1x')].nodeId, 'A1x', 'home instance of A1x found');
  eq(MM.findHomeInstance(d, t, 'R'), t.rootId, 'home instance of root is root');
  var vFull = MM.applyView(d, t, {});
  eq(vFull.order.length, 11, 'applyView full with ref = 11');
  var rc = 0; for (k in vFull.kindOf) if (vFull.kindOf[k] === 'ref') rc++;
  eq(rc, 1, 'ref entry links = 1 (only the reused root is marked ref)');
  eq(t.instances[childOfNode(t, refA, 'A1')].nodeId, 'A1', 'reference subtree shares original node A1');
  eq(MM.applyView(d, t, { focusInstanceId: refA }).order.length, 4, 'focus reference subtree = 4');
  var refA1 = childOfNode(t, refA, 'A1');
  var refA1x = childOfNode(t, refA1, 'A1x');
  eq(MM.computeBreadcrumb(d, t, refA1x).map(function (x) { return x.nodeId; }).join('>'), 'R>B>A>A1>A1x', 'breadcrumb through reference');

  // ---- cycle prevention ----
  ok(!MM.addReference(d, 'A1', 'A'), 'ref A1->A rejected (ancestor)');
  ok(!MM.addReference(d, 'R', 'R'), 'ref R->R rejected (self)');
  ok(!MM.addReference(d, 'A', 'B'), 'ref A->B rejected (would cycle via B->A)');
  ok(MM.addReference(d, 'A2', 'B1'), 'ref A2->B1 allowed (no cycle)');

  // ---- generated tree: shape, refs, layout ----
  var g = MM.generateTree({ count: 300 });
  ok(g.nodes[g.rootId].children.length >= 2, 'generated root has >= 2 children');
  var refsTotal = 0, nid;
  for (nid in g.nodes) refsTotal += g.nodes[nid].refs.length;
  ok(refsTotal >= 1, 'generated tree seeds at least one reference');
  var gt = MM.buildInstanceTree(g, {});
  ok(gt.order.length >= Object.keys(g.nodes).length, 'instance count >= node count (reuse)');
  var gv = MM.applyView(g, gt, {});
  var Lr = MM.layout(g, gv, 'right');
  eq(Lr.count, gv.order.length, 'layout count matches visible instances');
  eq(MM.findOverlaps(Lr).length, 0, 'right layout no overlaps with refs');
  var Lb = MM.layout(g, gv, 'balanced');
  eq(MM.findOverlaps(Lb).length, 0, 'balanced layout no overlaps with refs');
  var anyIid = gv.order[Math.min(5, gv.order.length - 1)];
  var pp = Lr.pos[anyIid];
  eq(MM.hitTest(Lr, pp.x + pp.w / 2, pp.cy), anyIid, 'hit test returns instance id');

  // ---- geometry helpers must tolerate a missing layout ----
  // The canvas stays interactive while a document loads/switches, so handlers
  // can call these with state.layoutResult === null. They must not throw
  // "Cannot read properties of null (reading 'pos')".
  var nullLayoutOk = true, nullHit = 'unset', nullOverlaps = 'unset';
  try {
    nullHit = MM.hitTest(null, 0, 0);
    nullOverlaps = MM.findOverlaps(null);
  } catch (err) { nullLayoutOk = false; }
  ok(nullLayoutOk, 'hitTest/findOverlaps accept null layout without throwing');
  eq(nullHit, null, 'hitTest(null) returns null');
  eq(nullOverlaps.length, 0, 'findOverlaps(null) returns []');
  eq(MM.hitTest({}, 1, 2), null, 'hitTest without pos returns null');
  eq(MM.findOverlaps({}).length, 0, 'findOverlaps without pos returns []');

  // ---- M1 editing ops + history ----
  var e = base();
  var ec0 = Object.keys(e.nodes).length;
  var newC = MM.addChild(e, 'R', 'child');
  ok(newC && e.nodes[newC] && e.nodes.R.children.indexOf(newC) >= 0, 'addChild creates & links');
  eq(e.nodes[newC].parentId, 'R', 'addChild parentId set');
  eq(Object.keys(e.nodes).length, ec0 + 1, 'addChild node count +1');
  var newS = MM.addSibling(e, 'A', 'sib');
  ok(newS, 'addSibling ok');
  var ai = e.nodes.R.children.indexOf('A');
  eq(e.nodes.R.children[ai + 1], newS, 'sibling inserted right after A');
  MM.setText(e, 'A', 'A-renamed');
  eq(e.nodes.A.text, 'A-renamed', 'setText works');
  var eCount = Object.keys(e.nodes).length;
  MM.deleteNode(e, newS);
  eq(Object.keys(e.nodes).length, eCount - 1, 'deleteNode removes node');

  var f = base();
  MM.addReference(f, 'B', 'A');
  var fCount = Object.keys(f.nodes).length;
  ok(MM.deleteNode(f, 'A'), 'delete A subtree ok');
  ok(!f.nodes.A && !f.nodes.A1 && !f.nodes.A1x && !f.nodes.A2, 'delete removes whole subtree');
  eq(f.nodes.B.refs.length, 0, 'delete removes dangling ref to A');
  eq(Object.keys(f.nodes).length, fCount - 4, 'node count drops by subtree size');
  ok(!MM.deleteNode(f, 'R'), 'cannot delete root');

  var h = new MM.History(10);
  var g0 = base();
  var snap = MM.cloneDoc(g0);
  var added = MM.addChild(g0, 'R', 'x');
  h.record(snap);
  ok(h.canUndo(), 'history canUndo after record');
  var undone = h.undo(g0);
  ok(!undone.nodes[added], 'undo removes added node');
  ok(h.canRedo(), 'history canRedo after undo');
  var redone = h.redo(undone);
  ok(!!redone.nodes[added], 'redo re-adds node');

  var rl = base();
  MM.addReference(rl, 'B', 'A');
  var rlt = MM.buildInstanceTree(rl, {});
  var rlRefA = null; for (k in rlt.instances) if (rlt.instances[k].kind === 'ref' && rlt.instances[k].nodeId === 'A') rlRefA = k;
  MM.setText(rl, 'A', 'shared-edited');
  eq(rl.nodes[rlt.instances[rlRefA].nodeId].text, 'shared-edited', 'edit propagates to reference (shared nodeId)');

  // ---- move / paste ----
  var mv = base();
  ok(MM.canMove(mv, 'A', 'R'), 'canMove A under R (reorder) true');
  ok(!MM.canMove(mv, 'A', 'A1'), 'cannot move A under its descendant A1');
  ok(!MM.canMove(mv, 'R', 'A'), 'cannot move root');
  ok(!MM.canMove(mv, 'A', 'A'), 'cannot move under self');
  ok(MM.moveNode(mv, 'A', 'B'), 'move A under B');
  eq(mv.nodes.A.parentId, 'B', 'A parent updated');
  ok(mv.nodes.B.children.indexOf('A') >= 0, 'B children contains A');
  ok(mv.nodes.R.children.indexOf('A') < 0, 'R no longer contains A');
  eq(MM.buildInstanceTree(mv, {}).order.length, 7, 'instance count preserved after move');

  var ps = base();
  var psCount = Object.keys(ps.nodes).length;
  var pasted = MM.pasteSubtree(ps, 'B', 'A');
  ok(!!pasted && pasted !== 'A', 'paste returns new id');
  eq(Object.keys(ps.nodes).length, psCount + 4, 'paste deep-copies A subtree (+4 nodes)');
  eq(ps.nodes[pasted].parentId, 'B', 'pasted root parent is B');
  ok(ps.nodes.B.children.indexOf(pasted) >= 0, 'B contains pasted root');
  eq(ps.nodes[pasted].text, ps.nodes.A.text, 'pasted text matches source');
  MM.setText(ps, pasted, 'pasted-edited');
  eq(ps.nodes.A.text, 'A', 'editing pasted does not change source');

  // ---- clipboard snapshot (cut then paste) ----
  var cp = base();
  var snapData = MM.serializeSubtree(cp, 'A');
  ok(snapData && snapData.children.length === 2, 'serialize A has 2 children');
  ok(MM.deleteNode(cp, 'A'), 'cut deletes A');
  var cpCount = Object.keys(cp.nodes).length;
  var pastedSnap = MM.insertSerialized(cp, 'B', snapData);
  ok(!!pastedSnap, 'paste from snapshot works after source deleted');
  eq(Object.keys(cp.nodes).length, cpCount + 4, 'snapshot paste adds 4 nodes');
  eq(cp.nodes[pastedSnap].text, 'A', 'snapshot text preserved');

  var po = base();
  po.nodes.A.post = 'hello post';
  eq(MM.cloneDoc(po).nodes.A.post, 'hello post', 'clone preserves post');
  var po2 = base();
  po2.nodes.A.post = 'hello post';
  var poSnap = MM.serializeSubtree(po2, 'A');
  MM.deleteNode(po2, 'A');
  var poNew = MM.insertSerialized(po2, 'B', poSnap);
  eq(po2.nodes[poNew].post, 'hello post', 'paste preserves post');

  // ---- reference search / canReference (M1 modal) ----
  var sr = base();
  eq(MM.searchNodes(sr, '').length, 7, 'search empty returns all nodes');
  eq(MM.searchNodes(sr, 'A1').length, 2, 'search A1 matches A1 and A1x');
  eq(MM.searchNodes(sr, 'zzz').length, 0, 'search no match');
  ok(MM.canReference(sr, 'R', 'A1'), 'canReference R<-A1 true');
  ok(!MM.canReference(sr, 'A1', 'A'), 'canReference A1<-A false (ancestor)');
  ok(!MM.canReference(sr, 'R', 'R'), 'canReference self false');

  // ---- tags: normalize / mutate / collect ----
  eq(MM.normalizeTags([' 前端 ', '前端', '', 'Backend', 'backend']).join('|'), '前端|Backend', 'normalizeTags trims and dedupes case-insensitively');
  var tg = base();
  ok(MM.addNodeTag(tg, 'A', ' 标签A '), 'add first tag');
  ok(MM.addNodeTag(tg, 'A', '#标签B'), 'add tag strips leading #');
  ok(!MM.addNodeTag(tg, 'A', '标签a'), 'duplicate tag (case-insensitive) rejected');
  eq(MM.nodeTags(tg.nodes.A).join(','), '标签A,标签B', 'node tags stored in order');
  ok(MM.addNodeTag(tg, 'B', '标签A'), 'tag A on B');
  ok(MM.addNodeTag(tg, 'B', '标签C'), 'tag C on B');
  ok(MM.addNodeTag(tg, 'A1', '标签B'), 'tag B on A1');
  var ctags = MM.collectTags(tg);
  eq(ctags.length, 3, 'collectTags unique tag count');
  eq(ctags[0].name, '标签A', 'collectTags most used first (tie alphabetical)');
  eq(ctags[0].count, 2, 'collectTags counts nodes per tag');

  // ---- tag picker results (used by the tag modal) ----
  var tp = base();
  MM.addNodeTag(tp, 'A', '标签A'); MM.addNodeTag(tp, 'A', '标签B');
  MM.addNodeTag(tp, 'B', '标签A'); MM.addNodeTag(tp, 'B', '标签C');
  MM.addNodeTag(tp, 'A1', '标签B');
  var sugEmpty = MM.tagSuggestionsForNode(tp, 'A', '', 12);
  eq(sugEmpty.results.map(function (x) { return x.name; }).join(','), '标签C', 'picker lists existing tags not already applied');
  eq(sugEmpty.exact, false, 'empty keyword has no exact match');
  var sugNew = MM.tagSuggestionsForNode(tp, 'A', '新标签', 12);
  eq(sugNew.exact, false, 'new tag keyword is not exact');
  eq(sugNew.results[0].isNew, true, 'new tag row is first');
  eq(sugNew.results[0].name, '新标签', 'new tag row keeps typed name');
  var sugPartial = MM.tagSuggestionsForNode(tp, 'A', '标', 12);
  eq(sugPartial.results[0].isNew, true, 'partial keyword still gets a new-tag row first');
  eq(sugPartial.results.map(function (x) { return x.name; }).join(','), '标,标签C', 'partial keyword filters existing tags');
  var sugExact = MM.tagSuggestionsForNode(tp, 'A', '标签C', 12);
  eq(sugExact.exact, true, 'exact keyword detected');
  eq(sugExact.results.length, 1, 'exact keyword returns only the existing tag');
  eq(sugExact.results[0].isNew, false, 'exact keyword does not create a new-tag row');
  eq(sugExact.results[0].name, '标签C', 'exact keyword returns canonical tag name');
  var sugApplied = MM.tagSuggestionsForNode(tp, 'A', '标签A', 12);
  eq(sugApplied.exact, true, 'already-applied exact tag is still exact');
  eq(sugApplied.results.length, 0, 'already-applied exact tag is not offered again');
  var sugCase = (function () {
    var d = base();
    MM.addNodeTag(d, 'A', 'Work');
    MM.addNodeTag(d, 'B', 'workshop');
    return MM.tagSuggestionsForNode(d, 'A', 'work', 12);
  })();
  eq(sugCase.exact, true, 'picker match is case-insensitive');
  eq(sugCase.results[0].name, 'workshop', 'picker uses canonical spelling (applied tag excluded)');
  eq(sugCase.results[0].isNew, false, 'case-insensitive exact match is not a new tag');

  ok(MM.removeNodeTag(tg, 'A', '标签a'), 'removeNodeTag case-insensitive');
  eq(MM.nodeTags(tg.nodes.A).join(','), '标签B', 'removeNodeTag leaves other tags');
  ok(!MM.removeNodeTag(tg, 'A', '不存在'), 'remove missing tag returns false');
  var tgClone = MM.cloneDoc(tg);
  eq(MM.nodeTags(tgClone.nodes.B).join(','), '标签A,标签C', 'clone preserves tags');
  var tgSnap = MM.serializeSubtree(tg, 'B');
  eq((tgSnap.tags || []).join(','), '标签A,标签C', 'serialize preserves tags');
  var tgNew = MM.insertSerialized(tg, 'A', tgSnap);
  eq(MM.nodeTags(tg.nodes[tgNew]).join(','), '标签A,标签C', 'paste preserves tags');
  var tgPaste = MM.pasteSubtree(tg, 'A', 'A1');
  eq(MM.nodeTags(tg.nodes[tgPaste]).join(','), '标签B', 'pasteSubtree preserves tags');
  var baseLayout = MM.layout(base(), MM.applyView(base(), MM.buildInstanceTree(base(), {}), {}), 'right');
  var tagDoc = base();
  tagDoc.nodes.A.tags = ['标签A', '标签B'];
  var tagLayout = MM.layout(tagDoc, MM.applyView(tagDoc, MM.buildInstanceTree(tagDoc, {}), {}), 'right');
  eq(tagLayout.size['root#0'].h, baseLayout.size['root#0'].h + 15, 'layout reserves a tag line height');
  ok(tagLayout.size['root#0'].w > baseLayout.size['root#0'].w, 'layout widens the node for tag names');

  // ---- tag-aware search: include AND, exclude, keywords ----
  var ts = base();
  MM.addNodeTag(ts, 'A', '标签A'); MM.addNodeTag(ts, 'A', '标签B');
  MM.addNodeTag(ts, 'B', '标签A'); MM.addNodeTag(ts, 'B', '标签C');
  MM.addNodeTag(ts, 'A1', '标签B');
  var found1 = MM.searchNodesAdvanced(ts, '标签A');
  eq(found1.results.map(function (x) { return x.id; }).sort().join(','), 'A,B', 'search bare tag name includes matching nodes');
  eq(found1.parsed.includeTags.join(','), '标签A', 'bare known tag parsed as tag filter');
  var found2 = MM.searchNodesAdvanced(ts, '标签A 标签B');
  eq(found2.results.map(function (x) { return x.id; }).sort().join(','), 'A', 'multiple tags are ANDed');
  var found3 = MM.searchNodesAdvanced(ts, '标签A No 标签C');
  eq(found3.results.map(function (x) { return x.id; }).sort().join(','), 'A', 'No tag excludes nodes with that tag');
  eq(found3.parsed.excludeTags.join(','), '标签C', 'No prefix parsed as exclusion');
  var found4 = MM.searchNodesAdvanced(ts, 'No 标签C');
  eq(found4.results.length, Object.keys(ts.nodes).length - 1, 'exclusion alone filters out tag C nodes');
  var found5 = MM.searchNodesAdvanced(ts, '#标签B');
  eq(found5.results.map(function (x) { return x.id; }).sort().join(','), 'A,A1', 'explicit #tag filter works');
  var found6 = MM.searchNodesAdvanced(ts, '#标签B A1');
  eq(found6.results.map(function (x) { return x.id; }).join(','), 'A1', 'tag + keyword combine with AND');
  eq(found6.parsed.keywords.join(','), 'A1', 'non-tag term treated as name keyword');
  var found7 = MM.searchNodesAdvanced(ts, '标签A -标签C');
  eq(found7.results.map(function (x) { return x.id; }).sort().join(','), 'A', '-tag exclusion works');
  var found8 = MM.searchNodesAdvanced(ts, '-标签B');
  eq(found8.results.length, Object.keys(ts.nodes).length - 2, 'exclude tag B');
  var found9 = MM.searchNodesAdvanced(ts, '"No 标签C"');
  eq(found9.parsed.excludeTags.join(','), '标签C', 'quoted phrase keeps No exclusion');
  eq(MM.searchNodesAdvanced(ts, '标签ZZZ').results.length, 0, 'unknown bare term stays a name keyword');
  eq(MM.searchNodesAdvanced(ts, '').results.length, Object.keys(ts.nodes).length, 'empty query returns every node');
  var tgCase = base();
  MM.addNodeTag(tgCase, 'A', 'Work');
  eq(MM.searchNodesAdvanced(tgCase, '#work').results.map(function (x) { return x.id; }).join(','), 'A', 'tag search is case-insensitive');

  // ---- two-field search: name + include/exclude tag filters ----
  var ffName = MM.searchNodesFiltered(ts, { name: 'A1' }, 80);
  eq(ffName.results.map(function (x) { return x.id; }).sort().join(','), 'A1,A1x', 'name field matches node text/id');
  var ffWords = MM.searchNodesFiltered(ts, { name: 'A 1' }, 80);
  eq(ffWords.results.map(function (x) { return x.id; }).sort().join(','), 'A1,A1x', 'name keywords are ANDed');
  var ffTag = MM.searchNodesFiltered(ts, { includeTags: ['标签A'] }, 80);
  eq(ffTag.results.map(function (x) { return x.id; }).sort().join(','), 'A,B', 'include tag filters nodes');
  var ffTags = MM.searchNodesFiltered(ts, { includeTags: ['标签A', '标签B'] }, 80);
  eq(ffTags.results.map(function (x) { return x.id; }).sort().join(','), 'A', 'multiple included tags are ANDed');
  var ffExclude = MM.searchNodesFiltered(ts, { includeTags: ['标签A'], excludeTags: ['标签C'] }, 80);
  eq(ffExclude.results.map(function (x) { return x.id; }).sort().join(','), 'A', 'excluded tag removes matches');
  var ffBoth = MM.searchNodesFiltered(ts, { name: 'A', includeTags: ['标签A', '标签B'] }, 80);
  eq(ffBoth.results.map(function (x) { return x.id; }).sort().join(','), 'A', 'name and tag fields combine with AND');
  var ffEmpty = MM.searchNodesFiltered(ts, {}, 80);
  eq(ffEmpty.results.length, Object.keys(ts.nodes).length, 'empty two-field search returns all nodes');
  // Regression: generated node ids contain UUID letters (often "c"). Name search
  // must only look at node text, never at the internal id.
  var idDoc = base();
  idDoc.nodes.nc123 = { id: 'nc123', parentId: 'R', text: 'b1', children: [], refs: [], collapsed: false };
  idDoc.nodes.R.children.push('nc123');
  eq(MM.searchNodesFiltered(idDoc, { name: 'c' }, 80).results.length, 0, 'name search ignores internal node id');
  eq(MM.searchNodesFiltered(idDoc, { name: 'b1' }, 80).results.map(function (x) { return x.id; }).sort().join(','), 'B1,nc123', 'name search still matches node text');
  eq(MM.searchNodes(idDoc, 'c').length, 0, 'basic name search ignores internal node id');
  eq(MM.searchNodesAdvanced(idDoc, 'c').results.length, 0, 'legacy name search ignores internal node id');

  var fsAll = MM.tagSuggestionsForSearch(ts, '标', [], 8);
  eq(fsAll.map(function (x) { return x.name; }).join(','), '标签A,标签B,标签C', 'search tag suggestions list matching existing tags');
  var fsSelected = MM.tagSuggestionsForSearch(ts, '标', ['标签A', '标签C'], 8);
  eq(fsSelected.map(function (x) { return x.name; }).join(','), '标签B', 'search tag suggestions hide selected tags');
  eq(MM.tagSuggestionsForSearch(ts, '', [], 8).length, 0, 'search tag suggestions stay hidden for empty input');
  eq(MM.tagSuggestionsForSearch(ts, '标签a', [], 8).map(function (x) { return x.name; }).join(',').indexOf('标签A') >= 0, true, 'search tag suggestions are case-insensitive');

  // ---- canvas tag filter: matches + ancestors + descendants, exclude prunes subtree ----
  eq(MM.filterVisibleNodes(ts, {}), null, 'no tag filter returns null');
  var fB = MM.filterVisibleNodes(ts, { includeTags: ['标签B'] });
  eq(Object.keys(fB.visible).sort().join(','), 'A,A1,A1x,A2,R', 'include filter keeps match, descendants and ancestor path');
  eq(fB.matchCount, 2, 'include filter counts matching nodes');
  var fC = MM.filterVisibleNodes(ts, { includeTags: ['标签C'] });
  eq(Object.keys(fC.visible).sort().join(','), 'B,B1,R', 'include filter prunes other branches');
  var fx = base();
  MM.addNodeTag(fx, 'A', 'x');
  MM.addNodeTag(fx, 'A1', 'x'); MM.addNodeTag(fx, 'A1', 'y');
  MM.addNodeTag(fx, 'B', 'y');
  MM.addNodeTag(fx, 'B1', 'x');
  var fEx = MM.filterVisibleNodes(fx, { excludeTags: ['y'] });
  eq(Object.keys(fEx.visible).sort().join(','), 'A,A2,R', 'exclude filter hides the tagged node and its whole subtree');
  var fIncEx = MM.filterVisibleNodes(fx, { includeTags: ['x'], excludeTags: ['y'] });
  eq(Object.keys(fIncEx.visible).sort().join(','), 'A,A2,R', 'include + exclude keeps matches outside pruned subtrees');
  var fNone = MM.filterVisibleNodes(fx, { includeTags: ['不存在'] });
  eq(Object.keys(fNone.visible).join(','), 'R', 'no include match keeps the root only');
  var fView = MM.applyView(ts, MM.buildInstanceTree(ts, {}), { visibleNodes: fB.visible });
  var fIds = {};
  for (var fIid in fView.nodeOf) fIds[fView.nodeOf[fIid]] = true;
  eq(Object.keys(fIds).sort().join(','), 'A,A1,A1x,A2,R', 'applyView drops instances outside the filtered node set');


  // ---- tags participate in snapshot diff ----
  var tgBase = MM.cloneDoc(ts);
  var tgNext = MM.cloneDoc(ts);
  tgNext.nodes.A.tags = ['标签B', '新标签'];
  var tgDiff = MM.diffDocuments(tgBase, tgNext);
  eq(tgDiff.stats.tags, 1, 'diff counts tag changes');
  eq(tgDiff.entries[0].tagsAdded.join(','), '新标签', 'diff reports added tags');
  eq(tgDiff.entries[0].tagsRemoved.join(','), '标签A', 'diff reports removed tags');

  // ---- P2 diff: post lines + structure ----
  var pd0 = MM.diffPostLines('a\nb\nc', 'a\nx\nc');
  eq(pd0.baseLines, 3, 'post diff baseLines');
  eq(pd0.targetLines, 3, 'post diff targetLines');
  eq(pd0.addedLines, 1, 'post diff added lines');
  eq(pd0.removedLines, 1, 'post diff removed lines');
  eq(pd0.ops.filter(function (o) { return o.type === 'equal'; }).length, 2, 'post diff equal lines');
  eq(MM.diffPostLines('', '').ops.length, 0, 'post diff empty');
  eq(MM.diffPostLines('', 'x\ny').addedLines, 2, 'post diff all insert');

  var db = base();
  db.nodes.A.post = 'a\nb';
  var dt = MM.cloneDoc(db);
  dt.nodes.A.text = 'A2';
  dt.nodes.A.post = 'a\nx\nb';
  var dC = MM.addChild(dt, 'R', 'C');
  MM.deleteNode(dt, 'B1');
  ok(MM.moveNode(dt, 'A2', 'B'), 'diff fixture move A2 under B');
  ok(MM.addReference(dt, 'B', 'A'), 'diff fixture add ref B->A');
  var dd = MM.diffDocuments(db, dt);
  eq(dd.stats.text, 1, 'structure diff text=1');
  eq(dd.stats.post, 1, 'structure diff post=1');
  eq(dd.stats.added, 1, 'structure diff added=1');
  eq(dd.stats.removed, 1, 'structure diff removed=1');
  eq(dd.stats.moved, 1, 'structure diff moved=1');
  eq(dd.stats.refs, 1, 'structure diff refs=1');
  eq(dd.stats.reordered, 0, 'structure diff reordered=0 for this fixture');
  eq(dd.stats.total, 5, 'structure diff total entries=5');
  function diffEntry(res, id) { for (var q = 0; q < res.entries.length; q++) if (res.entries[q].nodeId === id) return res.entries[q]; return null; }
  var eA = diffEntry(dd, 'A');
  ok(eA && eA.kinds.indexOf('text') >= 0 && eA.kinds.indexOf('post') >= 0, 'A has text+post changes');
  ok(eA && eA.postDiff && eA.postDiff.addedLines === 1 && eA.postDiff.removedLines === 0, 'A post diff lines');
  var eMov = diffEntry(dd, 'A2');
  ok(eMov && eMov.kinds.indexOf('moved') >= 0, 'A2 moved entry');
  var eAdd = diffEntry(dd, dC);
  ok(eAdd && eAdd.kinds.indexOf('added') >= 0, 'C added entry');
  var eRem = diffEntry(dd, 'B1');
  ok(eRem && eRem.kinds.indexOf('removed') >= 0 && eRem.side === 'base', 'B1 removed entry (base side)');
  var eRef = diffEntry(dd, 'B');
  ok(eRef && eRef.kinds.indexOf('refs') >= 0 && eRef.refsAdded.join(',') === 'A', 'B refs_changed entry');

  var rb = base();
  var rt = MM.cloneDoc(rb);
  rt.nodes.R.children = ['B', 'A'];
  var rr = MM.diffDocuments(rb, rt);
  eq(rr.stats.reordered, 1, 'reorder detects one crossed child');
  eq(rr.entries.length, 1, 'reorder one entry');
  ok(rr.entries[0].kinds.indexOf('reordered') >= 0, 'reorder kind present');

  var same = MM.diffDocuments(base(), base());
  eq(same.stats.total, 0, 'identical docs no changes');
  eq(same.entries.length, 0, 'identical docs empty entries');

  // ---- auto wrap for long node labels ----
  var wOf = function (s) { return s.length * 10; };
  eq(MM.wrapTextLines('abcdefghij', 50, wOf).join('|'), 'abcde|fghij', 'wrap: latin word splits at width');
  eq(MM.wrapTextLines('hello world', 60, wOf).join('|'), 'hello|world', 'wrap: breaks at space');
  eq(MM.wrapTextLines('中文很长的一段文字', 40, wOf).join('|'), '中文很长|的一段文|字', 'wrap: cjk wraps per char');
  eq(MM.wrapTextLines('a\n\nbc', 100, wOf).join('|'), 'a||bc', 'wrap: explicit newlines preserved');
  eq(MM.wrapTextLines('', 50, wOf).length, 1, 'wrap: empty text is one empty line');
  eq(MM.wrapTextLines('x', 1, wOf).join('|'), 'x', 'wrap: single char never loops');
  ok(MM.approxMeasure(new Array(81).join('a'), []).h > MM.approxMeasure('abc', []).h, 'wrap: long label measured taller');

  // ---- performance ----


  function timeOne(count) {
    var doc = MM.generateTree({ count: count, depth: 8 });
    var t0 = Date.now();
    var tr = MM.buildInstanceTree(doc, {});
    var vi = MM.applyView(doc, tr, {});
    var L = MM.layout(doc, vi, 'right');
    var ms = Date.now() - t0;
    log('  ' + count + ' nodes -> ' + ms + 'ms, instances=' + tr.order.length + ', visible=' + L.count + ', edges=' + L.edges.length);
    ok(L.count > 0, 'layout ' + count + ' produced nodes');
    ok(ms < 3000, 'layout ' + count + ' under 3000ms (JXA, indicative)');
  }
  log('perf:');
  timeOne(300); timeOne(1000); timeOne(2000);

  // ---- summary ----
  log('----------------------------------------------------------');
  log('RESULT: PASS=' + passed + '  FAIL=' + failed);
  if (failed > 0) { log(fails.join('\n')); throw new Error('core tests failed'); }
  log('ALL CORE TESTS PASSED');
})();
