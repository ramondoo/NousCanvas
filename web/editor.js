/* Nous Canvas: Canvas renderer + interactions + perf HUD (supports reference nodes). */
(function () {
  'use strict';
  var APP_VERSION = 'p5v34';
  // UI language: i18n.js resolves Chinese/English from the browser or the
  // saved preference and exposes T(source, vars). Missing strings fall back to
  // the Chinese source text.
  var T = window.T || function (s) { return s; };
  // List separator for tag summaries: Chinese uses 、, English uses a comma.
  var TAG_SEP = (window.MMI18N && window.MMI18N.lang === 'en') ? ', ' : '、';
  // Per-tab collaborator identity.
  var CLIENT_ID_KEY = 'nouscanvas-client-id';
  // The perf HUD is a developer tool. Regular visitors get a clean canvas; open
  // the app with ?hud=1 only when debugging rendering/performance.
  var HUD_ENABLED = /[?&](?:hud=1|showhud=1)\b/.test(location.search);
  // /try serves this same application to visitors without an account. Instead of
  // the login page, boot() asks the server for a disposable sandbox session
  // (POST /api/guest/session) and the UI marks every account-only feature.
  var TRY_MODE = /^\/try\/?$/.test(location.pathname) || /[?&]try=1\b/.test(location.search);
  function docApi() { return '/api/documents/' + encodeURIComponent(state.docId || 'shared'); }
  function showError(msg) {
    var b = document.getElementById('errBanner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'errBanner';
      b.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#b91c1c;color:#fff;padding:8px 12px;font:12px/1.4 monospace;white-space:pre-wrap;';
      document.body.appendChild(b);
    }
    b.textContent = String(msg);
  }
  var DEBUG = /[?&]debug=1\b/.test(location.search);
  function reportError(kind, detail) {
    // Keep the technical detail for support/debugging, but never show it to a
    // customer unless ?debug=1 is set.
    try { console.error('[nouscanvas] ' + kind + ': ' + detail); } catch (e) {}
    showError(DEBUG ? kind + ': ' + detail : T('页面出现异常，请刷新重试；若持续出现请联系我们。'));
  }
  // Server errors are written in English and transport failures expose status
  // codes. Map the common ones to short localized sentences; unknown English
  // text is replaced with a generic message so the UI stays in one language.
  function errorText(err) {
    var raw = err && err.message ? String(err.message) : '';
    if (!raw) return T('未知错误');
    if (/^(?:http|upload)\s+\d+$/i.test(raw) || /^(?:auth|forbidden|no url|read error)$/i.test(raw)) {
      return T('网络或服务异常，请稍后重试');
    }
    if (/^document limit reached/i.test(raw)) return T('文档数量已达上限');
    if (/^snapshot limit reached/i.test(raw)) return T('快照数量已达上限');
    if (/^image too large/i.test(raw)) return T('图片太大，请压缩后再上传');
    if (/^invalid email or password$/i.test(raw)) return T('邮箱或密码不正确');
    if (/^invalid email$/i.test(raw)) return T('请输入有效的邮箱地址');
    if (/^too many requests/i.test(raw)) return T('操作过于频繁，请稍后再试');
    if (/no access/i.test(raw)) return T('没有访问权限');
    if (/not available in the guest sandbox|guest_restricted/i.test(raw)) return T('试用模式不支持此操作，请先注册');
    if (/^failed to send verification email$/i.test(raw)) return T('邮件服务尚未配置，请联系管理员');
    if (!/[\u4e00-\u9fff]/.test(raw)) return T('操作失败，请稍后重试');
    return raw;
  }
  window.addEventListener('error', function (e) {
    reportError('JS Error', (e.message || e) + (e.filename ? ' @ ' + e.filename + ':' + e.lineno : ''));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    reportError('Promise Error', r && r.message ? r.message : String(r || 'unknown'));
  });
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d');
  var crumbEl = document.getElementById('crumb');
  var hudEl = document.getElementById('hud');
  var menuEl = document.getElementById('ctxmenu');
  var menu2El = document.getElementById('ctxmenu2');
  var sheetBackdropEl = document.getElementById('sheetBackdrop');
  var quickbarEl = document.getElementById('quickbar');
  // Touch/mobile UI (selected-node quick bar, touch-sized menus and the
  // non-overlapping floating panels) turns on for coarse pointers, any touch
  // capable device, or a narrow viewport. The width check also covers desktop
  // responsive-design modes (Safari's does not always match pointer: coarse and
  // sends mouse events) and narrow desktop windows. Once a touch/coarse device
  // has been seen the mode stays on, so a flaky media query around rotation or
  // a resize can never swap the mobile header (≡) for the desktop ribbon.
  var sawTouchInput = false;
  function syncTouchUi() {
    var coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    var touch = ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
    if (coarse || touch) sawTouchInput = true;
    var small = (window.innerWidth || 0) <= 760;
    document.documentElement.classList.toggle('touch-ui', sawTouchInput || small);
    syncUserBoxPlacement();
  }
  // Desktop: #userBox is the last group inside the ribbon (fills the full width).
  // Mobile: the ribbon is hidden, so the same node moves out beside "≡".
  function syncUserBoxPlacement() {
    var box = document.getElementById('userBox');
    var ribbon = document.getElementById('ribbon');
    var topbar = document.getElementById('topbar');
    if (!box || !ribbon || !topbar) return;
    if (document.documentElement.classList.contains('touch-ui')) {
      if (box.parentNode !== topbar) {
        var btn = document.getElementById('mobileMenuBtn');
        if (btn && btn.parentNode === topbar) topbar.insertBefore(box, btn.nextSibling);
        else topbar.appendChild(box);
      }
    } else if (box.parentNode !== ribbon) {
      ribbon.appendChild(box);
    }
  }
  syncTouchUi();
  var dpr = 1, fps = 0;
  // Last canvas size, used to rescale the camera when the window changes size.
  var lastCanvasW = 0, lastCanvasH = 0;

  var state = {
    doc: null, instTree: null, view: null, layoutResult: null,
    mode: 'right', depthLimit: 0, focusInstanceId: null, selectedIid: null, selectedNodeId: null,
    multiSel: {}, clipboardData: null, box: null, dragDrop: null, dragTargetIid: null, spaceDown: false,
    editingInput: null, editingIid: null, history: null,
    refParentNodeId: null, refPendingTargetId: null,
    visitHistory: [],
    suppressVisitRecord: false,
    saveStatus: 'idle', saveTimer: null, savePromise: null,
    clientId: null, clientName: '', clientColor: '#2563eb',
    ws: null, wsStatus: 'offline', connId: null, remoteUsers: [], revision: 0, remoteDirty: false, lastPresenceKey: null,
    wsBackoff: 1000, wsConnectTimer: null, wsWatchdogTimer: null, wsHeartbeatTimer: null, lastWsMessageAt: 0, ySyncPending: false,
    postNodeId: null, postEditor: null, postBefore: null, postDirty: false, milkdownPromise: null, postMountSeq: 0,
    tagNodeId: null, tagBefore: null, tagDirty: false, tagResults: [],
    searchName: '', searchIncludeTags: [], searchExcludeTags: [], searchTagSuggestions: [],
    tagFilterInclude: [], tagFilterExclude: [],
    readOnly: false, previewSnapshot: null, previewStale: false, lastRestoredRevision: 0,
    snapshots: [], snapshotsOpen: false, snapshotsBusy: false, aiOpen: false,
    diff: null, diffBase: 'current', diffTarget: null, diffSelectedNode: null, diffSnapshots: {}, diffRun: 0,
    crdtActive: false, ydoc: null, yUndo: null, yAckSeq: 0, yLastSent: 0, yWaiters: {},
    user: null, docId: null, docTitle: '', role: null, documents: [], docsOpen: false, deletingDoc: null, wsReconnectTimer: null, members: [], invites: [],
    isGuest: false, guest: null, accountRole: null, providers: [], expiryReloaded: false,
    camera: { scale: 1, tx: 0, ty: 0 }, layoutMs: 0, refCount: 0
  };

  function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

  // Uniform JSON request helper: every API call needs the same { ok, json }
  // result and the same fallback when a response body is empty.
  function apiJson(url, options) {
    return fetch(url, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { ok: r.ok, status: r.status, j: j };
      });
    });
  }

  // Every modal closes the same way: hide it, then drop focus trapped inside.
  function hideModal(id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.hidden = true;
    if (m.contains(document.activeElement)) document.activeElement.blur();
  }

  // ------------------------- draggable modal panels -------------------------
  // Every .modal-panel can be dragged by its title/header so it does not have
  // to cover the canvas nodes underneath. Closing the modal restores the
  // centered layout for the next open.
  function resetModalPanelPosition(panel) {
    if (!panel) return;
    panel.style.position = '';
    panel.style.margin = '';
    panel.style.left = '';
    panel.style.top = '';
    panel.style.width = '';
    panel.classList.remove('dragging-modal');
  }
  function beginModalDrag(e, panel) {
    var rect = panel.getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.margin = '0';
    panel.style.left = rect.left + 'px';
    panel.style.top = rect.top + 'px';
    panel.style.width = rect.width + 'px';
    panel.classList.add('dragging-modal');
    var startX = e.clientX, startY = e.clientY, startLeft = rect.left, startTop = rect.top;
    function move(ev) {
      var w = panel.offsetWidth, h = panel.offsetHeight;
      var maxX = Math.max(8, window.innerWidth - w - 8);
      var maxY = Math.max(8, window.innerHeight - h - 8);
      var x = Math.min(Math.max(8, startLeft + ev.clientX - startX), maxX);
      var y = Math.min(Math.max(8, startTop + ev.clientY - startY), maxY);
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    }
    function end() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      panel.classList.remove('dragging-modal');
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  function initModalDrag() {
    document.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var target = e.target;
      if (!target || !target.closest) return;
      var panel = target.closest('.modal-panel');
      if (!panel) return;
      var handle = target.closest('.modal-title, .docs-head');
      if (!handle || !panel.contains(handle)) return;
      if (target.closest('button, input, textarea, select, a, label')) return;
      var modal = panel.closest('.modal');
      if (!modal || modal.hidden) return;
      e.preventDefault();
      beginModalDrag(e, panel);
    });
    // Reset position whenever any modal is hidden, regardless of which close
    // path was used (backdrop, Escape, direct .hidden assignment, ...).
    if (typeof MutationObserver === 'undefined') return;
    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var modal = records[i].target;
        if (!modal.hidden) continue;
        var panel = modal.querySelector('.modal-panel');
        if (panel) resetModalPanelPosition(panel);
      }
    });
    var modals = document.querySelectorAll('.modal');
    for (var j = 0; j < modals.length; j++) observer.observe(modals[j], { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', function () {
      var panels = document.querySelectorAll('.modal-panel');
      for (var k = 0; k < panels.length; k++) resetModalPanelPosition(panels[k]);
    });
  }

  // IME bookkeeping shared by all text inputs: Enter confirms a composition
  // candidate and must not trigger the surrounding shortcut.
  function bindComposition(el) {
    if (!el) return;
    el.addEventListener('compositionstart', function () { el._composing = true; });
    el.addEventListener('compositionend', function () { setTimeout(function () { el._composing = false; }, 0); });
  }

  // A local/offline placeholder tree used when a document has no content yet.
  function defaultSampleDoc() { return MM.generateTree({ count: 80, depth: 5 }); }

  // Fetch the current document content. 401/403 are surfaced as auth/forbidden
  // so callers can route to the login page or the document picker.
  function fetchDocContent() {
    return fetch(docApi() + '/content', { cache: 'no-store' }).then(function (r) {
      if (r.status === 401) throw new Error('auth');
      if (r.status === 403) throw new Error('forbidden');
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  // Node label metrics shared by measuring (layout) and drawing. Long text wraps
  // automatically inside the node's max width instead of overflowing the box.
  var NODE_FONT = '13px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  var NODE_MAX_W = 320;
  var NODE_TEXT_W = NODE_MAX_W - 28;
  function wrapNodeLines(text) {
    ctx.save();
    ctx.font = NODE_FONT;
    var lines = MM.wrapTextLines(text, NODE_TEXT_W, function (s) { return ctx.measureText(s).width; });
    ctx.restore();
    return lines;
  }
  function makeMeasurer() {
    return function (text, tags) {
      var lines = wrapNodeLines(text);
      ctx.save();
      ctx.font = NODE_FONT;
      var maxW = 0;
      for (var i = 0; i < lines.length; i++) maxW = Math.max(maxW, ctx.measureText(lines[i]).width);
      var tagList = MM.normalizeTags(tags);
      var tagW = 0;
      if (tagList.length) {
        ctx.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
        tagW = ctx.measureText(tagList.join(' · ')).width;
      }
      ctx.restore();
      return { w: Math.max(44, Math.min(NODE_MAX_W, Math.max(maxW, tagW) + 28)), h: lines.length * 20 + 16 + (tagList.length ? 15 : 0) };
    };
  }

  function resize() {
    syncTouchUi();
    dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth || 0, h = canvas.clientHeight || 0;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    // The canvas must follow the window, not just its backing store: keep the
    // world point that was in the middle of the viewport in the middle, and scale
    // the content by the smaller edge ratio so the map keeps its proportions.
    if (lastCanvasW > 0 && lastCanvasH > 0 && (w !== lastCanvasW || h !== lastCanvasH) && state.layoutResult) {
      var cam = state.camera;
      var cx = (lastCanvasW / 2 - cam.tx) / cam.scale;
      var cy = (lastCanvasH / 2 - cam.ty) / cam.scale;
      var factor = Math.min(w / lastCanvasW, h / lastCanvasH);
      cam.scale = Math.max(0.05, Math.min(4, cam.scale * factor));
      cam.tx = w / 2 - cx * cam.scale;
      cam.ty = h / 2 - cy * cam.scale;
      if (state.editingInput) positionEditor();
    }
    lastCanvasW = w;
    lastCanvasH = h;
    syncCrumbUp();
    // Exposed for CSS (the touch quick bar sits at the top edge of the canvas).
    document.documentElement.style.setProperty('--canvas-top', Math.round(canvas.getBoundingClientRect().top) + 'px');
  }

  function recompute() {
    state.instTree = MM.buildInstanceTree(state.doc, {});
    if (state.focusInstanceId && !state.instTree.instances[state.focusInstanceId]) state.focusInstanceId = null;
    var tagFilter = null;
    if (state.doc && (state.tagFilterInclude.length || state.tagFilterExclude.length)) {
      tagFilter = MM.filterVisibleNodes(state.doc, {
        includeTags: state.tagFilterInclude,
        excludeTags: state.tagFilterExclude
      });
    }
    if (tagFilter && state.focusInstanceId) {
      var focusInst = state.instTree.instances[state.focusInstanceId];
      if (!focusInst || !tagFilter.visible[focusInst.nodeId]) state.focusInstanceId = null;
    }
    state.view = MM.applyView(state.doc, state.instTree, {
      focusInstanceId: state.focusInstanceId,
      depthLimit: state.depthLimit,
      visibleNodes: tagFilter ? tagFilter.visible : null
    });
    var t0 = now();
    state.layoutResult = MM.layout(state.doc, state.view, state.mode);
    state.layoutMs = now() - t0;
    var rc = 0, k;
    for (k in state.view.kindOf) if (state.view.kindOf[k] === 'ref') rc++;
    state.refCount = rc;
    if (state.selectedIid && !state.layoutResult.pos[state.selectedIid]) {
      var home = (state.selectedNodeId && state.doc.nodes[state.selectedNodeId]) ? MM.findHomeInstance(state.doc, state.instTree, state.selectedNodeId) : null;
      state.selectedIid = (home && state.layoutResult.pos[home]) ? home : null;
    }
    if (state.selectedIid) state.selectedNodeId = state.view.nodeOf[state.selectedIid];
    for (var mi in state.multiSel) if (!state.layoutResult.pos[mi]) delete state.multiSel[mi];
    updateCrumb();
    updateHUD();
    updateUndoButtons();
    renderVisit();
  }

  function fitView() {
    if (!state.layoutResult || !state.layoutResult.bounds) return;
    var b = state.layoutResult.bounds, w = canvas.clientWidth, h = canvas.clientHeight, pad = 60;
    var sx = b.w > 0 ? (w - pad * 2) / b.w : 1;
    var sy = b.h > 0 ? (h - pad * 2) / b.h : 1;
    var scale = Math.max(0.05, Math.min(1.4, Math.min(sx, sy)));
    var cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    state.camera.scale = scale;
    state.camera.tx = w / 2 - cx * scale;
    state.camera.ty = h / 2 - cy * scale;
  }

  function centerOnRoot(scale) {
    if (!state.layoutResult || !state.layoutResult.pos) return;
    var root = state.layoutResult.pos[state.view.rootId];
    if (!root) return;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    state.camera.scale = scale || 1;
    state.camera.tx = w / 2 - (root.x + root.w / 2) * state.camera.scale;
    state.camera.ty = h / 2 - root.cy * state.camera.scale;
  }

  function centerOnInstance(iid, minScale) {
    var p = (iid && canvasReady()) ? state.layoutResult.pos[iid] : null;
    if (!p) return;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    var sc = state.camera.scale;
    if (minScale && sc < minScale) sc = minScale;
    state.camera.scale = sc;
    state.camera.tx = w / 2 - (p.x + p.w / 2) * sc;
    state.camera.ty = h / 2 - p.cy * sc;
  }

  // Keep the node visible with minimal panning (no forced centering / no view jump).
  function ensureInstanceVisible(iid, minScale) {
    var p = (iid && canvasReady()) ? state.layoutResult.pos[iid] : null;
    if (!p) return;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (minScale && state.camera.scale < minScale) {
      var mx = w / 2, my = h / 2;
      var wx = (mx - state.camera.tx) / state.camera.scale;
      var wy = (my - state.camera.ty) / state.camera.scale;
      state.camera.scale = minScale;
      state.camera.tx = mx - wx * minScale;
      state.camera.ty = my - wy * minScale;
    }
    var sc = state.camera.scale, margin = 48;
    var left = p.x * sc + state.camera.tx, top = p.y * sc + state.camera.ty;
    var right = left + p.w * sc, bottom = top + p.h * sc;
    var dx = 0, dy = 0;
    if (p.w * sc > w - margin * 2) dx = (w - p.w * sc) / 2 - left;
    else if (left < margin) dx = margin - left;
    else if (right > w - margin) dx = (w - margin) - right;
    if (p.h * sc > h - margin * 2) dy = (h - p.h * sc) / 2 - top;
    else if (top < margin) dy = margin - top;
    else if (bottom > h - margin) dy = (h - margin) - bottom;
    state.camera.tx += dx; state.camera.ty += dy;
    positionEditor();
  }

  // Parent instance of the focused branch ("up one level" in the breadcrumb).
  function crumbParentIid() {
    if (!state.focusInstanceId || !state.doc || !state.instTree) return null;
    var path = MM.computeBreadcrumb(state.doc, state.instTree, state.focusInstanceId);
    return path.length >= 2 ? path[path.length - 2].iid : null;
  }
  // Show the "↑" button at the right end of the navbar only when the breadcrumb
  // overflows its width AND there is an upper level to return to.
  function syncCrumbUp() {
    var btn = document.getElementById('crumbUp');
    if (!btn) return;
    var parent = crumbParentIid();
    var overflow = crumbEl.scrollWidth > crumbEl.clientWidth + 1;
    btn.hidden = !(parent && overflow);
  }
  // Drag-to-scroll for the breadcrumb on mouse/pen (touch uses native horizontal
  // panning). A drag beyond a few pixels suppresses the click on the segment.
  var crumbDrag = null, crumbDragged = false, suppressCrumbClick = false;
  crumbEl.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    crumbDrag = { id: e.pointerId, x: e.clientX, left: crumbEl.scrollLeft };
    crumbDragged = false;
  });
  crumbEl.addEventListener('pointermove', function (e) {
    if (!crumbDrag || e.pointerId !== crumbDrag.id) return;
    var dx = e.clientX - crumbDrag.x;
    if (!crumbDragged && Math.abs(dx) > 3) {
      crumbDragged = true;
      crumbEl.classList.add('dragging');
      // Capture only once a real drag starts: capturing on pointerdown would
      // retarget the following click to #crumb and break segment activation.
      try { crumbEl.setPointerCapture(e.pointerId); } catch (err) {}
    }
    if (crumbDragged) {
      crumbEl.scrollLeft = crumbDrag.left - dx;
      if (e.cancelable) e.preventDefault();
    }
  });
  function endCrumbDrag(e) {
    if (!crumbDrag || (e && e.pointerId != null && e.pointerId !== crumbDrag.id)) return;
    crumbDrag = null;
    crumbEl.classList.remove('dragging');
    // A real drag suppresses the click that the browser fires after pointerup;
    // a plain click (no movement) still activates the breadcrumb segment.
    suppressCrumbClick = crumbDragged;
    crumbDragged = false;
    if (suppressCrumbClick) setTimeout(function () { suppressCrumbClick = false; }, 0);
  }
  crumbEl.addEventListener('pointerup', endCrumbDrag);
  crumbEl.addEventListener('pointercancel', endCrumbDrag);
  crumbEl.addEventListener('click', function (e) {
    if (suppressCrumbClick) { e.stopPropagation(); e.preventDefault(); suppressCrumbClick = false; }
  }, true);
  var lastCrumbKey = '';
  function updateCrumb() {
    crumbEl.innerHTML = '';
    function seg(label, cls, onClick) { var s = document.createElement('span'); s.className = cls; s.textContent = label; if (onClick) s.addEventListener('click', onClick); crumbEl.appendChild(s); }
    function sep() { var s = document.createElement('span'); s.className = 'sep'; s.textContent = '›'; crumbEl.appendChild(s); }
    if (!state.focusInstanceId) {
      var root = state.doc && state.doc.nodes ? state.doc.nodes[state.doc.rootId] : null;
      var rootText = root ? (root.text || T('中心主题')) : '';
      if (root) seg(rootText, 'cur');
      syncCrumbUp();
      if (lastCrumbKey !== 'root:' + rootText) {
        lastCrumbKey = 'root:' + rootText;
        crumbEl.scrollLeft = crumbEl.scrollWidth;
      }
      return;
    }
    var path = MM.computeBreadcrumb(state.doc, state.instTree, state.focusInstanceId);
    for (var i = 0; i < path.length; i++) {
      (function (node, last) {
        var label = (node.kind === 'ref' ? '↗ ' : '') + node.text;
        if (last) seg(label, 'cur');
        else seg(label, 'seg', function () { setFocus(node.iid); });
        if (!last) sep();
      })(path[i], i === path.length - 1);
    }
    syncCrumbUp();
    // When the focused path changes, start scrolled to the current node (right
    // end); the visitor can swipe/drag left to reach any ancestor level.
    var key = path.map(function (p) { return p.iid; }).join('>');
    if (key !== lastCrumbKey) {
      lastCrumbKey = key;
      crumbEl.scrollLeft = crumbEl.scrollWidth;
    }
  }

  function updateHUD() {
    var vis = state.view ? state.view.order.length : 0;
    var inst = state.instTree ? state.instTree.order.length : 0;
    var total = state.doc ? Object.keys(state.doc.nodes).length : 0;
    var selCount = (state.selectedIid ? 1 : 0) + Object.keys(state.multiSel || {}).length;
    var online = state.remoteUsers ? state.remoteUsers.length : 0;
    var saveMap = { idle: T('未保存'), saving: T('保存中…'), saved: T('已保存'), error: T('保存失败'), offline: T('离线') };
    var saveText = state.readOnly ? '' : (saveMap[state.saveStatus] || '');
    var roText = state.readOnly ? T(' · 只读预览') + (state.previewSnapshot ? ' v' + state.previewSnapshot.seq : '') : '';
    var filterText = tagFilterActive() ? T(' · 标签过滤 {n}', { n: state.tagFilterInclude.length + state.tagFilterExclude.length }) : '';
    var modeText = state.mode === 'balanced' ? T('平衡图') : T('逻辑图');
    hudEl.textContent = T('{mode} · 可见实例 {vis}/{inst} · 节点 {nodes} · 引用 {refs} · 选中 {sel} · 在线 {online} · 布局 {ms}ms · {fps} fps · v{version}', {
      mode: modeText, vis: vis, inst: inst, nodes: total, refs: state.refCount,
      sel: selCount, online: online, ms: state.layoutMs.toFixed(1), fps: fps, version: APP_VERSION
    }) + filterText + (saveText ? ' · ' + saveText : '') + roText;
    // Send our selection whenever the selected node OR its label changes, so the
    // presence panel never lags behind the canvas (e.g. after creating/renaming).
    if (state.ws && state.ws.readyState === 1) {
      var ps = currentPresenceSelection();
      if (presenceKey(ps) !== (state.lastPresenceKey || '')) sendPresence();
    }
    syncQuickbar();
    updateRibbon();
  }

  // ---------------------- touch quick action bar ----------------------
  // Touch devices get a bottom bar with the most common node actions while a
  // node is selected (desktop keeps the menu bar and keyboard shortcuts).
  var quickbarBuilt = false;
  function ensureQuickbar() {
    if (!quickbarEl || quickbarBuilt) return;
    quickbarBuilt = true;
    var defs = [
      ['qbRename', '重命名', function () { startRename(); }],
      ['qbChild', '子节点', function () { addChildToSelected(); }],
      ['qbSibling', '同级', function () { addSiblingToSelected(); }],
      ['qbDelete', '删除', function () { deleteSelected(); }],
      ['qbMore', '更多…', function () {
        if (state.selectedIid) openMoreSheet(state.selectedIid);
      }]
    ];
    for (var i = 0; i < defs.length; i++) {
      (function (def) {
        var b = document.createElement('button');
        b.type = 'button';
        b.id = def[0];
        b.textContent = T(def[1]);
        b.addEventListener('click', function (ev) { ev.stopPropagation(); def[2](); });
        quickbarEl.appendChild(b);
      })(defs[i]);
    }
  }
  function syncQuickbar() {
    if (!quickbarEl) return;
    var touchUi = document.documentElement.classList.contains('touch-ui');
    var show = touchUi && canvasReady() && !state.readOnly && !!state.selectedIid && !state.editingInput;
    if (!show) { quickbarEl.hidden = true; return; }
    ensureQuickbar();
    var isRoot = state.selectedNodeId === state.doc.rootId;
    var sibling = document.getElementById('qbSibling');
    var del = document.getElementById('qbDelete');
    if (sibling) sibling.disabled = isRoot;
    if (del) del.disabled = isRoot;
    quickbarEl.hidden = false;
  }

  // ------------------------------ drawing ------------------------------
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  // Truncate a single line so it fits the node's inner width. The caller sets
  // ctx.font before calling (used for the tag line).
  function fitCanvasText(text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    var s = String(text);
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
  }

  function draw() {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!state.layoutResult || !state.doc) return;
    if (state.editingInput) positionEditor();
    var cam = state.camera, L = state.layoutResult, V = state.view;
    ctx.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * cam.tx, dpr * cam.ty);

    ctx.lineWidth = 1.5;
    for (var i = 0; i < L.edges.length; i++) {
      var e = L.edges[i], dx = Math.max(20, Math.abs(e.x2 - e.x1) * 0.5);
      ctx.strokeStyle = e.kind === 'ref' ? '#a855f7' : '#94a3b8';
      ctx.setLineDash(e.kind === 'ref' ? [5, 4] : []);
      ctx.beginPath(); ctx.moveTo(e.x1, e.y1);
      if (e.dir > 0) ctx.bezierCurveTo(e.x1 + dx, e.y1, e.x2 - dx, e.y2, e.x2, e.y2);
      else ctx.bezierCurveTo(e.x1 - dx, e.y1, e.x2 + dx, e.y2, e.x2, e.y2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.font = '13px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    for (var iid in L.pos) {
      var p = L.pos[iid];
      var node = state.doc.nodes[V.nodeOf[iid]];
      if (!node) continue;
      var isRef = V.kindOf[iid] === 'ref';
      var isSel = isSelected(iid);
      var isFocus = state.focusInstanceId === iid;
      roundRect(p.x, p.y, p.w, p.h, 8);
      ctx.fillStyle = isSel ? '#dbeafe' : (isRef ? '#faf5ff' : '#ffffff');
      ctx.fill();
      ctx.setLineDash(isRef ? [5, 4] : []);
      ctx.lineWidth = (isSel || isFocus) ? 2 : 1;
      ctx.strokeStyle = isSel ? '#2563eb' : (isFocus ? '#16a34a' : (isRef ? '#a855f7' : '#cbd5e1'));
      ctx.stroke();
      ctx.setLineDash([]);

      var lines = wrapNodeLines(node.text);
      var tagList = MM.nodeTags(node);
      var contentH = lines.length * 20 + (tagList.length ? 15 : 0);
      var contentTop = p.cy - contentH / 2;
      ctx.fillStyle = isRef ? '#6b21a8' : '#0f172a';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      var startY = contentTop + 10;
      for (var li = 0; li < lines.length; li++) ctx.fillText((li === 0 && isRef ? '↗ ' : '') + lines[li], p.x + 12, startY + li * 20);

      if (node.post && String(node.post).trim()) {
        ctx.fillStyle = isRef ? '#a855f7' : '#94a3b8';
        ctx.textAlign = 'right';
        ctx.fillText('▤', p.x + p.w - 6, p.cy);
        ctx.textAlign = 'left';
      }

      if (tagList.length) {
        ctx.save();
        ctx.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillStyle = isRef ? '#a855f7' : '#0284c7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        var tagText = fitCanvasText(tagList.join(' · '), p.w - 24);
        ctx.fillText(tagText, p.x + 12, contentTop + lines.length * 20 + 7);
        ctx.restore();
      }

      if (V.hasHidden[iid]) {
        var cx = p.dir < 0 ? (p.x - 8) : (p.x + p.w + 8);
        ctx.beginPath(); ctx.arc(cx, p.cy, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#94a3b8'; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = '9px sans-serif';
        ctx.fillText('+', cx, p.cy + 0.5);
        ctx.font = '13px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
      }
    }

    if (state.remoteUsers && state.remoteUsers.length) {
      for (var ui = 0; ui < state.remoteUsers.length; ui++) {
        var ru = state.remoteUsers[ui];
        if (!ru.selection || !ru.selection.nodeId) continue;
        var sel = ru.selection;
        // A node can appear more than once (its home instance plus every
        // reference copy). Prefer the exact instance the peer selected; fall
        // back to any visible instance of that node (old peers send no iid, or
        // the selected instance may be hidden by collapse/filter/depth here).
        var rIid = null;
        if (sel.iid && L.pos[sel.iid] && V.nodeOf[sel.iid] === sel.nodeId) rIid = sel.iid;
        if (!rIid) {
          for (var ri in L.pos) {
            if (V.nodeOf[ri] === sel.nodeId) { rIid = ri; break; }
          }
        }
        if (!rIid) continue;
        var rp = L.pos[rIid];
        ctx.setLineDash([]); ctx.lineWidth = 2; ctx.strokeStyle = ru.color || '#2563eb';
        roundRect(rp.x - 3, rp.y - 3, rp.w + 6, rp.h + 6, 10); ctx.stroke();
        ctx.fillStyle = ru.color || '#2563eb'; ctx.font = '10px -apple-system, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.fillText(ru.name || '', rp.x - 2, rp.y - 5);
      }
    }
    if (state.dragTargetIid && L.pos[state.dragTargetIid]) {
      var dp = L.pos[state.dragTargetIid];
      ctx.setLineDash([4, 4]); ctx.lineWidth = 2; ctx.strokeStyle = '#16a34a';
      roundRect(dp.x - 4, dp.y - 4, dp.w + 8, dp.h + 8, 10); ctx.stroke(); ctx.setLineDash([]);
    }
    if (state.box) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var bx = Math.min(state.box.x0, state.box.x1), by = Math.min(state.box.y0, state.box.y1);
      var bw = Math.abs(state.box.x1 - state.box.x0), bh = Math.abs(state.box.y1 - state.box.y0);
      ctx.fillStyle = 'rgba(37,99,235,0.08)'; ctx.fillRect(bx, by, bw, bh);
      ctx.setLineDash([4, 3]); ctx.lineWidth = 1; ctx.strokeStyle = '#2563eb'; ctx.strokeRect(bx, by, bw, bh); ctx.setLineDash([]);
    }
  }

  // ------------------------------ events ------------------------------
  function screenToWorld(sx, sy) { var c = state.camera; return { x: (sx - c.tx) / c.scale, y: (sy - c.ty) / c.scale }; }
  function localXY(ev) { var r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }
  // A document can be missing or not laid out yet (login screen, document
  // switch, fetch in flight, deleted doc). Canvas input must be a no-op then,
  // otherwise handlers dereference state.layoutResult / state.view = null.
  function canvasReady() {
    return !!(state.doc && state.view && state.layoutResult && state.layoutResult.pos);
  }
  function setFocus(iid) {
    state.focusInstanceId = iid;
    if (iid) { state.selectedIid = iid; state.selectedNodeId = state.view.nodeOf[iid]; state.multiSel = {}; }
    recompute();
    if (iid) fitView(); else centerOnRoot(0.85);
    if (iid) {
      var nid = state.instTree.instances[iid] ? state.instTree.instances[iid].nodeId : state.view.nodeOf[iid];
      recordVisit(nid, iid);
    }
  }
  function zoomAt(sx, sy, factor) {
    var c = state.camera;
    var wx = (sx - c.tx) / c.scale, wy = (sy - c.ty) / c.scale;
    c.scale = Math.max(0.05, Math.min(4, c.scale * factor));
    c.tx = sx - wx * c.scale; c.ty = sy - wy * c.scale;
    positionEditor();
  }

  // ---------------------- selection helpers ----------------------
  function setSelOnly(iid) {
    state.selectedIid = iid || null;
    state.selectedNodeId = iid ? state.view.nodeOf[iid] : null;
    state.multiSel = {};
  }
  function isSelected(iid) { return iid === state.selectedIid || !!state.multiSel[iid]; }
  function toggleSel(iid) {
    if (iid === state.selectedIid) {
      var next = null;
      for (var k in state.multiSel) { next = k; break; }
      state.selectedIid = next;
      state.selectedNodeId = next ? state.view.nodeOf[next] : null;
      if (next) delete state.multiSel[next];
    } else if (state.multiSel[iid]) {
      delete state.multiSel[iid];
    } else if (!state.selectedIid) {
      state.selectedIid = iid; state.selectedNodeId = state.view.nodeOf[iid];
    } else {
      state.multiSel[iid] = true;
    }
    updateHUD();
  }
  function selectedNodeIds() {
    var out = {};
    if (state.selectedIid && state.view.nodeOf[state.selectedIid]) out[state.view.nodeOf[state.selectedIid]] = true;
    for (var k in state.multiSel) if (state.view.nodeOf[k]) out[state.view.nodeOf[k]] = true;
    return out;
  }

  // ---------------------- pointer: pan / box-select / drag ----------------------
  var ptr = null;
  canvas.addEventListener('mousedown', function (e) {
    if (e.button !== 0 && e.button !== 1) return;
    if (state.editingInput) state.editingInput.blur();
    e.preventDefault();
    if (!canvasReady()) { ptr = null; return; }
    var p = localXY(e), w = screenToWorld(p.x, p.y);
    ptr = { startClientX: e.clientX, startClientY: e.clientY, startPxX: p.x, startPxY: p.y, lastX: e.clientX, lastY: e.clientY, moved: false, mode: null };
    if (e.button === 1 || state.spaceDown) { ptr.mode = 'pan'; canvas.classList.add('dragging'); return; }
    if (e.metaKey || e.altKey) { ptr.mode = 'box'; if (!e.shiftKey) setSelOnly(null); updateHUD(); return; }
    var hit = MM.hitTest(state.layoutResult, w.x, w.y);
    var additive = e.shiftKey || e.ctrlKey;
    if (hit) {
      ptr.iid = hit; ptr.nodeId = state.view.nodeOf[hit];
      if (additive) { toggleSel(hit); ptr.mode = null; return; }
      if (!isSelected(hit)) setSelOnly(hit);
      else { state.selectedIid = hit; state.selectedNodeId = state.view.nodeOf[hit]; }
      ptr.mode = state.readOnly ? null : 'node';
      updateHUD();
      recordVisit(state.view.nodeOf[hit], hit);
    } else {
      ptr.mode = 'pan';
      canvas.classList.add('dragging');
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (!document.getElementById('postPage').hidden) return; // don't hijack keys inside post editor
    var ae = document.activeElement;
    var tag = (ae && ae.tagName) || '';
    var editable = !!(ae && (ae.isContentEditable || (ae.closest && ae.closest('.post-editor'))));
    if (e.code === 'Space' && !state.editingInput && !editable && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'BUTTON') {
      state.spaceDown = true; e.preventDefault();
    }
  });
  document.addEventListener('keyup', function (e) { if (e.code === 'Space') state.spaceDown = false; });
  window.addEventListener('mousemove', function (e) {
    if (!ptr) return;
    if (!ptr.moved && (Math.abs(e.clientX - ptr.startClientX) + Math.abs(e.clientY - ptr.startClientY) > 4)) ptr.moved = true;
    if (ptr.mode === 'pan') {
      state.camera.tx += (e.clientX - ptr.lastX); state.camera.ty += (e.clientY - ptr.lastY);
    } else if (ptr.mode === 'node' && ptr.moved) {
      var p = localXY(e), w = screenToWorld(p.x, p.y);
      var over = canvasReady() ? MM.hitTest(state.layoutResult, w.x, w.y) : null;
      state.dragDrop = computeDrop(ptr.nodeId, over);
      state.dragTargetIid = state.dragDrop ? state.dragDrop.targetIid : null;
      canvas.classList.add('dragging');
    } else if (ptr.mode === 'box' && ptr.moved) {
      var bp = localXY(e);
      state.box = { x0: ptr.startPxX, y0: ptr.startPxY, x1: bp.x, y1: bp.y };
    }
    ptr.lastX = e.clientX; ptr.lastY = e.clientY;
  });
  window.addEventListener('mouseup', function () {
    if (!ptr) return;
    var mode = ptr.mode, moved = ptr.moved;
    if (mode === 'node' && moved) doDrop(ptr.nodeId);
    else if (mode === 'box' && moved) finalizeBox();
    state.box = null; state.dragDrop = null; state.dragTargetIid = null;
    ptr = null; canvas.classList.remove('dragging');
    updateHUD();
  });
  canvas.addEventListener('dblclick', function (e) {
    if (!canvasReady()) return;
    var p = localXY(e), w = screenToWorld(p.x, p.y);
    var hit = MM.hitTest(state.layoutResult, w.x, w.y);
    if (hit) setFocus(hit);
  });

  function finalizeBox() {
    var b = state.box; if (!b) return;
    var L = state.layoutResult;
    if (!L || !L.pos) { setSelOnly(null); return; }
    var a = screenToWorld(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1));
    var z = screenToWorld(Math.max(b.x0, b.x1), Math.max(b.y0, b.y1));
    var hits = [];
    for (var iid in L.pos) {
      var q = L.pos[iid];
      if (q.x < z.x && q.x + q.w > a.x && q.y < z.y && q.y + q.h > a.y) hits.push(iid);
    }
    if (!hits.length) { setSelOnly(null); return; }
    state.selectedIid = hits[0]; state.selectedNodeId = state.view.nodeOf[hits[0]]; state.multiSel = {};
    for (var i = 1; i < hits.length; i++) state.multiSel[hits[i]] = true;
    updateHUD();
  }
  function computeDrop(dragNodeId, overIid) {
    if (!overIid) return null;
    var overNodeId = state.view.nodeOf[overIid];
    if (!overNodeId || overNodeId === dragNodeId) return null;
    var drag = state.doc.nodes[dragNodeId], over = state.doc.nodes[overNodeId];
    if (!drag || !over) return null;
    if (over.parentId && drag.parentId && over.parentId === drag.parentId) {
      if (!MM.canMove(state.doc, dragNodeId, over.parentId)) return null;
      return { ok: true, parentId: over.parentId, siblingOf: overNodeId, targetIid: overIid };
    }
    if (!MM.canMove(state.doc, dragNodeId, overNodeId)) return null;
    return { ok: true, parentId: overNodeId, siblingOf: null, targetIid: overIid };
  }
  function doDrop(dragNodeId) {
    if (state.readOnly) return;
    var d = state.dragDrop; if (!d || !d.ok) return;
    var parentIid = d.targetIid, newIndex = null;
    if (d.siblingOf) {
      parentIid = state.instTree.instances[d.targetIid] ? state.instTree.instances[d.targetIid].parentIid : null;
      var kids = state.doc.nodes[d.parentId].children;
      var oldIndex = kids.indexOf(dragNodeId), tIndex = kids.indexOf(d.siblingOf);
      if (oldIndex >= 0 && oldIndex < tIndex) tIndex--;
      newIndex = tIndex + 1;
    }
    var before = MM.cloneDoc(state.doc);
    if (!MM.moveNode(state.doc, dragNodeId, d.parentId, newIndex)) return;
    commitMutation(before);
    recompute();
    state.multiSel = {};
    if (!selectNewChild(parentIid, dragNodeId)) {
      var home = MM.findHomeInstance(state.doc, state.instTree, dragNodeId);
      if (home) { state.selectedIid = home; state.selectedNodeId = dragNodeId; }
    }
    updateHUD();
  }

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    hideMenu();
    var p = localXY(e);
    zoomAt(p.x, p.y, e.deltaY < 0 ? 1.1 : 1 / 1.1);
  }, { passive: false });

  // Safari trackpad pinch -> zoom the canvas (not the whole page).
  var pinchStartScale = 1;
  canvas.addEventListener('gesturestart', function (e) { e.preventDefault(); pinchStartScale = state.camera.scale; });
  canvas.addEventListener('gesturechange', function (e) {
    e.preventDefault();
    var p = localXY(e);
    var target = pinchStartScale * (e.scale || 1);
    zoomAt(p.x, p.y, target / state.camera.scale);
  });
  canvas.addEventListener('gestureend', function (e) { e.preventDefault(); });
  // iOS Safari ignores user-scalable=no, so stop its page pinch-zoom gesture on
  // touch UI for everything that is not the canvas (headers, menus, modals, dock).
  document.addEventListener('gesturestart', function (e) {
    if (e.target === canvas) return;
    if (document.documentElement.classList.contains('touch-ui')) e.preventDefault();
  });
  document.addEventListener('gesturechange', function (e) {
    if (e.target === canvas) return;
    if (document.documentElement.classList.contains('touch-ui')) e.preventDefault();
  });

  // ---------------------- touch: pan / tap / pinch ----------------------
  // Mobile browsers fire touch events instead of the mouse events above (and
  // #c sets touch-action: none so the page does not scroll either). One finger
  // drags the canvas, a tap selects a node (double tap focuses its branch),
  // two fingers pinch-zoom around their midpoint.
  var touchState = null;
  var lastTap = { at: 0, iid: null };
  function touchZoomAt(clientX, clientY, factor) {
    var rect = canvas.getBoundingClientRect();
    zoomAt(clientX - rect.left, clientY - rect.top, factor);
  }
  var LONG_PRESS_MS = 480;
  function cancelLongPress(ts) {
    if (ts && ts.longTimer) { clearTimeout(ts.longTimer); ts.longTimer = null; }
  }
  // A long press without movement opens the same node menu a right click does,
  // as a bottom action sheet (the browser context menu is unreliable on touch).
  function openLongPressMenu(ts) {
    if (!canvasReady()) return;
    var rect = canvas.getBoundingClientRect();
    var w = screenToWorld(ts.startX - rect.left, ts.startY - rect.top);
    var hit = MM.hitTest(state.layoutResult, w.x, w.y);
    if (hit) {
      setSelOnly(hit);
      recordVisit(state.view.nodeOf[hit], hit);
      updateHUD();
      showSheet(buildNodeMenu(hit), iidClientRect(hit));
    } else {
      showSheet(buildCanvasMenu(), { x: ts.startX, y: ts.startY });
    }
    if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) {} }
  }
  function beginPinch(e) {
    if (touchState) cancelLongPress(touchState);
    var t0 = e.touches[0], t1 = e.touches[1];
    touchState = {
      mode: 'pinch',
      dist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY) || 1,
      midX: (t0.clientX + t1.clientX) / 2,
      midY: (t0.clientY + t1.clientY) / 2,
      moved: true
    };
    canvas.classList.add('dragging');
  }
  canvas.addEventListener('touchstart', function (e) {
    if (!e.touches.length) return;
    e.preventDefault(); // also suppresses the synthetic mouse events after a tap
    sawTouchInput = true;
    document.documentElement.classList.add('touch-ui');
    hideMenu();
    if (state.editingInput) state.editingInput.blur();
    if (!canvasReady()) { touchState = null; return; }
    if (e.touches.length >= 2) { beginPinch(e); return; }
    var t = e.touches[0];
    touchState = {
      mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY,
      startTime: now(), moved: false, longTimer: null
    };
    var ts = touchState;
    ts.longTimer = setTimeout(function () {
      ts.longTimer = null;
      if (!touchState || touchState !== ts || ts.moved) return;
      ts.mode = 'menu';
      canvas.classList.remove('dragging');
      openLongPressMenu(ts);
    }, LONG_PRESS_MS);
  }, { passive: false });
  canvas.addEventListener('touchmove', function (e) {
    if (!touchState || !e.touches.length) return;
    e.preventDefault();
    if (touchState.mode === 'menu') return;
    if (touchState.mode === 'pinch' && e.touches.length >= 2) {
      var t0 = e.touches[0], t1 = e.touches[1];
      var dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY) || touchState.dist;
      var midX = (t0.clientX + t1.clientX) / 2;
      var midY = (t0.clientY + t1.clientY) / 2;
      state.camera.tx += midX - touchState.midX;
      state.camera.ty += midY - touchState.midY;
      if (touchState.dist > 0) touchZoomAt(midX, midY, dist / touchState.dist);
      touchState.dist = dist || 1; touchState.midX = midX; touchState.midY = midY;
      return;
    }
    if (touchState.mode === 'pan' && e.touches.length === 1) {
      var t = e.touches[0];
      if (!touchState.moved && (Math.abs(t.clientX - touchState.startX) + Math.abs(t.clientY - touchState.startY) > 6)) {
        touchState.moved = true;
        cancelLongPress(touchState);
        canvas.classList.add('dragging');
      }
      if (touchState.moved) {
        state.camera.tx += t.clientX - touchState.lastX;
        state.camera.ty += t.clientY - touchState.lastY;
      }
      touchState.lastX = t.clientX; touchState.lastY = t.clientY;
    }
  }, { passive: false });
  canvas.addEventListener('touchend', function (e) {
    if (!touchState) return;
    e.preventDefault();
    cancelLongPress(touchState);
    if (e.touches.length >= 2) { beginPinch(e); return; }
    if (e.touches.length === 1) {
      // One finger lifted after a pinch: keep panning with the remaining one.
      var rest = e.touches[0];
      touchState = {
        mode: 'pan', startX: rest.clientX, startY: rest.clientY, lastX: rest.clientX, lastY: rest.clientY,
        startTime: now(), moved: true, longTimer: null
      };
      return;
    }
    var wasTap = touchState.mode === 'pan' && !touchState.moved;
    var tapX = touchState.startX, tapY = touchState.startY;
    touchState = null;
    canvas.classList.remove('dragging');
    if (!wasTap || !canvasReady()) return;
    var rect = canvas.getBoundingClientRect();
    var w = screenToWorld(tapX - rect.left, tapY - rect.top);
    var hit = MM.hitTest(state.layoutResult, w.x, w.y);
    if (!hit) { setSelOnly(null); updateHUD(); return; }
    var hitNodeId = state.view.nodeOf[hit];
    var at = now();
    if (lastTap.iid === hit && at - lastTap.at < 350) {
      // Double tap mirrors desktop double click: focus the branch.
      lastTap = { at: 0, iid: null };
      setFocus(hit);
      return;
    }
    lastTap = { at: at, iid: hit };
    setSelOnly(hit);
    recordVisit(hitNodeId, hit);
    updateHUD();
  }, { passive: false });
  canvas.addEventListener('touchcancel', function () {
    if (touchState) cancelLongPress(touchState);
    touchState = null;
    state.box = null; state.dragDrop = null; state.dragTargetIid = null;
    canvas.classList.remove('dragging');
  });

  // --------------------------- context menu ---------------------------
  // True while the open touch sheet is the global "≡" menu, so a second tap on
  // the ≡ button closes it instead of rebuilding it.
  var menuOpenedByBtn = false;
  // Timestamp of the last backdrop-triggered close: a browser that still delivers
  // the tap's click after the backdrop vanished must not reopen the sheet.
  var backdropClosedAt = 0;
  function hideSubmenu() {
    if (!menu2El) return;
    menu2El.hidden = true;
    menu2El.innerHTML = '';
    menu2El.style.maxHeight = '';
    menu2El.style.maxWidth = '';
    var active = menuEl.querySelector('.item.sub-active');
    if (active) active.classList.remove('sub-active');
  }
  function hideMenu() {
    hideSubmenu();
    menuOpenedByBtn = false;
    menuEl.hidden = true;
    menuEl.innerHTML = '';
    menuEl.classList.remove('sheet', 'touch-menu');
    menuEl.style.maxHeight = '';
    if (sheetBackdropEl) sheetBackdropEl.hidden = true;
  }
  function fillMenuInto(el, items) {
    el.innerHTML = '';
    for (var i = 0; i < items.length; i++) {
      (function (it) {
        if (it.sep) { var s = document.createElement('div'); s.className = 'sep'; el.appendChild(s); return; }
        var d = document.createElement('div');
        d.className = 'item' + (it.header ? ' header' : '') + (it.disabled ? ' disabled' : '') + (it.checked ? ' checked' : '');
        d.textContent = (it.checked ? '✓ ' : '') + it.label + (it.arrow ? ' ›' : '');
        if (it.disabled) d.setAttribute('aria-disabled', 'true');
        else if (!it.header) {
          d.addEventListener('click', function (ev) {
            ev.stopPropagation();
            // Cascading category: keep the first menu open and show its items
            // in the panel to the right.
            if (it.submenu) { openFlyoutSubmenu(el, d, it.submenu()); return; }
            var fn = it.action;
            hideMenu();
            if (fn) fn();
          });
        }
        el.appendChild(d);
      })(items[i]);
    }
  }
  function fillMenu(items) { fillMenuInto(menuEl, items); }
  // Right-hand second-level panel for a cascading touch menu.
  function openFlyoutSubmenu(parentEl, itemEl, subItems) {
    if (!menu2El || parentEl !== menuEl) return;
    fillMenuInto(menu2El, subItems);
    menu2El.classList.add('touch-menu', 'submenu');
    menu2El.style.maxHeight = '';
    menu2El.style.maxWidth = '';
    menu2El.style.left = '0px'; menu2El.style.top = '0px';
    menu2El.hidden = false;
    var pr = menuEl.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var gap = 2, margin = 8;
    var availRight = vw - margin - (pr.right + gap);
    menu2El.style.maxWidth = Math.max(150, Math.floor(availRight)) + 'px';
    var r = menu2El.getBoundingClientRect();
    var x = pr.right + gap;
    if (x + r.width > vw - margin) x = vw - margin - r.width;
    if (x < margin) x = margin;
    var y = pr.top;
    var availH = vh - margin - y;
    if (r.height > availH) {
      menu2El.style.maxHeight = Math.max(120, Math.floor(availH)) + 'px';
      r = menu2El.getBoundingClientRect();
    }
    if (y + r.height > vh - margin) y = Math.max(margin, vh - margin - r.height);
    menu2El.style.left = x + 'px'; menu2El.style.top = y + 'px';
    var prev = menuEl.querySelector('.item.sub-active');
    if (prev) prev.classList.remove('sub-active');
    if (itemEl) itemEl.classList.add('sub-active');
  }
  function showMenu(clientX, clientY, items) {
    hideSubmenu();
    menuOpenedByBtn = false;
    fillMenu(items);
    menuEl.classList.remove('sheet', 'touch-menu');
    menuEl.style.maxHeight = '';
    if (sheetBackdropEl) sheetBackdropEl.hidden = true;
    menuEl.hidden = false;
    menuEl.style.left = '0px'; menuEl.style.top = '0px';
    var r = menuEl.getBoundingClientRect();
    var x = clientX, y = clientY;
    if (x + r.width > window.innerWidth - 8) x = window.innerWidth - r.width - 8;
    if (y + r.height > window.innerHeight - 8) y = window.innerHeight - r.height - 8;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    menuEl.style.left = x + 'px'; menuEl.style.top = y + 'px';
  }
  // Client-space rectangle of a layout instance (used to anchor touch menus).
  function iidClientRect(iid) {
    var p = state.layoutResult && state.layoutResult.pos && state.layoutResult.pos[iid];
    if (!p) return null;
    var r = canvas.getBoundingClientRect();
    var c = state.camera;
    return {
      left: r.left + p.x * c.scale + c.tx,
      top: r.top + p.y * c.scale + c.ty,
      width: p.w * c.scale,
      height: p.h * c.scale
    };
  }
  // Touch menu: thumb-sized rows anchored just below the node (or above when the
  // lower half is too tight, e.g. near the bottom edge / virtual keyboard).
  // `anchor` is a rect from iidClientRect, or a point { x, y } for empty canvas.
  function showSheet(items, anchor) {
    hideSubmenu();
    menuOpenedByBtn = false;
    fillMenu(items);
    menuEl.classList.add('touch-menu');
    menuEl.classList.remove('sheet');
    menuEl.style.left = '0px'; menuEl.style.top = '0px';
    menuEl.style.maxHeight = '';
    menuEl.hidden = false;
    var r = menuEl.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var gap = 6, margin = 8;
    var x, y;
    if (anchor && typeof anchor.width === 'number') {
      var belowY = anchor.top + anchor.height + gap;
      var aboveY = anchor.top - gap;
      var spaceBelow = vh - margin - belowY;
      var spaceAbove = aboveY - margin;
      if (spaceBelow >= r.height) {
        y = belowY;
      } else if (spaceAbove >= r.height) {
        y = aboveY - r.height;
      } else {
        // Neither side fits the full menu: pick the roomier side and cap the
        // height there (it scrolls) instead of clamping on top of the node.
        var useBelow = spaceBelow >= spaceAbove;
        var room = Math.max(120, Math.floor(useBelow ? spaceBelow : spaceAbove));
        menuEl.style.maxHeight = room + 'px';
        r = menuEl.getBoundingClientRect();
        y = useBelow ? belowY : aboveY - r.height;
      }
      x = anchor.left + anchor.width / 2 - r.width / 2;
    } else {
      x = anchor && typeof anchor.x === 'number' ? anchor.x - r.width / 2 : vw / 2;
      y = anchor && typeof anchor.y === 'number' ? anchor.y + gap : vh / 2;
      if (y + r.height > vh - margin) {
        var up = (anchor && typeof anchor.y === 'number' ? anchor.y : vh / 2) - gap - r.height;
        if (up >= margin) y = up;
      }
    }
    if (x + r.width > vw - margin) x = vw - r.width - margin;
    if (x < margin) x = margin;
    if (y + r.height > vh - margin) y = vh - r.height - margin;
    if (y < margin) y = margin;
    menuEl.style.left = x + 'px'; menuEl.style.top = y + 'px';
    if (sheetBackdropEl) sheetBackdropEl.hidden = false;
  }
  if (sheetBackdropEl) {
    // Close on finger-down and consume the gesture, so the browser does not
    // synthesize a click onto whatever is underneath once the backdrop hides.
    sheetBackdropEl.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return; // mouse keeps the mousedown path
      if (e.cancelable) e.preventDefault();
      hideMenu();
      backdropClosedAt = now();
    });
    sheetBackdropEl.addEventListener('touchstart', function (e) {
      if (e.cancelable) e.preventDefault();
      hideMenu();
      backdropClosedAt = now();
    }, { passive: false });
    sheetBackdropEl.addEventListener('click', function () { hideMenu(); backdropClosedAt = now(); });
  }
  // Items for a long-press / right-click on empty canvas.
  function buildCanvasMenu() {
    var items = [{ header: true, label: T('画布') }, { label: T('适配视图'), action: fitView }];
    if (state.focusInstanceId) items.push({ label: T('返回全部'), action: function () { setFocus(null); } });
    if (state.readOnly) items.push({ label: T('返回当前文档'), action: exitPreview });
    return items;
  }
  // Home instance of a node (via normal parent chain from root).
  function findHomeInstance(nodeId) { return MM.findHomeInstance(state.doc, state.instTree, nodeId); }
  function buildNodeMenu(instanceId) {
    var nodeId = state.view.nodeOf[instanceId];
    var node = state.doc.nodes[nodeId];
    var home = findHomeInstance(nodeId);
    function choose() { setSelOnly(instanceId); }
    if (state.readOnly) {
      var ro = [];
      ro.push({ label: T('只看这个分支'), action: function () { setFocus(instanceId); } });
      if (home && home !== instanceId) ro.push({ label: T('打开原始节点'), action: function () { setFocus(home); } });
      if (node.post && String(node.post).trim()) ro.push({ label: T('查看帖子…'), action: function () { choose(); openPostEditor(nodeId); } });
      var roTags = MM.nodeTags(node);
      if (roTags.length) roTags = roTags.slice(0, 3).concat(roTags.length > 3 ? [T('等 {n} 个', { n: roTags.length })] : []);
      if (roTags.length) ro.push({ label: T('标签：{tags}', { tags: roTags.join(TAG_SEP) }), disabled: true });
      else ro.push({ label: T('标签：无'), disabled: true });
      ro.push({ label: T('复制节点文本'), action: function () { copyText(node.text); } });
      if (state.focusInstanceId) ro.push({ label: T('返回全部'), action: function () { setFocus(null); } });
      ro.push({ sep: true });
      ro.push({ label: T('返回当前文档'), action: exitPreview });
      return ro;
    }
    var items = [];
    items.push({ label: T('新增子节点 (Tab)'), action: function () { choose(); addChildToSelected(); } });
    items.push({ label: T('新增引用子节点 (Shift+Tab)'), action: function () { choose(); openRefModal(); } });
    if (nodeId !== state.doc.rootId) {
      items.push({ label: T('新增同级节点 (Enter)'), action: function () { choose(); addSiblingToSelected(); } });
      items.push({ label: T('删除节点 (Delete)'), action: function () { choose(); deleteSelected(); } });
    }
    items.push({ label: T('重命名 (F2)'), action: function () { choose(); startRename(); } });
    items.push({ label: T('编辑详情…'), action: function () { choose(); openPostEditor(nodeId); } });
    var menuTags = MM.nodeTags(node);
    var tagMenuLabel = T('标签…');
    if (menuTags.length) {
      var shown = menuTags.slice(0, 3).join(TAG_SEP) + (menuTags.length > 3 ? T('等 {n} 个', { n: menuTags.length }) : '');
      tagMenuLabel = T('标签：{tags}', { tags: shown });
    }
    items.push({ label: tagMenuLabel, action: function () { choose(); openTagModal(nodeId); } });
    items.push({ sep: true });
    items.push({ label: T('复制子树 (⌘C)'), action: function () { choose(); copySelected(); } });
    items.push({ label: T('粘贴为子节点 (⌘V)'), disabled: !state.clipboardData, action: function () { choose(); pasteIntoSelected(); } });
    if (nodeId !== state.doc.rootId) items.push({ label: T('剪切子树 (⌘X)'), action: function () { choose(); cutSelected(); } });
    items.push({ sep: true });
    items.push({ label: T('只看这个分支'), action: function () { setFocus(instanceId); } });
    items.push({ label: node.collapsed ? T('展开子树') : T('折叠子树'), action: function () { var before = MM.cloneDoc(state.doc); node.collapsed = !node.collapsed; commitMutation(before); recompute(); } });
    if (home && home !== instanceId) {
      items.push({ sep: true });
      items.push({ label: T('打开原始节点'), action: function () { setFocus(home); } });
    }
    if (state.focusInstanceId) {
      items.push({ sep: true });
      items.push({ label: T('返回全部'), action: function () { setFocus(null); } });
    }
    return items;
  }
  canvas.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    if (state.editingInput) state.editingInput.blur();
    if (!canvasReady()) { hideMenu(); return; }
    var p = localXY(e), w = screenToWorld(p.x, p.y);
    var hit = MM.hitTest(state.layoutResult, w.x, w.y);
    if (hit) {
      setSelOnly(hit); updateHUD();
      showMenu(e.clientX, e.clientY, buildNodeMenu(hit));
    } else {
      showMenu(e.clientX, e.clientY, buildCanvasMenu());
    }
  });
  // A touch tap dispatches a synthetic mousedown before its click. Targets in
  // either panel must not close the menu here, otherwise hideSubmenu() empties
  // #ctxmenu2 mid-tap and the browser never delivers the click to its item.
  document.addEventListener('mousedown', function (e) {
    if (menuEl.contains(e.target)) return;
    if (menu2El && menu2El.contains(e.target)) return;
    // The ≡ button toggles: its click handler closes an open global menu, so the
    // mousedown that precedes that click must not hide the menu first.
    if (e.target && e.target.closest && e.target.closest('#mobileMenuBtn')) return;
    hideMenu();
  });
  document.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return; // ignore IME composition keys
    if (!document.getElementById('refModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeRefModal(); }
      return;
    }
    if (!document.getElementById('tagModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeTagModal(); }
      return;
    }
    if (!document.getElementById('tagFilterModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeTagFilterModal(); }
      return;
    }
    if (!document.getElementById('searchModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeSearchModal(); }
      return;
    }
    if (!document.getElementById('postPage').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closePostEditor(); }
      return;
    }
    if (!document.getElementById('diffPage').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeDiffPage(); }
      return;
    }
    if (!document.getElementById('feedbackModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeFeedbackModal(); }
      return;
    }
    if (!document.getElementById('aiSummaryModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeAISummary(); }
      return;
    }
    if (!document.getElementById('aiMindmapModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeAIMindmap(); }
      return;
    }
    if (state.aiOpen && e.key === 'Escape') { e.preventDefault(); closeAIPanel(); return; }
    if (!document.getElementById('snapshotModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeSnapshotModal(); }
      return;
    }
    if (!document.getElementById('newDocModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeNewDocModal(); }
      return;
    }
    if (!document.getElementById('shareModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeShareModal(); }
      return;
    }
    if (!document.getElementById('docsModal').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeDocsModal(); }
      return;
    }
    var tag = (document.activeElement && document.activeElement.tagName) || '';
    // Keyboard shortcuts act on the current canvas projection; ignore them
    // while no document is loaded/laid out (login, document switch, fetch).
    if (!state.doc || !state.view || !state.layoutResult) return;
    if (state.readOnly) {
      if (e.key === 'Escape' && tag !== 'INPUT' && tag !== 'TEXTAREA') { e.preventDefault(); exitPreview(); }
      return;
    }
    if (state.editingInput || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    // A shortcut is a canvas action: dismiss any open context/toolbar menu.
    hideMenu();
    if (e.shiftKey && e.key === 'Tab') { e.preventDefault(); openRefModal(); return; }
    if (tag === 'BUTTON') return;
    var meta = e.metaKey || e.ctrlKey;
    if (meta && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (meta && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
    if (meta && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); openSearchModal(); return; }
    if (meta && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); copySelected(); return; }
    if (meta && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); pasteIntoSelected(); return; }
    if (meta && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); cutSelected(); return; }
    if (e.key === 'Tab') { e.preventDefault(); addChildToSelected(); return; }
    if (e.key === 'Enter') { e.preventDefault(); addSiblingToSelected(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); return; }
    if (e.key === 'F2') { e.preventDefault(); startRename(); return; }
    if (e.key === 'Escape') { hideMenu(); closeRefModal(); closeSnapshotsPanel(); return; }
  });
  window.addEventListener('resize', hideMenu);


  // --------------------------- editing ops ---------------------------
  // Undo/redo availability is shared by the toolbar buttons and the edit menu.
  function undoState() {
    if (state.crdtActive) {
      return {
        canUndo: !!(state.yUndo && state.yUndo.canUndo()),
        canRedo: !!(state.yUndo && state.yUndo.canRedo())
      };
    }
    return {
      canUndo: !!(state.history && state.history.canUndo()),
      canRedo: !!(state.history && state.history.canRedo())
    };
  }
  function updateUndoButtons() {
    var u = document.getElementById('undoBtn'), r = document.getElementById('redoBtn');
    if (!u || !r) return;
    var s = undoState();
    u.disabled = state.readOnly || !s.canUndo;
    r.disabled = state.readOnly || !s.canRedo;
  }
  function scheduleSave(immediate) {
    if (state.readOnly) return;
    if (state.crdtActive) return;
    if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; }
    if (immediate) { doSave(); return; }
    state.saveTimer = setTimeout(function () { state.saveTimer = null; doSave(); }, 800);
  }
  function flushPendingSave() {
    if (state.readOnly) return Promise.resolve();
    if (state.crdtActive) return crdtFlush();
    if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; return doSave(); }
    return state.savePromise || Promise.resolve();
  }
  function doSave() {
    if (state.crdtActive) return Promise.resolve();
    if (!state.doc || state.readOnly) return Promise.resolve();
    state.saveStatus = 'saving'; updateHUD();
    var p = fetch(docApi() + '/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': state.clientId || '', 'X-Conn-Id': state.connId || '' },
      body: JSON.stringify({ schemaVersion: 1, content: state.doc })
    }).then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) { if (j && typeof j.revision === 'number') state.revision = j.revision; state.saveStatus = 'saved'; updateHUD(); })
      .catch(function () { state.saveStatus = 'error'; updateHUD(); });
    state.savePromise = p;
    p.then(function () { if (state.savePromise === p) state.savePromise = null; }, function () { if (state.savePromise === p) state.savePromise = null; });
    return p;
  }
  function commitMutation(before) {
    if (state.readOnly) return;
    if (state.crdtActive) { crdtSyncLocal(); updateHUD(); return; }
    state.history.record(before); scheduleSave();
  }
  function selectNewChild(parentIid, nodeId) {
    var pick = null;
    var pos = (state.layoutResult && state.layoutResult.pos) || {};
    if (parentIid && state.instTree && state.instTree.instances[parentIid]) {
      var kids = state.instTree.instances[parentIid].children;
      for (var i = 0; i < kids.length; i++) {
        if (state.instTree.instances[kids[i]].nodeId === nodeId) { pick = kids[i]; break; }
      }
    }
    if (!pick || !pos[pick]) {
      var home = (state.doc && state.instTree) ? MM.findHomeInstance(state.doc, state.instTree, nodeId) : null;
      if (home && pos[home]) pick = home;
    }
    if (pick && !pos[pick]) pick = null;
    if (!pick) { state.selectedIid = null; state.selectedNodeId = nodeId; state.multiSel = {}; updateHUD(); return false; }
    state.selectedIid = pick; state.selectedNodeId = nodeId; state.multiSel = {};
    ensureInstanceVisible(pick, 0.85);
    updateHUD();
    renderVisit();
    return true;
  }
  function addChildToSelected() {
    if (state.readOnly || !state.history) return;
    var parentIid = state.selectedIid || state.view.rootId;
    var parentNodeId = state.selectedIid ? state.selectedNodeId : (state.view.nodeOf[state.view.rootId] || state.doc.rootId);
    var before = MM.cloneDoc(state.doc);
    var newId = MM.addChild(state.doc, parentNodeId, T('新节点'));
    if (!newId) return;
    commitMutation(before);
    recompute();
    if (selectNewChild(parentIid, newId)) startRename();
  }
  function addSiblingToSelected() {
    if (state.readOnly || !state.history) return;
    var nodeId = state.selectedNodeId;
    if (!nodeId || nodeId === state.doc.rootId) return;
    var selIid = state.selectedIid;
    var parentIid = (selIid && state.instTree.instances[selIid]) ? state.instTree.instances[selIid].parentIid : null;
    var before = MM.cloneDoc(state.doc);
    var newId = MM.addSibling(state.doc, nodeId, T('新节点'));
    if (!newId) return;
    commitMutation(before);
    recompute();
    if (selectNewChild(parentIid, newId)) startRename();
  }
  function deleteSelected() {
    if (state.readOnly || !state.history) return;
    var ids = selectedNodeIds();
    var keys = Object.keys(ids);
    if (!keys.length) return;
    var delCount = 0;
    for (var d = 0; d < keys.length; d++) if (keys[d] !== state.doc.rootId) delCount++;
    if (delCount >= 20 && !window.confirm(T('将删除 {n} 个节点，且不可恢复。建议先保存一个快照。继续？', { n: delCount }))) return;
    var before = MM.cloneDoc(state.doc), any = false;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] === state.doc.rootId) continue;
      if (MM.deleteNode(state.doc, keys[i])) any = true;
    }
    if (!any) return;
    commitMutation(before);
    setSelOnly(null);
    recompute();
  }
  function copySelected() {
    var nid = state.selectedNodeId;
    if (!nid || !state.doc.nodes[nid]) return;
    state.clipboardData = MM.serializeSubtree(state.doc, nid);
  }
  function fallbackCopyText(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    try { ta.select(); document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }
  function copyText(text) {
    text = String(text == null ? '' : text);
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { fallbackCopyText(text); });
    } else fallbackCopyText(text);
  }
  function pasteIntoSelected() {
    if (state.readOnly) return;
    var data = state.clipboardData;
    if (!data) return;
    var targetNodeId = state.selectedNodeId || state.doc.rootId;
    var parentIid = state.selectedIid || state.view.rootId;
    var before = MM.cloneDoc(state.doc);
    var newId = MM.insertSerialized(state.doc, targetNodeId, data);
    if (!newId) return;
    commitMutation(before);
    recompute();
    state.multiSel = {};
    if (!selectNewChild(parentIid, newId)) {
      var home = MM.findHomeInstance(state.doc, state.instTree, newId);
      if (home) { state.selectedIid = home; state.selectedNodeId = newId; }
    }
    updateHUD();
  }
  function cutSelected() {
    if (state.readOnly) return;
    var nid = state.selectedNodeId;
    if (!nid || nid === state.doc.rootId) return;
    state.clipboardData = MM.serializeSubtree(state.doc, nid);
    deleteSelected();
  }
  function undo() {
    if (state.readOnly) return;
    if (state.crdtActive) { if (state.yUndo && state.yUndo.canUndo()) state.yUndo.undo(); return; }
    if (!state.history) return;
    var prev = state.history.undo(state.doc); if (!prev) return; state.doc = prev; recompute(); scheduleSave();
  }
  function redo() {
    if (state.readOnly) return;
    if (state.crdtActive) { if (state.yUndo && state.yUndo.canRedo()) state.yUndo.redo(); return; }
    if (!state.history) return;
    var next = state.history.redo(state.doc); if (!next) return; state.doc = next; recompute(); scheduleSave();
  }
  function positionEditor() {
    if (!state.editingInput) return;
    var layer = document.getElementById('editLayer');
    if (!layer) return;
    var rect = canvas.getBoundingClientRect();
    layer.style.left = rect.left + 'px';
    layer.style.top = rect.top + 'px';
    layer.style.width = rect.width + 'px';
    layer.style.height = rect.height + 'px';
    layer.style.transform = 'translate(' + state.camera.tx + 'px,' + state.camera.ty + 'px) scale(' + state.camera.scale + ')';
    layer.scrollLeft = 0; layer.scrollTop = 0;
  }
  // On phones the virtual keyboard covers the lower half of the viewport: pan
  // the camera so the inline input stays in the still-visible upper part.
  function panNodeIntoViewForEdit(iid) {
    if (!state.layoutResult || !state.layoutResult.pos) return;
    var p = state.layoutResult.pos[iid];
    if (!p) return;
    var c = state.camera;
    var vw = canvas.clientWidth || window.innerWidth;
    var vh = canvas.clientHeight || window.innerHeight;
    var sx = p.x * c.scale + c.tx, sy = p.y * c.scale + c.ty;
    var sw = p.w * c.scale, sh = p.h * c.scale;
    var margin = 12, topSafe = 56, bottomSafe = vh * 0.5;
    if (sx < margin) c.tx += margin - sx;
    else if (sx + sw > vw - margin) c.tx -= (sx + sw) - (vw - margin);
    if (sy < topSafe) c.ty += topSafe - sy;
    else if (sy + sh > bottomSafe) c.ty -= (sy + sh) - bottomSafe;
    positionEditor();
  }
  function startRename() {
    if (state.readOnly || state.editingInput || !state.selectedIid) return;
    if (!canvasReady()) return;
    var iid = state.selectedIid, p = state.layoutResult.pos[iid];
    if (!p) return;
    var nodeId = state.view.nodeOf[iid], node = state.doc.nodes[nodeId];
    var layer = document.getElementById('editLayer');
    if (!layer) return;
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'inline-edit'; inp.value = node.text;
    inp.style.left = p.x + 'px'; inp.style.top = p.y + 'px';
    inp.style.width = p.w + 'px'; inp.style.height = p.h + 'px';
    inp.style.fontSize = '13px';
    inp.style.lineHeight = Math.max(10, p.h - 4) + 'px';
    layer.appendChild(inp);
    state.editingInput = inp; state.editingIid = iid;
    positionEditor();
    syncQuickbar();
    var done = false;
    function finish(save) {
      if (done) return; done = true;
      var val = inp.value;
      if (inp.parentNode) inp.parentNode.removeChild(inp);
      state.editingInput = null; state.editingIid = null;
      syncQuickbar();
      if (save && val !== node.text) {
        var before = MM.cloneDoc(state.doc);
        MM.setText(state.doc, nodeId, val);
        if (nodeId === state.doc.rootId) {
          state.docTitle = String(val || '').trim() || T('未命名');
          updateDocChrome();
        }
        commitMutation(before);
        recompute();
      } else { updateHUD(); }
    }
    inp.addEventListener('compositionstart', function () { inp._composing = true; });
    inp.addEventListener('compositionend', function () { setTimeout(function () { inp._composing = false; }, 0); });
    inp.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229 || inp._composing) return; // IME: Enter confirms composition
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', function () { finish(true); });
    try { inp.focus({ preventScroll: true }); } catch (e) { inp.focus(); }
    inp.select();
    if (document.documentElement.classList.contains('touch-ui')) panNodeIntoViewForEdit(iid);
    requestAnimationFrame(positionEditor);
  }

  // --------------------------- visit history ---------------------------
  function recordVisit(nodeId, iid) {
    if (state.suppressVisitRecord) return;
    if (!nodeId || !state.doc.nodes[nodeId]) return;
    var h = state.visitHistory;
    if (h.length && h[0].nodeId === nodeId && h[0].iid === (iid || null)) { h[0].ts = Date.now(); renderVisit(); return; }
    h.unshift({ nodeId: nodeId, iid: iid || null, text: state.doc.nodes[nodeId].text, ts: Date.now() });
    if (h.length > 30) h.length = 30;
    renderVisit();
  }
  function renderVisit() {
    var list = document.getElementById('visitList');
    if (!list || !state.visitHistory) return;
    list.innerHTML = '';
    var h = state.visitHistory;
    if (!h.length) {
      var e = document.createElement('div'); e.className = 'visit-empty'; e.textContent = T('暂无访问记录'); list.appendChild(e); return;
    }
    var curNode = state.selectedNodeId;
    for (var i = 0; i < h.length; i++) {
      (function (entry) {
        var exists = !!state.doc.nodes[entry.nodeId];
        var text = exists ? state.doc.nodes[entry.nodeId].text : entry.text;
        var isRef = entry.iid && state.instTree && state.instTree.instances[entry.iid] && state.instTree.instances[entry.iid].kind === 'ref';
        var row = document.createElement('div');
        row.className = 'visit-item' + (entry.nodeId === curNode ? ' current' : '') + (exists ? '' : ' disabled');
        row.title = text;
        row.textContent = (isRef ? '↗ ' : '') + text;
        if (exists) row.addEventListener('click', function () { gotoVisit(entry); });
        list.appendChild(row);
      })(h[i]);
    }
  }
  function gotoVisit(entry) {
    if (!state.doc.nodes[entry.nodeId]) return;
    var prevSuppress = state.suppressVisitRecord;
    state.suppressVisitRecord = true;   // clicking history must NOT modify history
    try {
      var iid = entry.iid;
      if (iid && state.instTree && state.instTree.instances[iid]) {
        if (canvasReady() && state.layoutResult.pos[iid]) {
          state.selectedIid = iid; state.selectedNodeId = entry.nodeId; state.multiSel = {};
          centerOnInstance(iid, 0.85); updateHUD();
        } else { setFocus(iid); }
      } else {
        var home = (state.doc && state.instTree) ? MM.findHomeInstance(state.doc, state.instTree, entry.nodeId) : null;
        if (home) {
          if (canvasReady() && state.layoutResult.pos[home]) {
            state.selectedIid = home; state.selectedNodeId = entry.nodeId; state.multiSel = {};
            centerOnInstance(home, 0.85); updateHUD();
          } else { setFocus(home); }
        }
      }
    } finally {
      state.suppressVisitRecord = prevSuppress;
    }
    renderVisit();   // only refresh current highlight; order unchanged
  }
  function visitBack() {
    var h = state.visitHistory, cur = state.selectedNodeId;
    for (var i = 1; i < h.length; i++) { if (h[i].nodeId !== cur) { gotoVisit(h[i]); return; } }
  }

  // --------------------------- reference modal ---------------------------
  function refParentNow() { return state.selectedNodeId || state.doc.rootId; }
  function homePathText(nodeId) {
    var parts = [], cur = state.doc.nodes[nodeId], guard = 0;
    while (cur && guard++ < 500) { parts.unshift(cur.text); cur = cur.parentId ? state.doc.nodes[cur.parentId] : null; }
    var s = parts.join(' › ');
    return s.length > 48 ? '…' + s.slice(s.length - 47) : s;
  }
  function openRefModal() {
    if (state.readOnly || !state.doc) return;
    if (state.editingInput) state.editingInput.blur();
    state.refParentNodeId = refParentNow();
    state.refPendingTargetId = null;
    var parent = state.doc.nodes[state.refParentNodeId];
    document.getElementById('refTitle').textContent = T('添加引用节点 · 挂到「{parent}」', { parent: parent ? parent.text : T('根') });
    document.getElementById('refSearch').value = '';
    renderRefResults('');
    document.getElementById('refModal').hidden = false;
    var inp = document.getElementById('refSearch');
    inp.focus(); inp.select();
  }
  function closeRefModal() {
    hideModal('refModal');
    state.refPendingTargetId = null;
  }
  function renderRefResults(keyword) {
    var box = document.getElementById('refResults');
    var confirmBtn = document.getElementById('refConfirm');
    box.innerHTML = '';
    var parent = state.refParentNodeId;
    var list = MM.searchNodes(state.doc, keyword, 80);
    if (!list.length) {
      var e = document.createElement('div'); e.className = 'empty'; e.textContent = T('没有匹配的节点'); box.appendChild(e);
    }
    for (var i = 0; i < list.length; i++) {
      (function (item) {
        var ok = MM.canReference(state.doc, parent, item.id);
        var row = document.createElement('div');
        row.className = 'result' + (ok ? '' : ' disabled') + (state.refPendingTargetId === item.id ? ' active' : '');
        var t = document.createElement('div'); t.className = 't'; t.textContent = item.text;
        if (!ok) { var b = document.createElement('span'); b.className = 'badge'; b.textContent = T('不可引用'); t.appendChild(b); }
        var p = document.createElement('div'); p.className = 'p'; p.textContent = homePathText(item.id);
        row.appendChild(t); row.appendChild(p);
        if (ok) row.addEventListener('click', function () { chooseRefTarget(item.id); });
        box.appendChild(row);
      })(list[i]);
    }
    confirmBtn.disabled = !state.refPendingTargetId;
  }
  function chooseRefTarget(nodeId) {
    state.refPendingTargetId = nodeId;
    renderRefResults(document.getElementById('refSearch').value);
    var home = (state.doc && state.instTree) ? MM.findHomeInstance(state.doc, state.instTree, nodeId) : null;
    if (home && canvasReady() && state.layoutResult.pos[home]) {
      state.selectedIid = home; state.selectedNodeId = nodeId; state.multiSel = {};
      centerOnInstance(home, 0.85);
      updateHUD();
      recordVisit(nodeId, home);
    } else if (home) {
      setFocus(home);
    }
  }
  function confirmRef() {
    if (state.readOnly) return;
    var target = state.refPendingTargetId, parent = state.refParentNodeId;
    if (!target || !MM.canReference(state.doc, parent, target)) return;
    var before = MM.cloneDoc(state.doc);
    MM.addReference(state.doc, parent, target);
    commitMutation(before);
    closeRefModal();
    recompute();
    var pIid = MM.findHomeInstance(state.doc, state.instTree, parent);
    if (pIid) {
      var kids = state.instTree.instances[pIid].children;
      for (var i = kids.length - 1; i >= 0; i--) {
        var c = kids[i];
        if (state.instTree.instances[c].kind === 'ref' && state.instTree.instances[c].nodeId === target && state.layoutResult && state.layoutResult.pos[c]) {
          state.selectedIid = c; state.selectedNodeId = target; state.multiSel = {}; centerOnInstance(c, 0.85); recordVisit(target, c); break;
        }
      }
    }
    updateHUD();
  }

  // --------------------------- tag modal (P5) ---------------------------
  function tagNode() { return state.tagNodeId && state.doc ? state.doc.nodes[state.tagNodeId] : null; }
  function openTagModal(nodeId) {
    nodeId = nodeId || state.selectedNodeId;
    if (!nodeId || !state.doc || !state.doc.nodes[nodeId]) return;
    if (state.editingInput) state.editingInput.blur();
    state.tagNodeId = nodeId;
    state.tagBefore = state.readOnly ? null : MM.cloneDoc(state.doc);
    state.tagDirty = false;
    state.tagResults = [];
    var node = state.doc.nodes[nodeId];
    var title = document.getElementById('tagTitle');
    if (title) title.textContent = T('标签 · {name}', { name: node.text || T('节点') });
    var input = document.getElementById('tagInput');
    if (input) { input.value = ''; input.disabled = !!state.readOnly; }
    var hint = document.getElementById('tagHint');
    if (hint) hint.textContent = state.readOnly
      ? T('只读预览，只能查看标签。')
      : T('从下方结果点「使用」把标签应用到当前节点；输入新名称可「添加标签并使用」。搜索时可用 #标签 包含、No 标签 排除。');
    renderTagApplied();
    renderTagResults('');
    var modal = document.getElementById('tagModal');
    if (modal) modal.hidden = false;
    if (!state.readOnly && input) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
  }
  function closeTagModal() {
    var modal = document.getElementById('tagModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    var node = tagNode();
    var changed = false;
    if (state.tagDirty && state.tagBefore && node) {
      var before = state.tagBefore.nodes[state.tagNodeId];
      var beforeTags = before ? MM.normalizeTags(before.tags) : [];
      var afterTags = MM.normalizeTags(node.tags);
      if (JSON.stringify(beforeTags) !== JSON.stringify(afterTags)) changed = true;
    }
    if (changed) {
      commitMutation(state.tagBefore);
      recompute();
    }
    var input = document.getElementById('tagInput');
    if (input) { input.value = ''; try { input.blur(); } catch (e) {} }
    state.tagNodeId = null; state.tagBefore = null; state.tagDirty = false;
    state.tagResults = [];
    updateHUD();
  }
  function renderTagApplied() {
    var box = document.getElementById('tagApplied');
    if (!box) return;
    box.innerHTML = '';
    var node = tagNode();
    var tags = node ? MM.nodeTags(node) : [];
    if (!tags.length) {
      var empty = document.createElement('span');
      empty.className = 'tag-empty';
      empty.textContent = state.readOnly ? T('暂无标签') : T('还没有标签，可从下方选择或添加');
      box.appendChild(empty);
      return;
    }
    for (var i = 0; i < tags.length; i++) {
      (function (tag) {
        var chip = document.createElement('span');
        chip.className = 'tag-chip';
        var label = document.createElement('span');
        label.className = 'tag-name';
        label.textContent = tag;
        chip.appendChild(label);
        if (!state.readOnly) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tag-remove';
          btn.title = T('删除标签「{tag}」', { tag: tag });
          btn.setAttribute('aria-label', T('删除标签 {tag}', { tag: tag }));
          btn.textContent = '×';
          btn.addEventListener('click', function (ev) { ev.stopPropagation(); removeTag(tag); });
          chip.appendChild(btn);
        }
        box.appendChild(chip);
      })(tags[i]);
    }
  }

  // Results under the tag input. Existing tags are filtered by substring; a
  // typed value that has no exact existing tag gets a first "new tag" row.
  function renderTagResults(keyword) {
    var box = document.getElementById('tagResults');
    if (!box) return;
    box.innerHTML = '';
    state.tagResults = [];
    if (!state.tagNodeId) return;
    if (state.readOnly) {
      var ro = document.createElement('div'); ro.className = 'tag-empty';
      ro.textContent = T('只读预览，只能查看已添加的标签');
      box.appendChild(ro); return;
    }
    var found = MM.tagSuggestionsForNode(state.doc, state.tagNodeId, keyword, 12);
    state.tagResults = found.results;
    if (!state.tagResults.length) {
      var empty = document.createElement('div'); empty.className = 'tag-empty';
      if (found.keyword && found.exact) empty.textContent = T('「{kw}」已添加', { kw: found.keyword });
      else if (found.keyword) empty.textContent = T('没有匹配的标签');
      else empty.textContent = T('暂无其他标签，输入名称后可直接添加');
      box.appendChild(empty); return;
    }
    for (var i = 0; i < state.tagResults.length; i++) {
      (function (item) {
        var row = document.createElement('div');
        row.className = 'tag-result' + (item.isNew ? ' new' : '');
        var name = document.createElement('span');
        name.className = 'tag-result-name';
        name.textContent = item.name;
        var meta = document.createElement('span');
        meta.className = 'tag-result-meta';
        meta.textContent = item.isNew ? T('新标签') : T('已有 {n} 个节点', { n: item.count });
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tag-use';
        btn.textContent = item.isNew ? T('添加标签并使用') : T('使用');
        btn.addEventListener('click', function () { useTag(item.name); });
        row.appendChild(name); row.appendChild(meta); row.appendChild(btn);
        box.appendChild(row);
      })(state.tagResults[i]);
    }
  }
  function useTag(name) {
    if (state.readOnly || !state.tagNodeId) return;
    if (MM.addNodeTag(state.doc, state.tagNodeId, name)) state.tagDirty = true;
    var input = document.getElementById('tagInput');
    if (input) input.value = '';
    renderTagApplied();
    renderTagResults('');
    updateHUD();
    if (input && !state.readOnly) { try { input.focus({ preventScroll: true }); } catch (e) {} }
  }
  function removeTag(tag) {
    if (state.readOnly || !state.tagNodeId) return;
    if (MM.removeNodeTag(state.doc, state.tagNodeId, tag)) {
      state.tagDirty = true;
      renderTagApplied();
      var input = document.getElementById('tagInput');
      renderTagResults(input ? input.value : '');
      updateHUD();
    }
  }
  function onTagInputKeydown(e) {
    var input = document.getElementById('tagInput');
    if (e.isComposing || e.keyCode === 229 || (input && input._composing)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTagModal(); return; }
    if (e.key === 'Backspace' && input && !input.value) {
      var node = tagNode();
      var tags = node ? MM.nodeTags(node) : [];
      if (tags.length) { e.preventDefault(); e.stopPropagation(); removeTag(tags[tags.length - 1]); }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (input && !input.value.trim()) return;
      var first = state.tagResults[0];
      if (first) useTag(first.name);
    }
  }

  // --------------------------- search (locate only) ---------------------------
  function searchSelectedTagNames() { return state.searchIncludeTags.concat(state.searchExcludeTags); }
  function hideSearchTagSuggest() {
    var box = document.getElementById('searchTagSuggest');
    if (box) { box.hidden = true; box.innerHTML = ''; }
    state.searchTagSuggestions = [];
  }
  function renderSearchTagChips() {
    var box = document.getElementById('searchTagChips');
    if (!box) return;
    box.innerHTML = '';
    function addChip(name, exclude) {
      var chip = document.createElement('span');
      chip.className = 'search-tag-chip' + (exclude ? ' exclude' : '');
      chip.title = exclude ? T('不包含：{name}', { name: name }) : T('包含：{name}', { name: name });
      chip.setAttribute('aria-label', exclude ? T('不包含标签 {name}', { name: name }) : T('包含标签 {name}', { name: name }));
      var label = document.createElement('span');
      label.textContent = name;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-remove';
      btn.title = T('删除筛选条件');
      btn.setAttribute('aria-label', T('删除筛选条件 {name}', { name: name }));
      btn.textContent = '×';
      btn.addEventListener('click', function () { removeSearchTag(name, exclude); });
      chip.appendChild(label); chip.appendChild(btn);
      box.appendChild(chip);
    }
    var i;
    for (i = 0; i < state.searchIncludeTags.length; i++) addChip(state.searchIncludeTags[i], false);
    for (i = 0; i < state.searchExcludeTags.length; i++) addChip(state.searchExcludeTags[i], true);
  }
  function resetSearchFilters() {
    state.searchName = '';
    state.searchIncludeTags = [];
    state.searchExcludeTags = [];
    state.searchTagSuggestions = [];
    var name = document.getElementById('searchNameInput');
    if (name) name.value = '';
    var tag = document.getElementById('searchTagInput');
    if (tag) tag.value = '';
    hideSearchTagSuggest();
    renderSearchTagChips();
    renderSearchResults();
  }
  function openSearchModal() {
    if (state.editingInput) state.editingInput.blur();
    resetSearchFilters();
    document.getElementById('searchModal').hidden = false;
    var inp = document.getElementById('searchNameInput');
    inp.focus(); inp.select();
  }
  function closeSearchModal() {
    hideModal('searchModal');
    hideSearchTagSuggest();
  }
  function renderSearchTagSuggestions(keyword) {
    var box = document.getElementById('searchTagSuggest');
    if (!box) return;
    box.innerHTML = '';
    state.searchTagSuggestions = [];
    var raw = String(keyword == null ? '' : keyword).trim();
    if (!raw) { box.hidden = true; return; }
    state.searchTagSuggestions = MM.tagSuggestionsForSearch(state.doc, raw, searchSelectedTagNames(), 8);
    if (!state.searchTagSuggestions.length) {
      var empty = document.createElement('div');
      empty.className = 'tag-empty';
      empty.textContent = T('没有匹配的标签');
      box.appendChild(empty); box.hidden = false; return;
    }
    for (var i = 0; i < state.searchTagSuggestions.length; i++) {
      (function (item) {
        var row = document.createElement('div');
        row.className = 'search-tag-option';
        var name = document.createElement('span');
        name.className = 't-name'; name.textContent = item.name;
        var meta = document.createElement('span');
        meta.className = 't-meta'; meta.textContent = T('已有 {n} 个节点', { n: item.count });
        var inc = document.createElement('button');
        inc.type = 'button'; inc.className = 't-pick include'; inc.textContent = T('包含');
        inc.addEventListener('click', function () { addSearchTag(item.name, false); });
        var exc = document.createElement('button');
        exc.type = 'button'; exc.className = 't-pick exclude'; exc.textContent = T('不包含');
        exc.addEventListener('click', function () { addSearchTag(item.name, true); });
        row.appendChild(name); row.appendChild(meta); row.appendChild(inc); row.appendChild(exc);
        box.appendChild(row);
      })(state.searchTagSuggestions[i]);
    }
    box.hidden = false;
  }
  function addSearchTag(name, exclude) {
    name = String(name == null ? '' : name).replace(/^[#＃]+/, '').trim();
    if (!name) return;
    var key = name.toLowerCase();
    state.searchIncludeTags = state.searchIncludeTags.filter(function (x) { return x.toLowerCase() !== key; });
    state.searchExcludeTags = state.searchExcludeTags.filter(function (x) { return x.toLowerCase() !== key; });
    (exclude ? state.searchExcludeTags : state.searchIncludeTags).push(name);
    var input = document.getElementById('searchTagInput');
    if (input) input.value = '';
    hideSearchTagSuggest();
    renderSearchTagChips();
    renderSearchResults();
    if (input) { try { input.focus({ preventScroll: true }); } catch (e) {} }
  }
  function removeSearchTag(name, exclude) {
    var key = String(name == null ? '' : name).toLowerCase();
    var list = exclude ? state.searchExcludeTags : state.searchIncludeTags;
    var keep = [];
    for (var i = 0; i < list.length; i++) if (list[i].toLowerCase() !== key) keep.push(list[i]);
    if (exclude) state.searchExcludeTags = keep; else state.searchIncludeTags = keep;
    renderSearchTagChips();
    var input = document.getElementById('searchTagInput');
    renderSearchTagSuggestions(input ? input.value : '');
    renderSearchResults();
  }
  function renderSearchFilters(found) {
    var box = document.getElementById('searchFilters');
    if (!box) return;
    box.innerHTML = '';
    if (!found || (!found.keywords.length && !found.includeTags.length && !found.excludeTags.length)) {
      box.hidden = true; return;
    }
    var any = false, i;
    for (i = 0; i < found.keywords.length; i++) {
      var kw = document.createElement('span'); kw.className = 'fchip keyword'; kw.textContent = T('“{kw}”', { kw: found.keywords[i] });
      box.appendChild(kw); any = true;
    }
    for (i = 0; i < found.includeTags.length; i++) {
      var inc = document.createElement('span'); inc.className = 'fchip include'; inc.textContent = '#' + found.includeTags[i];
      box.appendChild(inc); any = true;
    }
    for (i = 0; i < found.excludeTags.length; i++) {
      var exc = document.createElement('span'); exc.className = 'fchip exclude'; exc.textContent = T('不含 {tag}', { tag: found.excludeTags[i] });
      box.appendChild(exc); any = true;
    }
    box.hidden = !any;
  }
  function renderSearchResults() {
    var box = document.getElementById('searchResults');
    if (!box || !state.doc) return;
    box.innerHTML = '';
    var found = MM.searchNodesFiltered(state.doc, {
      name: state.searchName,
      includeTags: state.searchIncludeTags,
      excludeTags: state.searchExcludeTags
    }, 80);
    renderSearchFilters(found);
    var list = found.results;
    if (!list.length) {
      var e = document.createElement('div'); e.className = 'empty'; e.textContent = T('没有匹配的节点'); box.appendChild(e); return;
    }
    for (var i = 0; i < list.length; i++) {
      (function (item) {
        var row = document.createElement('div'); row.className = 'result';
        var t = document.createElement('div'); t.className = 't'; t.textContent = item.text;
        row.appendChild(t);
        if (item.tags && item.tags.length) {
          var tagBox = document.createElement('div'); tagBox.className = 'result-tags';
          for (var ti = 0; ti < item.tags.length; ti++) {
            var chip = document.createElement('span'); chip.className = 'tag-chip'; chip.textContent = '#' + item.tags[ti];
            tagBox.appendChild(chip);
          }
          row.appendChild(tagBox);
        }
        var p = document.createElement('div'); p.className = 'p'; p.textContent = homePathText(item.id);
        row.appendChild(p);
        row.addEventListener('click', function () { chooseSearchResult(item.id); });
        box.appendChild(row);
      })(list[i]);
    }
  }
  // ---------------------- canvas tag filter (view only) ----------------------
  function tagFilterActive() { return state.tagFilterInclude.length > 0 || state.tagFilterExclude.length > 0; }
  function tagFilterSelectedNames() { return state.tagFilterInclude.concat(state.tagFilterExclude); }
  function hideTagFilterSuggest() {
    var box = document.getElementById('tagFilterSuggest');
    if (box) { box.hidden = true; box.innerHTML = ''; }
  }
  function applyTagFilterView() {
    recompute();
    if (state.layoutResult && state.layoutResult.count) fitView();
  }
  function renderTagFilterChips() {
    var box = document.getElementById('tagFilterChips');
    if (!box) return;
    box.innerHTML = '';
    function addChip(name, exclude) {
      var chip = document.createElement('span');
      chip.className = 'search-tag-chip' + (exclude ? ' exclude' : '');
      chip.title = exclude ? T('不包含：{name}', { name: name }) : T('包含：{name}', { name: name });
      var label = document.createElement('span');
      label.textContent = name;
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'tag-remove'; btn.title = T('删除过滤条件');
      btn.setAttribute('aria-label', T('删除过滤条件 {name}', { name: name }));
      btn.textContent = '×';
      btn.addEventListener('click', function () { removeTagFilter(name, exclude, true); });
      chip.appendChild(label); chip.appendChild(btn);
      box.appendChild(chip);
    }
    var i;
    for (i = 0; i < state.tagFilterInclude.length; i++) addChip(state.tagFilterInclude[i], false);
    for (i = 0; i < state.tagFilterExclude.length; i++) addChip(state.tagFilterExclude[i], true);
  }
  function renderTagFilterBar() {
    var bar = document.getElementById('tagFilterBar');
    if (!bar) return;
    bar.innerHTML = '';
    if (!tagFilterActive()) { bar.hidden = true; return; }
    var label = document.createElement('span');
    label.className = 'tag-filter-label';
    label.textContent = T('标签过滤');
    bar.appendChild(label);
    function addChip(name, exclude) {
      var chip = document.createElement('span');
      chip.className = 'search-tag-chip' + (exclude ? ' exclude' : '');
      chip.title = exclude ? T('不包含：{name}', { name: name }) : T('包含：{name}', { name: name });
      var text = document.createElement('span');
      text.textContent = name;
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'tag-remove'; btn.title = T('删除过滤条件');
      btn.setAttribute('aria-label', T('删除过滤条件 {name}', { name: name }));
      btn.textContent = '×';
      btn.addEventListener('click', function () { removeTagFilter(name, exclude, true); });
      chip.appendChild(text); chip.appendChild(btn);
      bar.appendChild(chip);
    }
    var i;
    for (i = 0; i < state.tagFilterInclude.length; i++) addChip(state.tagFilterInclude[i], false);
    for (i = 0; i < state.tagFilterExclude.length; i++) addChip(state.tagFilterExclude[i], true);
    bar.hidden = false;
  }
  function clearTagFilter(refit) {
    state.tagFilterInclude = [];
    state.tagFilterExclude = [];
    var input = document.getElementById('tagFilterInput');
    if (input) input.value = '';
    hideTagFilterSuggest();
    renderTagFilterChips();
    renderTagFilterBar();
    if (refit) applyTagFilterView();
  }
  function openTagFilterModal() {
    if (state.editingInput) state.editingInput.blur();
    renderTagFilterChips();
    var input = document.getElementById('tagFilterInput');
    if (input) input.value = '';
    document.getElementById('tagFilterModal').hidden = false;
    // Offer the document's tags right away (no typing needed to pick one).
    renderTagFilterSuggestions('');
    if (input) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
  }
  function closeTagFilterModal() {
    hideModal('tagFilterModal');
    hideTagFilterSuggest();
  }

  function renderTagFilterSuggestions(keyword) {
    var box = document.getElementById('tagFilterSuggest');
    if (!box) return;
    box.innerHTML = '';
    var raw = String(keyword == null ? '' : keyword).trim();
    var list, i;
    if (raw) {
      list = MM.tagSuggestionsForSearch(state.doc, raw, tagFilterSelectedNames(), 8);
    } else {
      // Empty input: list the document's own tags (most used first) so the
      // filter can be chosen in one click without typing anything.
      list = [];
      var selected = {};
      var names = tagFilterSelectedNames();
      for (i = 0; i < names.length; i++) selected[String(names[i]).toLowerCase()] = true;
      var all = MM.collectTags ? MM.collectTags(state.doc) : [];
      for (i = 0; i < all.length && list.length < 8; i++) {
        if (selected[all[i].name.toLowerCase()]) continue;
        list.push({ name: all[i].name, count: all[i].count });
      }
      if (!list.length) { box.hidden = true; return; }
    }
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'tag-empty';
      empty.textContent = T('没有匹配的标签');
      box.appendChild(empty); box.hidden = false; return;
    }
    for (i = 0; i < list.length; i++) {
      (function (item) {
        var row = document.createElement('div');
        row.className = 'search-tag-option';
        var name = document.createElement('span');
        name.className = 't-name'; name.textContent = item.name;
        var meta = document.createElement('span');
        meta.className = 't-meta'; meta.textContent = T('已有 {n} 个节点', { n: item.count });
        var inc = document.createElement('button');
        inc.type = 'button'; inc.className = 't-pick include'; inc.textContent = T('包含');
        inc.addEventListener('click', function () { addTagFilter(item.name, false); });
        var exc = document.createElement('button');
        exc.type = 'button'; exc.className = 't-pick exclude'; exc.textContent = T('不包含');
        exc.addEventListener('click', function () { addTagFilter(item.name, true); });
        row.appendChild(name); row.appendChild(meta); row.appendChild(inc); row.appendChild(exc);
        box.appendChild(row);
      })(list[i]);
    }
    box.hidden = false;
  }
  function addTagFilter(name, exclude) {
    name = String(name == null ? '' : name).replace(/^[#＃]+/, '').trim();
    if (!name) return;
    var key = name.toLowerCase();
    state.tagFilterInclude = state.tagFilterInclude.filter(function (x) { return x.toLowerCase() !== key; });
    state.tagFilterExclude = state.tagFilterExclude.filter(function (x) { return x.toLowerCase() !== key; });
    (exclude ? state.tagFilterExclude : state.tagFilterInclude).push(name);
    var input = document.getElementById('tagFilterInput');
    if (input) input.value = '';
    renderTagFilterSuggestions('');
    renderTagFilterChips();
    renderTagFilterBar();
    applyTagFilterView();
    if (input) { try { input.focus({ preventScroll: true }); } catch (e) {} }
  }
  function removeTagFilter(name, exclude, refit) {
    var key = String(name == null ? '' : name).toLowerCase();
    var list = exclude ? state.tagFilterExclude : state.tagFilterInclude;
    var keep = [];
    for (var i = 0; i < list.length; i++) if (list[i].toLowerCase() !== key) keep.push(list[i]);
    if (exclude) state.tagFilterExclude = keep; else state.tagFilterInclude = keep;
    renderTagFilterChips();
    renderTagFilterBar();
    var input = document.getElementById('tagFilterInput');
    if (input) renderTagFilterSuggestions(input.value);
    if (refit) applyTagFilterView();
  }

  // Find a node in the current view (any placement), else focus its home
  // instance, then select + center it. Returns the instance id or null.
  function selectNode(nodeId) {
    if (!nodeId || !state.doc || !state.doc.nodes[nodeId] || !state.layoutResult || !state.view) return null;
    var pick = null, iid;
    for (iid in state.layoutResult.pos) {
      if (state.view.nodeOf[iid] === nodeId) { pick = iid; break; }
    }
    if (!pick) {
      var home = MM.findHomeInstance(state.doc, state.instTree, nodeId);
      if (!home) return null;
      pick = home;
      if (!state.layoutResult.pos[pick]) setFocus(pick);
    }
    if (!state.layoutResult.pos[pick]) return null;
    state.selectedIid = pick; state.selectedNodeId = nodeId; state.multiSel = {};
    centerOnInstance(pick, 0.85);
    recordVisit(nodeId, pick);
    updateHUD();
    renderVisit();
    return pick;
  }
  function chooseSearchResult(nodeId) {
    closeSearchModal();
    selectNode(nodeId);
  }
  function uploadPostImage(file) {
    return new Promise(function (resolve, reject) {
      // Images are stored on the server and billed to the instance, which is why
      // the sandbox cannot upload: say so instead of failing with a bare 403.
      if (state.isGuest) { reject(new Error(T('试用模式不支持上传图片，注册后可用'))); return; }
      var reader = new FileReader();
      reader.onload = function () {
        fetch(docApi() + '/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: file && file.name, dataUrl: reader.result })
        }).then(function (r) { if (!r.ok) throw new Error('upload ' + r.status); return r.json(); })
          .then(function (j) { if (j && j.url) resolve(j.url); else reject(new Error('no url')); })
          .catch(reject);
      };
      reader.onerror = function () { reject(new Error('read error')); };
      reader.readAsDataURL(file);
    });
  }
  window.__mmOpenSearch = openSearchModal;

  // --------------------------- node post editor (Milkdown) ---------------------------
  function loadMilkdown() {
    if (window.MyMilkdown) return Promise.resolve(true);
    if (state.milkdownPromise) return state.milkdownPromise;
    state.milkdownPromise = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = './vendor/milkdown.js';
      s.onload = function () { resolve(!!window.MyMilkdown); };
      s.onerror = function () { resolve(false); };
      document.body.appendChild(s);
    });
    return state.milkdownPromise;
  }
  function openPostEditor(nodeId) {
    nodeId = nodeId || state.selectedNodeId;
    if (!nodeId || !state.doc.nodes[nodeId]) return;
    if (state.editingInput) state.editingInput.blur();
    state.postNodeId = nodeId;
    state.postBefore = MM.cloneDoc(state.doc);
    state.postDirty = false;
    var node = state.doc.nodes[nodeId];
    document.getElementById('postTitle').textContent = node.text || T('帖子');
    document.getElementById('postStatus').textContent = state.readOnly ? T('只读预览') : '';
    document.getElementById('postFallback').value = node.post || '';
    document.getElementById('postPage').classList.toggle('readonly', state.readOnly);
    document.getElementById('postPage').hidden = false;
    // Paint the overlay + placeholder first: mounting Milkdown is heavy, and
    // doing it in the same tick would leave the overlay blank until it finishes.
    showPostLoading();
    setTimeout(function () {
      if (state.postNodeId !== nodeId) return; // closed or swapped before we got here
      mountPost(node.post || '');
    }, 0);
  }
  function showPostLoading() {
    var host = document.getElementById('postEditor'), fb = document.getElementById('postFallback');
    if (host) { host.hidden = false; host.innerHTML = '<div class="post-loading">' + T('正在加载编辑器…') + '</div>'; }
    if (fb) fb.hidden = true;
  }
  function mountPost(markdown) {
    if (state.postEditor && state.postEditor.destroy) { try { state.postEditor.destroy(); } catch (e) {} state.postEditor = null; }
    var seq = ++state.postMountSeq;
    if (window.MyMilkdown) { mountMilkdownNow(markdown, seq); return; }
    // The bundle is still downloading/parsing; keep the placeholder visible so
    // the user sees that something is happening instead of a blank card.
    showPostLoading();
    loadMilkdown().then(function (ok) {
      if (state.postNodeId == null || seq !== state.postMountSeq) return; // closed/reopened while loading
      if (ok) mountMilkdownNow(markdown, seq); else showPostFallback(markdown);
    });
  }
  function mountMilkdownNow(markdown, seq) {
    if (seq != null && seq !== state.postMountSeq) return;
    var host = document.getElementById('postEditor'), fb = document.getElementById('postFallback');
    host.innerHTML = '';
    if (fb) fb.hidden = true;
    try {
      window.MyMilkdown.mount(host, markdown, onPostChange, uploadPostImage).then(function (inst) {
        if (seq != null && seq !== state.postMountSeq) { try { if (inst && inst.destroy) inst.destroy(); } catch (e) {} return; }
        state.postEditor = inst;
        applyPostReadOnly();
        setTimeout(function () { var pm = document.querySelector('#postEditor .ProseMirror'); if (pm && !state.readOnly) pm.focus(); }, 60);
      }).catch(function () { if (seq == null || seq === state.postMountSeq) showPostFallback(markdown); });
    } catch (e) { if (seq == null || seq === state.postMountSeq) showPostFallback(markdown); }
  }
  function applyPostReadOnly() {
    var page = document.getElementById('postPage');
    if (!page) return;
    page.classList.toggle('readonly', state.readOnly);
    var pm = document.querySelector('#postEditor .ProseMirror');
    if (pm) pm.setAttribute('contenteditable', state.readOnly ? 'false' : 'true');
    var fb = document.getElementById('postFallback');
    if (fb) fb.readOnly = state.readOnly;
  }
  function showPostFallback(markdown) {
    var host = document.getElementById('postEditor'), fb = document.getElementById('postFallback');
    host.hidden = true; fb.hidden = false; fb.value = markdown || '';
    fb.readOnly = state.readOnly;
    fb.oninput = function () { onPostChange(fb.value); };
    if (!state.readOnly) fb.focus();
    applyPostReadOnly();
  }
  function onPostChange(md) {
    if (state.readOnly || !state.postNodeId) return;
    var node = state.doc.nodes[state.postNodeId]; if (!node) return;
    node.post = md;
    state.postDirty = true;
    var st = document.getElementById('postStatus'); if (st) st.textContent = T('自动保存中…');
    if (state.crdtActive) crdtSyncLocal(); else scheduleSave();
    setTimeout(function () { var s2 = document.getElementById('postStatus'); if (s2 && state.postNodeId) s2.textContent = T('已自动保存'); }, 600);
  }
  function closePostEditor(skipSave) {
    var page = document.getElementById('postPage');
    if (!page || page.hidden) return;
    if (state.postEditor && state.postEditor.destroy) { try { state.postEditor.destroy(); } catch (e) {} }
    state.postEditor = null;
    if (!skipSave && state.postDirty && state.postBefore) {
      if (state.crdtActive) crdtSyncLocal();
      else { state.history.record(state.postBefore); scheduleSave(); }
    }
    state.postDirty = false; state.postBefore = null; state.postNodeId = null;
    state.postMountSeq++; // invalidate any in-flight mount for the closed editor
    page.hidden = true;
    page.classList.remove('readonly');
    recompute();
    updateHUD();
  }

  // --------------------------- snapshot history (P1) ---------------------------
  function fmtSnapshotTime(ts) {
    if (!ts) return '';
    var d = new Date(ts), now = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    if (d.getFullYear() !== now.getFullYear()) return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function snapshotStatsText(v) {
    var s = v.stats || {};
    if (!v.parentId) return T('基线 · 节点 {nodes} · 帖子 {posts}', { nodes: s.nodes || 0, posts: s.posts || 0, n: s.nodes || 0 });
    var parts = [];
    if (s.added) parts.push('+' + s.added);
    if (s.removed) parts.push('-' + s.removed);
    if (s.changed) parts.push('~' + s.changed);
    if (!parts.length) parts.push(T('无结构变化'));
    return T('节点 {nodes} · {parts}', { nodes: s.nodes || 0, parts: parts.join(' / '), n: s.nodes || 0 });
  }
  function openSnapshotsPanel() {
    if (!state.doc) return;
    closeAIPanel();
    state.snapshotsOpen = true;
    var p = document.getElementById('snapshotsPanel');
    if (p) p.hidden = false;
    var hint = document.getElementById('snapshotsHint');
    if (hint) hint.textContent = T('可恢复历史 · 不支持导出');
    renderSnapshots();
    loadSnapshots();
    var inp = document.getElementById('snapshotMessage');
    if (inp && !state.readOnly) { try { inp.focus(); } catch (e) {} }
  }
  function closeSnapshotsPanel() {
    state.snapshotsOpen = false;
    var p = document.getElementById('snapshotsPanel');
    if (p) p.hidden = true;
  }
  function loadSnapshots() {
    return fetch(docApi() + '/snapshots?limit=50', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      state.snapshots = (res && res.snapshots) || [];
      renderSnapshots();
    }).catch(function () {});
  }
  function renderSnapshots() {
    var box = document.getElementById('snapshotsList');
    if (!box) return;
    box.innerHTML = '';
    if (!state.snapshots.length) {
      var e = document.createElement('div'); e.className = 'snapshots-empty';
      e.textContent = T('还没有快照。保存一个当前状态作为起点。');
      box.appendChild(e); return;
    }
    for (var i = 0; i < state.snapshots.length; i++) {
      (function (v) {
        var row = document.createElement('div');
        row.className = 'snapshots-item' + (state.previewSnapshot && state.previewSnapshot.id === v.id ? ' current' : '');
        var top = document.createElement('div'); top.className = 's-top';
        var seq = document.createElement('span'); seq.className = 's-seq'; seq.textContent = 's' + v.seq;
        var msg = document.createElement('span'); msg.className = 's-msg'; msg.textContent = v.message; msg.title = v.message;
        top.appendChild(seq); top.appendChild(msg);
        var meta = document.createElement('div'); meta.className = 's-meta';
        meta.textContent = (v.authorName || T('访客')) + ' · ' + fmtSnapshotTime(v.createdAt) + ' · ' + snapshotStatsText(v);
        var actions = document.createElement('div'); actions.className = 's-actions';
        var prev = document.createElement('button'); prev.textContent = T('预览'); prev.title = T('只读预览此快照');
        prev.addEventListener('click', function () { previewSnapshot(v); });
        var diff = document.createElement('button'); diff.textContent = T('对比'); diff.title = T('与当前工作区或另一个快照对比');
        diff.addEventListener('click', function () { openDiff(v.id); });
        var restore = document.createElement('button'); restore.textContent = T('恢复');
        restore.title = T('用此快照覆盖当前工作区（会同步给所有协作者）');
        restore.addEventListener('click', function () { restoreSnapshot(v); });
        actions.appendChild(prev); actions.appendChild(diff); actions.appendChild(restore);
        row.appendChild(top); row.appendChild(meta); row.appendChild(actions);
        box.appendChild(row);
      })(state.snapshots[i]);
    }
  }
  // POST one snapshot (shared by the history panel and the ribbon button).
  function createSnapshot(msg) {
    return flushPendingSave().then(function () {
      return apiJson(docApi() + '/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg })
      });
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || ('http ' + res.status));
      return res.j;
    });
  }
  function commitSnapshot() {
    if (state.readOnly || state.snapshotsBusy) return;
    var inp = document.getElementById('snapshotMessage');
    var msg = inp ? inp.value.trim() : '';
    if (!msg) { if (inp) inp.focus(); return; }
    var btn = document.getElementById('snapshotCommit');
    var hint = document.getElementById('snapshotsHint');
    state.snapshotsBusy = true; if (btn) btn.disabled = true;
    if (hint) hint.textContent = T('正在保存快照…');
    createSnapshot(msg).then(function (v) {
      if (inp) inp.value = '';
      if (hint) hint.textContent = T('已保存 s{seq} · 可恢复历史', { seq: (v && v.seq ? v.seq : '') });
      return loadSnapshots();
    }).catch(function (err) {
      if (hint) hint.textContent = T('保存失败：{msg}', { msg: errorText(err) });
    }).then(function () {
      state.snapshotsBusy = false;
      if (btn) btn.disabled = state.readOnly;
      setTimeout(function () { if (hint) hint.textContent = T('可恢复历史 · 不支持导出'); }, 4000);
    });
  }
  function openSnapshotModal() {
    if (!state.doc || state.readOnly) return;
    var m = document.getElementById('snapshotModal');
    if (!m) return;
    var inp = document.getElementById('ribbonSnapshotMsg');
    var btn = document.getElementById('ribbonSnapshotSave');
    if (inp) inp.value = '';
    if (btn) btn.disabled = false;
    m.hidden = false;
    if (inp) { try { inp.focus(); } catch (e) {} }
  }
  function closeSnapshotModal() {
    var m = document.getElementById('snapshotModal');
    if (m) m.hidden = true;
  }
  function submitSnapshotModal() {
    var inp = document.getElementById('ribbonSnapshotMsg');
    var btn = document.getElementById('ribbonSnapshotSave');
    var msg = inp ? inp.value.trim() : '';
    if (!msg) { if (inp) inp.focus(); return; }
    if (state.readOnly || state.snapshotsBusy) return;
    state.snapshotsBusy = true; if (btn) btn.disabled = true;
    createSnapshot(msg).then(function (v) {
      closeSnapshotModal();
      showToast(T('已保存快照 s{seq}', { seq: (v && v.seq != null ? v.seq : '') }));
      if (state.snapshotsOpen) loadSnapshots();
    }).catch(function (err) {
      window.alert(T('保存失败：{msg}', { msg: errorText(err) }));
    }).then(function () {
      state.snapshotsBusy = false;
      if (btn) btn.disabled = state.readOnly;
    });
  }
  // Small transient toast (used by the ribbon snapshot dialog; the restore path
  // keeps its own longer-lived pill).
  function showToast(text) {
    var el = document.getElementById('appToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'appToast';
      el.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:200;'
        + 'background:#111827;color:#fff;padding:8px 14px;border-radius:999px;font:12px/1.5 system-ui,sans-serif;'
        + 'box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;';
      document.body.appendChild(el);
    }
    el.textContent = text; el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { el.hidden = true; }, 2600);
  }
  function previewSnapshot(v, locateNodeId) {
    if (!v || !v.id) return;
    if (state.editingInput) state.editingInput.blur();
    flushPendingSave().then(function () {
      return fetch(docApi() + '/snapshots/' + encodeURIComponent(v.id), { cache: 'no-store' });
    }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      var d = normalizeDoc(res && res.doc);
      if (!d) throw new Error(T('快照无效'));
      state.previewSnapshot = { id: res.id, seq: res.seq, message: res.message, createdAt: res.createdAt };
      state.previewStale = false;
      state.readOnly = true;
      state.doc = d;
      state.focusInstanceId = null; state.selectedIid = null; state.selectedNodeId = null; state.multiSel = {};
      state.visitHistory = [];
      state.saveStatus = 'saved';
      recompute();
      centerOnRoot(0.85);
      closeSnapshotsPanel();
      setReadOnlyUI();
      renderPreviewBanner();
      updateHUD();
      if (locateNodeId) locateNodeInCurrent(locateNodeId);
    }).catch(function (err) {
      var hint = document.getElementById('snapshotsHint');
      if (hint) hint.textContent = T('预览失败：{msg}', { msg: errorText(err) });
    });
  }
  function exitPreview() {
    if (!state.readOnly) return Promise.resolve();
    state.readOnly = false; state.previewSnapshot = null; state.previewStale = false;
    setReadOnlyUI(); renderPreviewBanner();
    if (state.crdtActive && state.ydoc) {
      var p = window.MyCRDT.project(state.ydoc);
      var d = (p && p.rootId && p.nodes[p.rootId]) ? normalizeDoc(p) : null;
      if (d) state.doc = d;
      state.saveStatus = 'saved';
      recompute(); centerOnRoot(0.85); updateHUD();
      return Promise.resolve();
    }
    return fetchDocContent().then(function (res) {
      var d = normalizeDoc(res && res.content);
      if (d) { state.doc = d; state.saveStatus = 'saved'; }
      if (typeof res.revision === 'number') state.revision = res.revision;
      recompute(); centerOnRoot(0.85); updateHUD();
    }).catch(function () {});
  }
  // A restore replaces the whole document. Drop the local CRDT cache so the
  // next sync takes the server's canonical state instead of merging old edits.
  function detachCrdtForRestore() {
    try { if (state.yUndo && typeof state.yUndo.destroy === 'function') state.yUndo.destroy(); } catch (e) {}
    try { if (state.ydoc && typeof state.ydoc.destroy === 'function') state.ydoc.destroy(); } catch (e) {}
    state.ydoc = null; state.yUndo = null; state.crdtActive = false;
    state.yAckSeq = 0; state.yLastSent = 0; state.yWaiters = {}; state.ySyncPending = false;
    try { localStorage.removeItem(crdtKey()); } catch (e) {}
  }
  function showRestoreToast(seq) {
    var el = document.getElementById('restoreToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'restoreToast';
      el.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:95;'
        + 'background:#111827;color:#fff;padding:8px 14px;border-radius:999px;font:12px/1.5 system-ui,sans-serif;'
        + 'box-shadow:0 6px 20px rgba(0,0,0,.25);';
      document.body.appendChild(el);
    }
    el.textContent = T('已恢复到 s{seq}', { seq: seq == null ? '' : seq });
    el.hidden = false;
    clearTimeout(showRestoreToast._timer);
    showRestoreToast._timer = setTimeout(function () { el.hidden = true; }, 3200);
  }
  function applyRestoredDoc(content, revision, snapshotSeq) {
    if (typeof revision === 'number' && revision === state.lastRestoredRevision) return;
    var d = normalizeDoc(content);
    if (!d) return;
    if (typeof revision === 'number') state.lastRestoredRevision = revision;
    if (state.editingInput) { try { state.editingInput.blur(); } catch (e) {} }
    if (state.postNodeId) { try { closePostEditor(true); } catch (e) {} }
    state.readOnly = false; state.previewSnapshot = null; state.previewStale = false;
    state.selectedIid = null; state.selectedNodeId = null; state.multiSel = {}; state.focusInstanceId = null;
    state.visitHistory = [];
    state.history = new MM.History(100);
    state.doc = d;
    if (typeof revision === 'number') state.revision = revision;
    var rootTitle = d.nodes[d.rootId] ? String(d.nodes[d.rootId].text == null ? '' : d.nodes[d.rootId].text).trim() : '';
    if (rootTitle) state.docTitle = rootTitle;
    detachCrdtForRestore();
    state.saveStatus = 'saved'; state.remoteDirty = false; renderRemoteBanner();
    if (initCRDT(d, true)) {
      if (state.ws && state.ws.readyState === 1) sendYFullSync();
      else state.ySyncPending = true;
    }
    setReadOnlyUI(); renderPreviewBanner(); closeSnapshotsPanel();
    recompute(); centerOnRoot(0.85); updateDocChrome(); updateHUD(); updateUndoButtons();
    showRestoreToast(snapshotSeq);
  }
  function handleRestoreNotice(msg) {
    if (!msg || !msg.docId || msg.docId !== state.docId) return;
    if (typeof msg.revision === 'number' && msg.revision === state.lastRestoredRevision) return;
    fetchDocContent().then(function (res) {
      if (!res || !res.content) return;
      applyRestoredDoc(res.content, typeof res.revision === 'number' ? res.revision : msg.revision, msg.snapshotSeq);
    }).catch(function () {});
  }
  function restoreSnapshot(v) {
    if (!v || !v.id || state.snapshotsBusy) return;
    var seq = v.seq == null ? '' : v.seq;
    if (!window.confirm(T('恢复 s{seq} 会覆盖当前工作区（未保存的改动将丢失），并同步给所有协作者。建议先保存当前快照。继续？', { seq: seq }))) return;
    state.snapshotsBusy = true;
    var hint = document.getElementById('snapshotsHint');
    if (hint) hint.textContent = T('正在恢复…');
    flushPendingSave().then(function () {
      return apiJson(docApi() + '/snapshots/' + encodeURIComponent(v.id) + '/restore', { method: 'POST' });
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || ('http ' + res.status));
      return res.j;
    }).then(function (j) {
      applyRestoredDoc(j.content, j.revision, j.snapshotSeq == null ? seq : j.snapshotSeq);
    }).catch(function (err) {
      var text = T('恢复失败：{msg}', { msg: errorText(err) });
      if (hint) hint.textContent = text;
      window.alert(text);
      setTimeout(function () { if (hint) hint.textContent = T('可恢复历史 · 不支持导出'); }, 4000);
    }).then(function () {
      state.snapshotsBusy = false;
      var btn = document.getElementById('snapshotCommit');
      if (btn) btn.disabled = state.readOnly;
    });
  }
  function renderPreviewBanner() {
    var b = document.getElementById('previewBanner'); if (!b) return;
    b.hidden = !state.readOnly;
    var t = document.getElementById('previewText');
    if (t && state.readOnly && state.previewSnapshot) {
      t.textContent = T('只读预览 s{seq} · {msg}', { seq: state.previewSnapshot.seq, msg: state.previewSnapshot.message }) + (state.previewStale ? T(' · 工作区已更新') : '');
    }
  }
  function setReadOnlyUI() {
    var ids = ['snapshotCommit', 'snapshotMessage'];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el) el.disabled = state.readOnly;
    }
    updateUndoButtons();
    updateRibbon();
  }
  function canUndoNow() { return !state.readOnly && undoState().canUndo; }
  function canRedoNow() { return !state.readOnly && undoState().canRedo; }
  function generateSample(n) {
    if (state.readOnly) return;
    if (Object.keys(state.doc.nodes).length > 1 && !window.confirm(T('生成样例会覆盖当前文档，且不可恢复。建议先保存一个快照。继续？'))) return;
    state.doc = MM.generateTree({ count: n, depth: 7 });
    state.focusInstanceId = null; state.selectedIid = null; state.selectedNodeId = null;
    state.visitHistory = [];
    recompute(); centerOnRoot(0.85); if (state.crdtActive) crdtSyncLocal(); else scheduleSave(true);
  }
  // ---- desktop ribbon menus (small dropdowns for multi-option commands) ----
  function openLayoutMenu(btn) {
    if (!state.doc) return;
    var items = [
      { label: T('逻辑图'), checked: state.mode !== 'balanced', action: function () { setLayoutMode('right'); } },
      { label: T('平衡图'), checked: state.mode === 'balanced', action: function () { setLayoutMode('balanced'); } }
    ];
    var r = btn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, items);
  }
  function openDepthMenu(btn) {
    if (!state.doc) return;
    var r = btn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, buildDepthMenuItems());
  }
  function openSampleMenu(btn) {
    if (!state.doc || state.readOnly) return;
    var r = btn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, buildSampleMenuItems());
  }
  // `anchor` is only passed for mobile sheets: it adds a 返回 entry to go back
  // to the global menu instead of closing the sheet.
  function buildDepthMenuItems(anchor) {
    var items = [];
    var depths = [0, 1, 2, 3, 4, 5];
    for (var i = 0; i < depths.length; i++) {
      (function (d) {
        items.push({
          label: d === 0 ? T('层级：全部') : T('层级：{n} 层', { n: d }),
          checked: state.depthLimit === d,
          action: function () { setDepthLimit(d); }
        });
      })(depths[i]);
    }
    if (anchor) {
      items.push({ sep: true });
      items.push({ label: T('返回'), action: function () { showSheet(buildGlobalMenu(anchor), anchor); } });
    }
    return items;
  }
  function buildSampleMenuItems(anchor) {
    var canDemo = !!state.doc && !state.readOnly;
    var items = [
      { label: T('生成 300 节点样例'), disabled: !canDemo, action: function () { generateSample(300); } },
      { label: T('生成 1000 节点样例'), disabled: !canDemo, action: function () { generateSample(1000); } },
      { label: T('生成 2000 节点样例'), disabled: !canDemo, action: function () { generateSample(2000); } }
    ];
    if (anchor) {
      items.push({ sep: true });
      items.push({ label: T('返回'), action: function () { showSheet(buildGlobalMenu(anchor), anchor); } });
    }
    return items;
  }
  // Global (document / view / AI / help / account) actions. Used by the mobile
  // "≡" menu and appended to the mobile quick bar's "更多…" sheet.
  // ---- mobile menus: level 1 = ribbon groups, level 2 = their actions ----
  // Second-level sheet for one category. `backFn` (when given) re-opens the
  // parent menu and a 返回 entry is appended at the bottom.
  function buildCategoryMenu(cat, backFn) {
    var doc = !!state.doc;
    var edit = doc && !state.readOnly;
    var hasSel = doc && !!state.selectedNodeId;
    var isRoot = doc && state.selectedNodeId === state.doc.rootId;
    var ids = selectedNodeIds();
    var canDelete = false;
    for (var k in ids) if (k !== state.doc.rootId) canDelete = true;
    var items = [];
    function add(label, action, disabled, checked) {
      items.push({ label: label, action: action, disabled: !!disabled, checked: !!checked });
    }
    if (cat === 'file') {
      add(T('新建'), openNewDocModal);
      add(T('我的文档'), openDocsModal);
      add(T('分享当前文档'), openShareModal, !state.docId);
    } else if (cat === 'edit') {
      add(T('撤销 (⌘Z)'), undo, !canUndoNow());
      add(T('重做 (⇧⌘Z)'), redo, !canRedoNow());
      add(T('搜索定位 (⌘F)'), openSearchModal, !doc);
      add(T('重命名 (F2)'), startRename, !edit || !hasSel);
      add(T('删除节点 (Delete)'), deleteSelected, !edit || !canDelete);
    } else if (cat === 'node') {
      add(T('新增子节点 (Tab)'), addChildToSelected, !edit);
      add(T('新增同级节点 (Enter)'), addSiblingToSelected, !edit || !hasSel || isRoot);
      add(T('新增引用子节点 (Shift+Tab)'), openRefModal, !edit);
    } else if (cat === 'history') {
      add(T('保存快照…'), openSnapshotModal, !edit);
      add(T('快照列表'), function () { if (state.snapshotsOpen) closeSnapshotsPanel(); else openSnapshotsPanel(); }, !doc);
    } else if (cat === 'view') {
      add(T('布局：逻辑图'), function () { setLayoutMode('right'); }, !doc, state.mode !== 'balanced');
      add(T('布局：平衡图'), function () { setLayoutMode('balanced'); }, !doc, state.mode === 'balanced');
      var depths = [0, 1, 2, 3, 4, 5];
      for (var i = 0; i < depths.length; i++) {
        (function (d) {
          add(d === 0 ? T('层级：全部') : T('层级：{n} 层', { n: d }), function () { setDepthLimit(d); }, !doc, state.depthLimit === d);
        })(depths[i]);
      }
      add(T('标签过滤…'), openTagFilterModal, !doc);
      add(T('适配视图'), fitView, !doc);
    } else if (cat === 'ai') {
      add(T('AI 助手'), openAIPanel);
      add(T('AI 总结当前文档'), openAISummary, !doc);
      add(T('文字生成思维图'), openAIMindmap, !edit);
    } else if (cat === 'help') {
      add(T('生成 300 节点样例'), function () { generateSample(300); }, !edit);
      add(T('生成 1000 节点样例'), function () { generateSample(1000); }, !edit);
      add(T('生成 2000 节点样例'), function () { generateSample(2000); }, !edit);
      add(T('反馈问题'), openFeedbackModal);
      add(window.MMI18N && window.MMI18N.lang === 'en' ? 'Language: 中文' : '语言：English',
        function () { if (window.MMI18N) window.MMI18N.toggle(); });
    } else if (cat === 'account') {
      if (state.user && state.user.isAdmin) add(T('管理后台'), function () { location.href = '/admin'; });
      if (state.isGuest) add(T('注册保存'), promptGuestUpgrade);
      else if (state.user) add(T('退出登录'), logout);
    }
    if (backFn) {
      items.push({ sep: true });
      items.push({ label: T('返回'), action: backFn });
    }
    return items;
  }
  // First-level category rows (shared by the mobile "≡" menu and 更多…).
  // `cascade` opens the items in the right-hand flyout panel instead of
  // replacing the menu; otherwise tapping a category swaps the sheet contents
  // (used by the node-anchored 更多… menu, where there is no room for a flyout).
  function buildCategoryEntries(anchor, backToParent, cascade) {
    var defs = [
      ['file', '文件'], ['edit', '编辑'], ['node', '节点'], ['history', '历史'],
      ['view', '显示'], ['ai', 'AI'], ['help', '帮助'], ['account', '账号']
    ];
    var items = [];
    for (var i = 0; i < defs.length; i++) {
      (function (def) {
        var label = def[1] === 'AI' ? 'AI' : T(def[1]);
        if (cascade) {
          items.push({
            label: label,
            arrow: true,
            submenu: function () { return buildCategoryMenu(def[0]); }
          });
        } else {
          items.push({
            label: label,
            arrow: true,
            action: function () {
              showSheet(buildCategoryMenu(def[0], backToParent), anchor);
            }
          });
        }
      })(defs[i]);
    }
    return items;
  }
  function buildGlobalMenu(anchor) {
    return buildCategoryEntries(anchor, null, true);
  }
  // Quick bar "更多…": node actions followed by the same category rows.
  function openMoreSheet(iid) {
    var anchor = iidClientRect(iid);
    var items = buildNodeMenu(iid);
    items.push({ sep: true });
    showSheet(items.concat(buildCategoryEntries(anchor, function () { openMoreSheet(iid); }, false)), anchor);
  }
  function setLayoutMode(mode) {
    state.mode = mode === 'balanced' ? 'balanced' : 'right';
    recompute(); fitView();
  }
  function setDepthLimit(limit) {
    state.depthLimit = Math.max(0, Math.min(5, Number(limit) || 0));
    recompute(); fitView();
  }
  // Enable/disable the ribbon buttons from the current document/selection state.
  function updateRibbon() {
    if (!document.getElementById('ribbon')) return;
    var doc = !!state.doc;
    var edit = doc && !state.readOnly;
    var hasSel = doc && !!state.selectedNodeId;
    var isRoot = doc && state.selectedNodeId === state.doc.rootId;
    var ids = selectedNodeIds();
    var canDelete = false;
    for (var k in ids) if (k !== state.doc.rootId) canDelete = true;
    function set(id, off) { var el = document.getElementById(id); if (el) el.disabled = !!off; }
    set('rbNew', false);
    set('rbDocs', false);
    set('rbShare', !state.docId);
    set('rbUndo', !canUndoNow());
    set('rbRedo', !canRedoNow());
    set('rbSearch', !doc);
    set('rbRename', !edit || !hasSel);
    set('rbDelete', !edit || !canDelete);
    set('rbChild', !edit);
    set('rbSibling', !edit || !hasSel || isRoot);
    set('rbRef', !edit);
    set('rbSnapshot', !doc || state.readOnly);
    set('rbHistory', !doc);
    set('rbLayout', !doc);
    set('rbDepth', !doc);
    set('rbTagFilter', !doc);
    set('rbFit', !doc);
    set('rbAISummary', !doc);
    set('rbAIMap', !doc || state.readOnly);
    set('rbSample', !edit);
    set('rbFeedback', false);
    set('rbLang', false);
    var aiGroup = document.getElementById('rbGroupAI');
    if (aiGroup) aiGroup.hidden = !!(state.isGuest && !(state.guest && state.guest.ai));
  }
  // --------------------------- snapshot diff (P2) ---------------------------
  var DIFF_CURRENT = 'current';
  function findSnapshotById(id) {
    for (var i = 0; i < state.snapshots.length; i++) if (state.snapshots[i].id === id) return state.snapshots[i];
    return null;
  }
  function snapshotLabel(v) { return 's' + v.seq + ' · ' + v.message; }
  function diffEl(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function openDiff(snapshotId) {
    if (!state.snapshots.length) return;
    closeSnapshotsPanel();
    state.diffBase = snapshotId || state.snapshots[0].id;
    if (!findSnapshotById(state.diffBase)) state.diffBase = state.snapshots[0].id;
    state.diffTarget = DIFF_CURRENT;
    state.diffSelectedNode = null;
    var page = document.getElementById('diffPage');
    if (!page) return;
    page.hidden = false;
    populateDiffSelects();
    runDiff();
  }
  function closeDiffPage() {
    state.diffRun++;
    var page = document.getElementById('diffPage');
    if (page) page.hidden = true;
  }
  function populateDiffSelects() {
    var base = document.getElementById('diffBase'), target = document.getElementById('diffTarget');
    if (!base || !target) return;
    base.innerHTML = ''; target.innerHTML = '';
    var ob = diffEl('option', '', T('当前工作区'));
    ob.value = DIFF_CURRENT; base.appendChild(ob);
    var ot = diffEl('option', '', T('当前工作区'));
    ot.value = DIFF_CURRENT; target.appendChild(ot);
    for (var i = 0; i < state.snapshots.length; i++) {
      var v = state.snapshots[i];
      var sb = diffEl('option', '', snapshotLabel(v)); sb.value = v.id; base.appendChild(sb);
      var st = diffEl('option', '', snapshotLabel(v)); st.value = v.id; target.appendChild(st);
    }
    base.value = state.diffBase;
    if (base.value !== state.diffBase) {
      state.diffBase = state.snapshots[0].id;
      base.value = state.diffBase;
    }
    target.value = state.diffTarget;
    if (target.value !== state.diffTarget) {
      state.diffTarget = DIFF_CURRENT;
      target.value = state.diffTarget;
    }
  }
  function diffSnapshot(id) {
    if (id === DIFF_CURRENT) {
      if (!state.readOnly && state.doc) return Promise.resolve(state.doc);
      return fetchDocContent().then(function (res) {
        var d = normalizeDoc(res && res.content);
        if (!d) throw new Error(T('当前文档无效'));
        return d;
      });
    }
    if (state.diffSnapshots[id]) return Promise.resolve(state.diffSnapshots[id]);
    return fetch(docApi() + '/snapshots/' + encodeURIComponent(id), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      var d = normalizeDoc(res && res.doc);
      if (!d) throw new Error(T('快照无效'));
      state.diffSnapshots[id] = d;
      return d;
    });
  }
  function runDiff() {
    var baseSel = document.getElementById('diffBase'), targetSel = document.getElementById('diffTarget');
    if (!baseSel || !targetSel) return;
    state.diffBase = baseSel.value;
    state.diffTarget = targetSel.value;
    var baseV = state.diffBase === DIFF_CURRENT ? null : findSnapshotById(state.diffBase);
    var targetV = state.diffTarget === DIFF_CURRENT ? null : findSnapshotById(state.diffTarget);
    if ((state.diffBase !== DIFF_CURRENT && !baseV) || (state.diffTarget !== DIFF_CURRENT && !targetV)) return;
    state.diffSelectedNode = null;
    var summary = document.getElementById('diffSummary'), list = document.getElementById('diffList'), detail = document.getElementById('diffDetail');
    if (summary) summary.textContent = T('加载中…');
    if (list) list.innerHTML = '';
    if (detail) detail.innerHTML = '';
    var token = ++state.diffRun;
    Promise.all([diffSnapshot(state.diffBase), diffSnapshot(state.diffTarget)]).then(function (docs) {
      if (token !== state.diffRun) return;
      var result = MM.diffDocuments(docs[0], docs[1]);
      state.diff = {
        baseId: state.diffBase, targetId: state.diffTarget,
        baseKind: state.diffBase === DIFF_CURRENT ? 'current' : 'snapshot',
        targetKind: state.diffTarget === DIFF_CURRENT ? 'current' : 'snapshot',
        baseSnapshot: baseV, targetSnapshot: targetV,
        baseDoc: docs[0], targetDoc: docs[1], result: result
      };
      renderDiffSummary();
      renderDiffList();
      renderDiffDetail(null);
    }).catch(function (err) {
      if (token !== state.diffRun) return;
      if (summary) summary.textContent = T('对比失败：{msg}', { msg: errorText(err) });
    });
  }
  function renderDiffSummary() {
    var box = document.getElementById('diffSummary');
    if (!box || !state.diff) return;
    box.innerHTML = '';
    var res = state.diff.result, s = res.stats;
    if (!res.entries.length) {
      box.appendChild(diffEl('span', 'diff-empty', T('两个快照没有结构 / 文本差异')));
      return;
    }
    box.appendChild(diffEl('span', '', T('共 {n} 个节点有变化', { n: s.total })));
    function badge(label, cls) { box.appendChild(diffEl('span', 'diff-stat ' + cls, label)); }
    if (s.added) badge(T('+{n} 新增', { n: s.added }), 'add');
    if (s.removed) badge(T('-{n} 删除', { n: s.removed }), 'removed');
    if (s.text) badge(T('~{n} 文本', { n: s.text }), 'text');
    if (s.post) badge(T('▤{n} 帖子', { n: s.post }), 'post');
    if (s.moved) badge(T('↕{n} 移动', { n: s.moved }), 'moved');
    if (s.reordered) badge(T('↔{n} 排序', { n: s.reordered }), 'reordered');
    if (s.refs) badge(T('↗{n} 引用', { n: s.refs }), 'refs');
    if (s.tags) badge(T('#{n} 标签', { n: s.tags }), 'tags');
  }
  function diffKindLabel(kind) {
    var m = { added: T('+ 新增'), removed: T('- 删除'), text: T('~ 文本'), post: T('▤ 帖子'), moved: T('↕ 移动'), reordered: T('↔ 排序'), refs: T('↗ 引用'), tags: T('# 标签') };
    return m[kind] || kind;
  }
  function diffNodePath(doc, nodeId) {
    if (!doc || !doc.nodes || !nodeId) return '';
    var parts = [], cur = doc.nodes[nodeId], guard = 0;
    while (cur && guard++ < 1000) {
      parts.unshift(cur.text == null ? '' : String(cur.text));
      cur = cur.parentId ? doc.nodes[cur.parentId] : null;
    }
    var s = parts.join(' › ');
    return s.length > 90 ? '…' + s.slice(-89) : s;
  }
  function diffEntrySideDoc(entry) {
    if (!state.diff) return null;
    return entry.side === 'base' ? state.diff.baseDoc : state.diff.targetDoc;
  }
  function renderDiffList() {
    var list = document.getElementById('diffList');
    if (!list) return;
    list.innerHTML = '';
    if (!state.diff) return;
    var entries = state.diff.result.entries;
    if (!entries.length) {
      list.appendChild(diffEl('div', 'diff-empty', T('没有变更')));
      return;
    }
    for (var i = 0; i < entries.length; i++) {
      (function (entry) {
        var row = diffEl('div', 'diff-item' + (state.diffSelectedNode === entry.nodeId ? ' active' : ''));
        var top = diffEl('div', 'd-top');
        top.appendChild(diffEl('span', 'd-text', entry.text || T('（空节点）')));
        row.appendChild(top);
        row.appendChild(diffEl('div', 'd-meta', diffNodePath(diffEntrySideDoc(entry), entry.nodeId)));
        var badges = diffEl('div', 'diff-badges');
        for (var k = 0; k < entry.kinds.length; k++) {
          var kind = entry.kinds[k];
          badges.appendChild(diffEl('span', 'diff-badge ' + kind, diffKindLabel(kind)));
        }
        row.appendChild(badges);
        row.addEventListener('click', function () {
          state.diffSelectedNode = entry.nodeId;
          renderDiffList();
          renderDiffDetail(entry);
        });
        list.appendChild(row);
      })(entries[i]);
    }
  }
  function renderDiffDetail(entry) {
    var box = document.getElementById('diffDetail');
    if (!box) return;
    box.innerHTML = '';
    if (!entry || !state.diff) {
      box.appendChild(diffEl('div', 'diff-empty', T('选择左侧变更查看详情；帖子变更会显示行级 diff。')));
      return;
    }
    var sideDoc = diffEntrySideDoc(entry);
    box.appendChild(diffEl('h3', '', entry.text || T('（空节点）')));
    box.appendChild(diffEl('div', 'path', diffNodePath(sideDoc, entry.nodeId)));
    var actions = diffEl('div', 'diff-actions');
    if (sideDoc && sideDoc.nodes && sideDoc.nodes[entry.nodeId]) {
      var locateBtn = diffEl('button', 'primary', T('定位到画布'));
      locateBtn.title = entry.side === 'base' ? T('定位到基准快照的该节点') : T('定位到目标快照的该节点');
      locateBtn.addEventListener('click', function () { locateDiff(entry); });
      actions.appendChild(locateBtn);
    }
    box.appendChild(actions);
    function section(label) {
      box.appendChild(diffEl('div', 'diff-section-label', label));
      return box;
    }
    if (entry.kinds.indexOf('text') >= 0) {
      section(T('文本变化（旧 → 新）'));
      box.appendChild(diffEl('pre', 'diff-pre diff-text del', entry.baseText == null ? '' : entry.baseText));
      box.appendChild(diffEl('pre', 'diff-pre diff-text add', entry.targetText == null ? '' : entry.targetText));
    } else if (entry.kinds.indexOf('added') >= 0) {
      section(T('新增节点文本'));
      box.appendChild(diffEl('pre', 'diff-pre diff-text add', entry.targetText == null ? '' : entry.targetText));
    } else if (entry.kinds.indexOf('removed') >= 0) {
      section(T('删除节点文本'));
      box.appendChild(diffEl('pre', 'diff-pre diff-text del', entry.baseText == null ? '' : entry.baseText));
    }
    if (entry.kinds.indexOf('moved') >= 0) {
      section(T('移动（父节点变化）'));
      box.appendChild(diffEl('div', 'diff-text del', T('旧：{path}', { path: (diffNodePath(state.diff.baseDoc, entry.baseParentId) || T('（根）')) })));
      box.appendChild(diffEl('div', 'diff-text add', T('新：{path}', { path: (diffNodePath(state.diff.targetDoc, entry.targetParentId) || T('（根）')) })));
    }
    if (entry.kinds.indexOf('reordered') >= 0) {
      section(T('排序'));
      box.appendChild(diffEl('div', 'diff-text', T('同一父节点下的 children 顺序发生变化（已用 LCS 标出被移动的节点）。')));
    }
    if (entry.kinds.indexOf('refs') >= 0) {
      section(T('引用变化'));
      for (var ra = 0; ra < entry.refsAdded.length; ra++) {
        var ta = state.diff.targetDoc.nodes[entry.refsAdded[ra]];
        box.appendChild(diffEl('div', 'diff-text add', '+ ' + (ta ? ta.text : entry.refsAdded[ra])));
      }
      for (var rr = 0; rr < entry.refsRemoved.length; rr++) {
        var tr = state.diff.baseDoc.nodes[entry.refsRemoved[rr]];
        box.appendChild(diffEl('div', 'diff-text del', '- ' + (tr ? tr.text : entry.refsRemoved[rr])));
      }
    }
    if (entry.kinds.indexOf('tags') >= 0) {
      section(T('标签变化'));
      for (var tga = 0; tga < (entry.tagsAdded || []).length; tga++) {
        box.appendChild(diffEl('div', 'diff-text add', '+ #' + entry.tagsAdded[tga]));
      }
      for (var tgr = 0; tgr < (entry.tagsRemoved || []).length; tgr++) {
        box.appendChild(diffEl('div', 'diff-text del', '- #' + entry.tagsRemoved[tgr]));
      }
    }
    if (entry.postDiff) {
      section(T('帖子 diff · +{added} / -{removed}', { added: entry.postDiff.addedLines, removed: entry.postDiff.removedLines }));
      renderPostDiffSection(box, entry.postDiff);
    }
  }
  function renderPostDiffSection(host, pd) {
    var wrap = diffEl('div', 'diff-lines');
    for (var i = 0; i < pd.ops.length; i++) {
      var op = pd.ops[i];
      var row = diffEl('div', 'diff-line ' + (op.type === 'insert' ? 'add' : (op.type === 'delete' ? 'del' : 'equal')));
      var ln = op.type === 'insert' ? op.targetLine : op.baseLine;
      row.appendChild(diffEl('span', 'ln', ln == null ? '' : String(ln)));
      row.appendChild(diffEl('span', 'sign', op.type === 'insert' ? '+' : (op.type === 'delete' ? '-' : ' ')));
      row.appendChild(diffEl('span', 'txt', op.text === '' ? ' ' : op.text));
      wrap.appendChild(row);
    }
    if (!pd.ops.length) wrap.appendChild(diffEl('div', 'diff-empty', T('（空帖子）')));
    host.appendChild(wrap);
  }
  function locateDiff(entry) {
    if (!state.diff) return;
    var side = entry.side === 'base' ? 'base' : 'target';
    var kind = side === 'base' ? state.diff.baseKind : state.diff.targetKind;
    snapshot = side === 'base' ? state.diff.baseSnapshot : state.diff.targetSnapshot;
    var nodeId = entry.nodeId;
    closeDiffPage();
    if (kind === 'current') {
      if (state.readOnly) exitPreview().then(function () { locateNodeInCurrent(nodeId); });
      else locateNodeInCurrent(nodeId);
    } else if (snapshot) {
      previewSnapshot(snapshot, nodeId);
    }
  }
  function locateNodeInCurrent(nodeId) {
    return !!selectNode(nodeId);
  }
  // header wiring: desktop Office-style ribbon + mobile "≡" global menu.
  function onEl(id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); }
  onEl('rbNew', openNewDocModal);
  onEl('rbDocs', openDocsModal);
  onEl('rbShare', openShareModal);
  onEl('rbUndo', undo);
  onEl('rbRedo', redo);
  onEl('rbSearch', openSearchModal);
  onEl('rbRename', startRename);
  onEl('rbDelete', deleteSelected);
  onEl('rbChild', addChildToSelected);
  onEl('rbSibling', addSiblingToSelected);
  onEl('rbRef', openRefModal);
  onEl('rbSnapshot', openSnapshotModal);
  onEl('rbHistory', function () { if (state.snapshotsOpen) closeSnapshotsPanel(); else openSnapshotsPanel(); });
  onEl('rbLayout', function () { openLayoutMenu(this); });
  onEl('rbDepth', function () { openDepthMenu(this); });
  onEl('rbTagFilter', openTagFilterModal);
  onEl('rbFit', fitView);
  onEl('rbAI', openAIPanel);
  onEl('rbAISummary', openAISummary);
  onEl('rbAIMap', openAIMindmap);
  onEl('rbSample', function () { openSampleMenu(this); });
  onEl('rbFeedback', openFeedbackModal);
  onEl('rbLang', function () {
    hideMenu();
    if (window.MMI18N) window.MMI18N.toggle();
  });
  onEl('mobileMenuBtn', function () {
    // A click that belongs to the tap which just closed the sheet via the
    // backdrop must not immediately reopen it.
    if (now() - backdropClosedAt < 400) return;
    if (menuOpenedByBtn && !menuEl.hidden) { hideMenu(); return; }
    var r = this.getBoundingClientRect();
    var anchor = { left: r.left, top: r.top, width: r.width, height: r.height };
    showSheet(buildGlobalMenu(anchor), anchor);
    menuOpenedByBtn = true;
  });
  onEl('crumbUp', function () {
    var parent = crumbParentIid();
    if (parent) setFocus(parent);
  });
  onEl('ribbonSnapshotCancel', closeSnapshotModal);
  onEl('ribbonSnapshotSave', submitSnapshotModal);
  var snapshotModalEl = document.getElementById('snapshotModal');
  if (snapshotModalEl) {
    snapshotModalEl.addEventListener('mousedown', function (e) { if (e.target === this) closeSnapshotModal(); });
  }
  var ribbonSnapshotMsg = document.getElementById('ribbonSnapshotMsg');
  if (ribbonSnapshotMsg) {
    ribbonSnapshotMsg.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); submitSnapshotModal(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeSnapshotModal(); }
    });
  }
  document.getElementById('refCancel').addEventListener('click', closeRefModal);
  document.getElementById('refConfirm').addEventListener('click', confirmRef);
  document.getElementById('refSearch').addEventListener('input', function (e) { renderRefResults(e.target.value); });
  document.getElementById('refModal').addEventListener('mousedown', function (e) { if (e.target === this) closeRefModal(); });
  document.getElementById('refSearch').addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || (e.target && e.target._composing)) return;
    if (e.key === 'Escape') { e.preventDefault(); closeRefModal(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (state.refPendingTargetId) confirmRef(); }
  });
  document.getElementById('visitBack').addEventListener('click', visitBack);
  document.getElementById('visitClear').addEventListener('click', function () { state.visitHistory.length = 0; renderVisit(); });
  document.getElementById('remoteBannerReload').addEventListener('click', function () { reloadFromServer(); });
  document.getElementById('postClose').addEventListener('click', function () { closePostEditor(); });
  document.getElementById('snapshotsClose').addEventListener('click', closeSnapshotsPanel);
  document.getElementById('snapshotCommit').addEventListener('click', commitSnapshot);
  document.getElementById('snapshotMessage').addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); commitSnapshot(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeSnapshotsPanel(); }
  });
  document.getElementById('feedbackCancel').addEventListener('click', closeFeedbackModal);
  document.getElementById('feedbackSubmit').addEventListener('click', submitFeedback);
  document.getElementById('feedbackModal').addEventListener('mousedown', function (e) { if (e.target === this) closeFeedbackModal(); });
  var feedbackText = document.getElementById('feedbackText');
  bindComposition(feedbackText);
  feedbackText.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || feedbackText._composing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitFeedback(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFeedbackModal(); }
  });
  document.getElementById('aiSummaryClose').addEventListener('click', closeAISummary);
  document.getElementById('aiSummaryCloseBtn').addEventListener('click', closeAISummary);
  document.getElementById('aiSummaryModal').addEventListener('mousedown', function (e) { if (e.target === this) closeAISummary(); });
  document.getElementById('aiSummaryCopy').addEventListener('click', function () {
    copyText(document.getElementById('aiSummaryText').textContent);
  });
  document.getElementById('aiMindmapClose').addEventListener('click', closeAIMindmap);
  document.getElementById('aiMindmapCancel').addEventListener('click', closeAIMindmap);
  document.getElementById('aiMindmapGenerate').addEventListener('click', submitAIMindmap);
  document.getElementById('aiMindmapModal').addEventListener('mousedown', function (e) { if (e.target === this) closeAIMindmap(); });
  document.getElementById('aiPanelClose').addEventListener('click', closeAIPanel);
  document.getElementById('aiPanelReport').addEventListener('click', runAIReport);
  document.getElementById('aiPanelApply').addEventListener('click', applyAIPanelEdit);
  document.getElementById('aiPanelCopy').addEventListener('click', function () {
    copyText(document.getElementById('aiPanelOutput').textContent);
  });
  var aiPanelInput = document.getElementById('aiPanelInput');
  bindComposition(aiPanelInput);
  aiPanelInput.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || aiPanelInput._composing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); applyAIPanelEdit(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeAIPanel(); }
  });
  var aiMindmapText = document.getElementById('aiMindmapText');
  bindComposition(aiMindmapText);
  aiMindmapText.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || aiMindmapText._composing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitAIMindmap(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeAIMindmap(); }
  });
  document.getElementById('previewExit').addEventListener('click', exitPreview);
  var previewRestoreBtn = document.getElementById('previewRestore');
  if (previewRestoreBtn) {
    previewRestoreBtn.addEventListener('click', function () {
      if (state.previewSnapshot) restoreSnapshot(state.previewSnapshot);
    });
  }
  document.getElementById('diffClose').addEventListener('click', closeDiffPage);
  document.getElementById('diffBase').addEventListener('change', function (e) {
    state.diffBase = e.target.value; runDiff();
  });
  document.getElementById('diffTarget').addEventListener('change', function (e) {
    state.diffTarget = e.target.value; runDiff();
  });
  var searchNameEl = document.getElementById('searchNameInput');
  var searchTagEl = document.getElementById('searchTagInput');
  var searchTagSuggestEl = document.getElementById('searchTagSuggest');
  document.getElementById('searchClose').addEventListener('click', closeSearchModal);
  document.getElementById('searchClear').addEventListener('click', function () {
    resetSearchFilters();
    searchNameEl.focus();
  });
  document.getElementById('searchModal').addEventListener('mousedown', function (e) { if (e.target === this) closeSearchModal(); });
  searchNameEl.addEventListener('input', function (e) { state.searchName = e.target.value; renderSearchResults(); });
  searchNameEl.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || (e.target && e.target._composing)) return; // IME: Enter confirms composition
    if (e.key === 'Escape') { e.preventDefault(); closeSearchModal(); }
    else if (e.key === 'Enter') { e.preventDefault(); var first = document.querySelector('#searchResults .result'); if (first) first.click(); }
  });
  bindComposition(searchNameEl);
  bindComposition(searchTagEl);
  searchTagEl.addEventListener('input', function () { renderSearchTagSuggestions(searchTagEl.value); });
  searchTagEl.addEventListener('focus', function () { renderSearchTagSuggestions(searchTagEl.value); });
  searchTagEl.addEventListener('blur', function () {
    setTimeout(function () {
      if (document.activeElement !== searchTagEl) hideSearchTagSuggest();
    }, 120);
  });
  searchTagSuggestEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
  searchTagEl.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || searchTagEl._composing) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (searchTagSuggestEl && !searchTagSuggestEl.hidden) hideSearchTagSuggest();
      else closeSearchModal();
      return;
    }
    if (e.key === 'Backspace' && !searchTagEl.value) {
      if (state.searchExcludeTags.length) { e.preventDefault(); e.stopPropagation(); removeSearchTag(state.searchExcludeTags[state.searchExcludeTags.length - 1], true); }
      else if (state.searchIncludeTags.length) { e.preventDefault(); e.stopPropagation(); removeSearchTag(state.searchIncludeTags[state.searchIncludeTags.length - 1], false); }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      var first = state.searchTagSuggestions[0];
      if (first) addSearchTag(first.name, false);
    }
  });
  document.getElementById('searchTagBox').addEventListener('click', function (e) {
    if (e.target === this || e.target.id === 'searchTagChips') searchTagEl.focus();
  });
  var tagFilterInputEl = document.getElementById('tagFilterInput');
  var tagFilterSuggestEl = document.getElementById('tagFilterSuggest');
  document.getElementById('tagFilterDone').addEventListener('click', closeTagFilterModal);
  document.getElementById('tagFilterClear').addEventListener('click', function () {
    clearTagFilter(true);
    tagFilterInputEl.value = '';
    try { tagFilterInputEl.focus({ preventScroll: true }); } catch (e) {}
  });
  document.getElementById('tagFilterModal').addEventListener('mousedown', function (e) { if (e.target === this) closeTagFilterModal(); });
  bindComposition(tagFilterInputEl);
  tagFilterInputEl.addEventListener('input', function () { renderTagFilterSuggestions(tagFilterInputEl.value); });
  tagFilterInputEl.addEventListener('focus', function () { renderTagFilterSuggestions(tagFilterInputEl.value); });
  tagFilterInputEl.addEventListener('blur', function () {
    setTimeout(function () {
      if (document.activeElement !== tagFilterInputEl) hideTagFilterSuggest();
    }, 120);
  });
  tagFilterSuggestEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
  tagFilterInputEl.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229 || tagFilterInputEl._composing) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (tagFilterSuggestEl && !tagFilterSuggestEl.hidden) hideTagFilterSuggest();
      else closeTagFilterModal();
      return;
    }
    if (e.key === 'Backspace' && !tagFilterInputEl.value) {
      if (state.tagFilterExclude.length) { e.preventDefault(); e.stopPropagation(); removeTagFilter(state.tagFilterExclude[state.tagFilterExclude.length - 1], true, true); }
      else if (state.tagFilterInclude.length) { e.preventDefault(); e.stopPropagation(); removeTagFilter(state.tagFilterInclude[state.tagFilterInclude.length - 1], false, true); }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      var list = MM.tagSuggestionsForSearch(state.doc, tagFilterInputEl.value, tagFilterSelectedNames(), 8);
      if (list.length) addTagFilter(list[0].name, false);
    }
  });
  document.getElementById('tagFilterBox').addEventListener('click', function (e) {
    if (e.target === this || e.target.id === 'tagFilterChips') tagFilterInputEl.focus();
  });
  bindComposition(document.getElementById('refSearch'));
  document.getElementById('tagClose').addEventListener('click', closeTagModal);
  document.getElementById('tagModal').addEventListener('mousedown', function (e) { if (e.target === this) closeTagModal(); });
  var tagInputEl = document.getElementById('tagInput');
  bindComposition(tagInputEl);
  tagInputEl.addEventListener('input', function () { renderTagResults(tagInputEl.value); });
  tagInputEl.addEventListener('focus', function () { renderTagResults(tagInputEl.value); });
  tagInputEl.addEventListener('keydown', onTagInputKeydown);
  document.getElementById('tagApplied').addEventListener('mousedown', function (e) { e.stopPropagation(); });

  // ------------------------------ loop ------------------------------
  var lastTs = 0, frames = 0, fpsT = 0;
  function loop(ts) {
    if (lastTs) {
      frames++;
      if (fpsT === 0) fpsT = ts;
      if (ts - fpsT > 500) { fps = Math.round(frames * 1000 / (ts - fpsT)); frames = 0; fpsT = ts; updateHUD(); }
    }
    lastTs = ts;
    draw();
    requestAnimationFrame(loop);
  }

  function demoSetCaption(text) {
    var el = document.getElementById('demoCaption');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false; el.textContent = text;
  }
  function demoSelectNode(nodeId) {
    var home = (state.doc && state.instTree) ? MM.findHomeInstance(state.doc, state.instTree, nodeId) : null;
    if (home && canvasReady() && state.layoutResult.pos[home]) {
      state.selectedIid = home; state.selectedNodeId = nodeId;
      centerOnInstance(home, 0.85); updateHUD(); renderVisit();
    }
  }
  function runDemo() {
    state.doc = MM.generateTree({ count: 40, depth: 4 });
    state.mode = 'right'; state.focusInstanceId = null; state.selectedIid = null; state.selectedNodeId = null;
    state.visitHistory = []; state.camera = { scale: 0.9, tx: 0, ty: 0 };
    recompute(); centerOnRoot(0.9);
    var t = 0;
    function step(delay, caption, fn) { t += delay; setTimeout(function () { demoSetCaption(caption); if (fn) fn(); }, t); }
    step(500, T('Nous Canvas 思维导图 · 演示'), null);
    step(900, T('选中「中心主题」'), function () {
      state.selectedIid = 'root'; state.selectedNodeId = state.doc.rootId;
      centerOnRoot(0.9); updateHUD(); recordVisit(state.doc.rootId, 'root');
    });
    step(900, T('Tab 添加子节点「新想法」'), function () {
      var id = MM.addChild(state.doc, state.doc.rootId, T('新想法')); recompute(); demoSelectNode(id); recordVisit(id, state.selectedIid);
    });
    step(900, T('Enter 添加同级「再一个」'), function () {
      var id = MM.addSibling(state.doc, state.selectedNodeId, T('再一个')); recompute(); demoSelectNode(id); recordVisit(id, state.selectedIid);
    });
    step(900, T('F2 重命名 → 灵感 A'), function () {
      MM.setText(state.doc, state.selectedNodeId, T('灵感 A')); recompute(); demoSelectNode(state.selectedNodeId);
    });
    step(1000, T('切换「平衡图」布局'), function () {
      state.mode = 'balanced';
      recompute(); fitView();
    });
    step(1100, T('加入引用节点（虚线 ↗）'), function () {
      var kids = state.instTree.instances['root'].children;
      if (kids.length >= 3) {
        var tn = state.instTree.instances[kids[1]].nodeId;
        var pn = state.instTree.instances[kids[2]].nodeId;
        if (MM.addReference(state.doc, pn, tn)) { recompute(); fitView(); }
      }
    });
    step(1200, T('双击节点：只看该分支'), function () {
      var kids = state.instTree.instances['root'].children;
      if (kids.length) setFocus(kids[0]);
    });
    step(1200, T('访问历史：点条目快速回退'), function () {
      if (state.visitHistory.length > 1) gotoVisit(state.visitHistory[state.visitHistory.length - 1]);
    });
    step(1200, T('退出分支聚焦，返回完整视图'), function () { setFocus(null); });
    step(1200, '', function () { demoSetCaption(''); });
  }

  function ensureClientIdentity() {
    if (state.clientId) return;
    var fromUrl = '';
    try { fromUrl = new URLSearchParams(location.search).get('cid') || ''; } catch (e) { fromUrl = ''; }
    fromUrl = fromUrl.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (fromUrl) {
      state.clientId = fromUrl;
      try { sessionStorage.setItem(CLIENT_ID_KEY, fromUrl); } catch (e) {}
    } else {
      try { state.clientId = sessionStorage.getItem(CLIENT_ID_KEY) || ''; } catch (e) { state.clientId = ''; }
      if (!state.clientId) {
        state.clientId = 'c' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36);
      }
      try { sessionStorage.setItem(CLIENT_ID_KEY, state.clientId); } catch (e) {}
    }
    var colors = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];
    var h = 0;
    for (var i = 0; i < state.clientId.length; i++) h = (h * 31 + state.clientId.charCodeAt(i)) >>> 0;
    state.clientColor = colors[h % colors.length];
    state.clientName = T('访客-{id}', { id: (state.clientId.length > 8 ? state.clientId.slice(-4) : state.clientId) });
  }
  function updateDocChrome() {
    var u = document.getElementById('userName');
    if (u) u.textContent = state.user ? state.user.username : '';
    // Admins (NOUSCANVAS_ADMIN_EMAILS) get a link to the stats dashboard.
    var adminLink = document.getElementById('adminLink');
    if (adminLink) adminLink.hidden = !(state.user && state.user.isAdmin);
    var st = document.getElementById('shareTitle');
    if (st) st.textContent = state.docTitle || '';
    // Browser tab title: "Nous Canvas · <文档名>" (or just "Nous Canvas" with no document).
    var name = String(state.docTitle || '').trim();
    document.title = name ? ('Nous Canvas · ' + name) : 'Nous Canvas';
    updateGuestChrome();
  }
  // Human-readable remaining time for the guest / unverified countdowns.
  function formatRemaining(ms) {
    if (!(ms > 0)) return T('已到期');
    var total = Math.floor(ms / 1000);
    var days = Math.floor(total / 86400);
    var hours = Math.floor((total % 86400) / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    if (days > 0) return T('{d} 天 {h} 小时', { d: days, h: pad(hours) });
    if (hours > 0) return T('{h} 小时 {m} 分', { h: hours, m: pad(mins) });
    return T('{m} 分 {s} 秒', { m: mins, s: pad(secs) });
  }
  // Ultra-compact countdown for the narrow ribbon chip: "1时59分" / "1h 59m".
  function formatRemainingShort(ms) {
    if (!(ms > 0)) return T('已到期');
    var total = Math.floor(ms / 1000);
    var days = Math.floor(total / 86400);
    var hours = Math.floor((total % 86400) / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    if (days > 0) return T('{d}天{h}时', { d: days, h: pad(hours) });
    if (hours > 0) return T('{h}时{m}分', { h: hours, m: pad(mins) });
    return T('{m}分{s}秒', { m: mins, s: pad(secs) });
  }
  // Account chrome: a countdown badge replaces the sign-out button for guests, and
  // an unverified email account gets its own countdown + verification menu.
  function updateGuestChrome() {
    document.documentElement.classList.toggle('is-guest', !!state.isGuest);
    var badge = document.getElementById('guestBadge');
    if (badge) badge.hidden = !state.isGuest;
    var upgrade = document.getElementById('guestUpgradeBtn');
    if (upgrade) upgrade.hidden = !state.isGuest;
    if (state.isGuest) {
      var expiresAt = state.guest && state.guest.expiresAt;
      // Ribbon label shows the countdown ("剩余X小时X分" / "Xh Ym left"); the full
      // "trial mode · time left" sentence stays in the tooltip.
      var rem = expiresAt ? expiresAt - Date.now() : null;
      var fullGuest = rem != null
        ? T('试用模式 · 剩余 {t}', { t: formatRemaining(rem) })
        : T('试用模式');
      var labelText = rem == null
        ? T('试用')
        : (rem > 0 ? formatRemainingShort(rem) : T('已到期'));
      var label = document.getElementById('guestBadgeText');
      if (label) label.textContent = labelText;
      if (badge) badge.title = fullGuest;
      if (expiresAt && expiresAt <= Date.now() && !state.expiryReloaded) {
        // The session is gone server-side; reload into a fresh sandbox/login page.
        state.expiryReloaded = true;
        setTimeout(function () { location.reload(); }, 1500);
      }
    }
    var unverified = state.accountRole === 'unverified';
    var verifyBadge = document.getElementById('verifyBadge');
    if (verifyBadge) verifyBadge.hidden = !unverified;
    if (unverified) {
      var exp = state.user && state.user.expiresAt;
      // Short button label; full countdown goes into the tooltip.
      var fullVerify = exp
        ? T('未验证 · 剩余 {t}', { t: formatRemaining(exp - Date.now()) })
        : T('未验证');
      var vtext = document.getElementById('verifyBadgeText');
      if (vtext) vtext.textContent = T('未验证');
      var vbtn = document.getElementById('verifyBadgeBtn');
      if (vbtn) vbtn.title = fullVerify;
      renderVerifyMenu();
      if (exp && exp <= Date.now() && !state.expiryReloaded) {
        state.expiryReloaded = true;
        setTimeout(function () { location.reload(); }, 1500);
      }
    } else {
      var menu = document.getElementById('verifyMenu');
      if (menu) menu.hidden = true;
    }
    // Every account type (registered, unverified, guest) can sign out and returns
    // to the landing page after the session is cleared.
    var logout = document.getElementById('logoutBtn');
    if (logout) logout.hidden = false;
    updateRibbon();
  }
  // Which provider can prove an address, judged from its domain. The list is
  // intersected with the providers the server has actually enabled.
  function suggestedProvidersForEmail(email) {
    var domain = String(email || '').split('@')[1] || '';
    domain = domain.toLowerCase();
    if (/^(gmail|googlemail)\.com$/.test(domain)) return ['google'];
    if (/^(icloud|me|mac)\.com$/.test(domain) || domain === 'privaterelay.appleid.com') return ['apple'];
    if (/^(qq|foxmail)\.com$/.test(domain)) return ['qq'];
    if (/^(feishu|larksuite|bytedance)\.com$/.test(domain)) return ['feishu'];
    if (/^(dingtalk|aliyun)\.com$/.test(domain)) return ['dingtalk'];
    return [];
  }
  function oauthStartUrl(provider) {
    var next = location.pathname === '/try' ? '/try' : '/';
    return '/api/auth/oauth/' + encodeURIComponent(provider) + '/start?next=' + encodeURIComponent(next);
  }
  function startOAuth(provider) {
    location.href = oauthStartUrl(provider);
  }
  // Enabled providers are also used by the unverified-account menu.
  function loadAuthProviders() {
    return apiJson('/api/auth/providers').then(function (res) {
      state.providers = (res && res.ok && res.j && res.j.providers) || [];
      renderVerifyMenu();
    }).catch(function () {});
  }
  // Top-right verification menu: resend the mail, plus a provider link when the
  // account's address can be proven by Google/Apple/QQ/Feishu/DingTalk.
  function renderVerifyMenu() {
    if (state.accountRole !== 'unverified' || !state.user) return;
    var title = document.getElementById('verifyMenuTitle');
    if (title && !title.getAttribute('data-status')) {
      title.textContent = T('完成邮箱验证后，账号和文档才会长期保存；未验证账号到期后会连同文档一起删除。');
    }
    var box = document.getElementById('verifyProviderBox');
    var list = document.getElementById('verifyProviderList');
    if (!box || !list) return;
    var wanted = suggestedProvidersForEmail(state.user.email);
    var available = [];
    for (var i = 0; i < state.providers.length; i++) {
      if (wanted.indexOf(state.providers[i].id) >= 0) available.push(state.providers[i]);
    }
    // The countdown re-renders this chrome once a second; rebuild the buttons only
    // when the account or the enabled provider set actually changed.
    var key = String(state.user.email || '') + '|' + available.map(function (p) { return p.id; }).join(',');
    if (list.getAttribute('data-key') === key) return;
    list.setAttribute('data-key', key);
    list.innerHTML = '';
    if (!available.length) { box.hidden = true; return; }
    box.hidden = false;
    for (var j = 0; j < available.length; j++) {
      (function (p) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = T('使用 {provider} 登录验证', { provider: p.label });
        b.addEventListener('click', function () { startOAuth(p.id); });
        list.appendChild(b);
      })(available[j]);
    }
  }
  function toggleVerifyMenu(show) {
    var menu = document.getElementById('verifyMenu');
    if (!menu) return;
    menu.hidden = show === undefined ? !menu.hidden : !show;
    if (!menu.hidden) {
      var title = document.getElementById('verifyMenuTitle');
      if (title) title.removeAttribute('data-status');
      renderVerifyMenu();
    }
  }
  function showVerifyMenuStatus(text, link) {
    var title = document.getElementById('verifyMenuTitle');
    if (!title) return;
    title.textContent = text || '';
    title.setAttribute('data-status', '1');
    if (link && isHttpUrl(link)) {
      title.appendChild(document.createTextNode(' '));
      var a = document.createElement('a');
      a.href = link; a.textContent = T('打开确认链接'); a.target = '_self'; a.rel = 'noopener';
      title.appendChild(a);
    }
  }


  // A sandbox upgrade happens on the landing page, which owns the only login /
  // register form. Pass the current document so the visitor returns to it.
  function promptGuestUpgrade() {
    if (!state.isGuest) return false;
    var next = '/editor';
    if (state.docId) next += '?doc=' + encodeURIComponent(state.docId);
    if (state.editingInput) { try { state.editingInput.blur(); } catch (e) {} }
    // Make sure the latest edits reach the server before leaving the canvas.
    flushPendingSave().then(function () {
      location.href = '/?upgrade=1&next=' + encodeURIComponent(next);
    });
    return true;
  }
  // Links come from the server's dev verification flow; never let anything but
  // http(s) reach an anchor href (javascript:/data: would execute on click).
  function isHttpUrl(value) {
    try {
      var u = new URL(String(value));
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (e) { return false; }
  }
  function resendVerification() {
    var email = state.accountRole === 'unverified' && state.user ? state.user.email : '';
    if (!email) return;
    var resend = document.getElementById('verifyResendBtn');
    if (resend) resend.disabled = true;
    showVerifyMenuStatus(T('正在发送…'), null);
    apiJson('/api/auth/resend-verification', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, lang: window.MMI18N ? window.MMI18N.lang : '' })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('发送失败'));
      var text = res.j.devVerificationUrl ? T('开发模式确认链接：') : T('新的确认邮件已发送，请查收。');
      showVerifyMenuStatus(text, res.j.devVerificationUrl || null);
    }).catch(function (e) {
      var msg = T('发送失败：{msg}', { msg: errorText(e) });
      showVerifyMenuStatus(msg, null);
    }).then(function () { if (resend) resend.disabled = false; });
  }
  function logout() {
    fetch('/api/auth/logout', { method: 'POST' }).catch(function () {}).then(function () { location.replace('/'); });
  }
  // The boot splash (editor.html) hides #app until we know whether the visitor
  // is signed in; otherwise the editable canvas flashes before the login page.
  function hideBootScreen() {
    var b = document.getElementById('bootScreen');
    if (b) b.hidden = true;
  }
  // Applies an /api/auth/me or /api/guest/session payload. Both return the same
  // shape, so the signed-in and sandbox paths share one code path from here on.
  function applySession(res) {
    if (!res || !res.user) return false;
    state.user = res.user;
    state.documents = res.documents || [];
    state.isGuest = !!res.user.isGuest;
    state.guest = res.guest || null;
    state.accountRole = res.user.role || (res.user.isGuest ? 'guest'
      : (res.user.isVerified === false || res.user.isVerified === undefined) ? 'unverified' : 'verified');
    state.clientName = res.user.username || state.clientName;
    state.expiryReloaded = false;
    updateDocChrome();
    updateGuestChrome();
    loadAuthProviders();
    if (!state.documents.length) {
      openNewDocModal();
      return true;
    }
    var wanted = '';
    try { wanted = new URLSearchParams(location.search).get('doc') || ''; } catch (e) {}
    var pick = null;
    for (var i = 0; i < state.documents.length; i++) if (state.documents[i].id === wanted) pick = state.documents[i];
    if (!pick) pick = state.documents[0];
    openDocument(pick.id);
    return true;
  }
  // /try without a session: ask the server for a disposable sandbox. Any failure
  // falls back to the landing page, which owns the only sign-in/register UI.
  function startGuestSession(done) {
    // The server localizes the starter document and the guest display name, so
    // send the UI language explicitly: it can differ from the browser's
    // Accept-Language when the visitor used the in-app language toggle.
    var uiLang = (window.MMI18N && window.MMI18N.lang) || 'en';
    apiJson('/api/guest/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: uiLang })
    }).then(function (res) {
      if (!res.ok) { location.replace('/'); return; }
      applySession(res.j);
    }).catch(function () {
      location.replace('/');
    }).then(function () { if (done) done(); });
  }
  function boot() {
    var settled = false;
    // A hung /api/auth/me must not leave the splash up forever.
    var failsafe = setTimeout(function () {
      if (settled) return;
      settled = true;
      location.replace('/');
    }, 10000);
    function finish() {
      settled = true;
      clearTimeout(failsafe);
      hideBootScreen();
    }
    fetch('/api/auth/me', { cache: 'no-store' }).then(function (r) {
      if (r.status === 401) return null;
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      if (!res) {
        // No session: /try starts a sandbox; everything else goes to the landing
        // page. The old in-app login screen no longer exists.
        if (TRY_MODE) { startGuestSession(finish); return; }
        location.replace('/');
        return;
      }
      // Reveal the app only after the auth decision, and before any modal opens.
      finish();
      applySession(res);
    }).catch(function () { location.replace('/'); });
  }
  function clearReconnectTimer() {
    if (state.wsReconnectTimer) { clearTimeout(state.wsReconnectTimer); state.wsReconnectTimer = null; }
  }
  // Detach the socket + CRDT state before switching or deleting a document.
  // `persistY` flushes the current Y.Doc to localStorage first (document
  // switch); a delete drops it on purpose.
  function teardownDocumentSession(persistY) {
    if (state.postNodeId) { try { closePostEditor(); } catch (e) {} }
    clearReconnectTimer();
    clearWsConnectTimer();
    clearWsWatchdog();
    stopWsHeartbeat();
    closeAIPanel();
    if (state.ws) {
      var old = state.ws;
      state.ws = null;
      old.onopen = null; old.onmessage = null; old.onclose = null; old.onerror = null;
      try { old.close(); } catch (e) {}
    }
    if (state.ydoc) {
      if (persistY) { try { persistYLocal(state.ydoc); } catch (e) {} }
      try { state.ydoc.destroy(); } catch (e) {}
    }
    if (state.yUndo) { try { state.yUndo.destroy(); } catch (e) {} }
    state.connId = null; state.wsStatus = 'offline'; state.remoteUsers = []; state.wsBackoff = 1000; state.lastWsMessageAt = 0; state.ySyncPending = false; state.lastPresenceKey = null;
    state.crdtActive = false; state.ydoc = null; state.yUndo = null; state.yWaiters = {}; state.yAckSeq = 0; state.yLastSent = 0;
    state.doc = null; state.layoutResult = null;
    state.previewSnapshot = null; state.previewStale = false; state.readOnly = false; state.lastRestoredRevision = 0;
    state.snapshots = []; state.snapshotsOpen = false; state.diff = null; state.diffSnapshots = {};
    state.selectedIid = null; state.selectedNodeId = null; state.multiSel = {}; state.focusInstanceId = null; state.visitHistory = [];
    state.saveStatus = 'idle'; state.revision = 0; state.remoteDirty = false;
    state.history = new MM.History(100);
    var vp = document.getElementById('snapshotsPanel'); if (vp) vp.hidden = true;
    var dp = document.getElementById('diffPage'); if (dp) dp.hidden = true;
  }
  function clearActiveDocument() {
    teardownDocumentSession(false);
    state.docId = null; state.docTitle = ''; state.role = null;
    try {
      var url = new URL(location.href); url.searchParams.delete('doc'); history.replaceState(null, '', url.toString());
    } catch (e) {}
    updateDocChrome(); setReadOnlyUI(); renderPreviewBanner(); renderPresence(); renderVisit();
    var hud = document.getElementById('hud'); if (hud) hud.textContent = T('准备中…');
  }
  function deleteDocument(doc) {
    if (!doc || doc.role !== 'owner' || !doc.id) return;
    if (state.deletingDoc === doc.id) return;
    var name = doc.title || T('未命名');
    if (!window.confirm(T('确定删除「{name}」？此操作不可恢复，会同时删除快照、成员和附件。', { name: name }))) return;
    state.deletingDoc = doc.id;
    apiJson('/api/documents/' + encodeURIComponent(doc.id), { method: 'DELETE' }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('删除失败'));
      state.deletingDoc = null;
      state.documents = (res.j && res.j.documents) || state.documents.filter(function (d) { return d.id !== doc.id; });
      if (state.docId === doc.id) {
        var keepList = state.docsOpen;
        clearActiveDocument();
        if (keepList) renderDocsList();
        else if (state.documents.length) openDocument(state.documents[0].id);
        else openNewDocModal();
      } else if (state.docsOpen) {
        renderDocsList();
      }
    }).catch(function (e) {
      state.deletingDoc = null;
      if (state.docsOpen) renderDocsList();
      window.alert(T('删除失败：{msg}', { msg: errorText(e) }));
    });
  }
  function handleDocDeleted(docId) {
    if (!docId) return;
    state.documents = state.documents.filter(function (d) { return d.id !== docId; });
    if (state.deletingDoc === docId) {
      if (state.docsOpen) renderDocsList();
      return;
    }
    if (state.docId === docId) {
      var keepList = state.docsOpen;
      clearActiveDocument();
      if (keepList) renderDocsList();
      else if (state.documents.length) openDocument(state.documents[0].id);
      else openNewDocModal();
    } else if (state.docsOpen) {
      renderDocsList();
    }
  }
  function openDocument(id) {
    if (!id) return;
    // Flush and detach the previous document's CRDT before changing docId.
    // Otherwise late updates from the old Y.Doc can be projected/saved into the
    // newly selected document and leak old content into it.
    teardownDocumentSession(true);
    state.docId = id;
    var info = null;
    for (var i = 0; i < state.documents.length; i++) if (state.documents[i].id === id) info = state.documents[i];
    state.docTitle = info ? info.title : '';
    state.role = info ? info.role : null;
    state.diffRun++;
    clearTagFilter(false);
    setReadOnlyUI(); renderPreviewBanner();
    var dm = document.getElementById('docsModal'); if (dm) dm.hidden = true;
    var nm = document.getElementById('newDocModal'); if (nm) nm.hidden = true;
    var sm = document.getElementById('shareModal'); if (sm) sm.hidden = true;
    updateDocChrome();
    try {
      var url = new URL(location.href); url.searchParams.set('doc', id); history.replaceState(null, '', url.toString());
    } catch (e) {}
    // Start the collaboration socket in parallel with the content fetch so the
    // online-users panel fills in as soon as possible (instead of waiting for
    // the document download to finish first).
    var loadPromise = loadDocument();
    connectWS();
    loadPromise.then(function () {
      if (!state.doc) return;
      updateDocChrome();
      recompute(); centerOnRoot(0.85);
      flushPendingYSync();
      if (/[?&]demo=1\b/.test(location.search)) setTimeout(runDemo, 300);
    });
  }
  function closeDocsModal() {
    hideModal('docsModal');
    state.docsOpen = false;
  }
  function openDocsModal() {
    if (!state.user) return;
    state.docsOpen = true;
    var m = document.getElementById('docsModal');
    if (m) m.hidden = false;
    renderDocsList();
    loadDocuments().then(function () { renderDocsList(); });
  }
  function closeNewDocModal() { hideModal('newDocModal'); }
  function openNewDocModal() {
    if (!state.user) return;
    closeDocsModal();
    closeShareModal();
    var m = document.getElementById('newDocModal');
    if (m) m.hidden = false;
    var input = document.getElementById('newDocTitle');
    var status = document.getElementById('newDocStatus');
    if (input) input.value = '';
    if (status) { status.textContent = ''; status.className = 'newdoc-status'; }
    if (input) setTimeout(function () { input.focus(); }, 0);
  }
  function closeShareModal() { hideModal('shareModal'); }
  function openFeedbackModal() {
    if (!state.user) return;
    closeDocsModal(); closeNewDocModal(); closeShareModal(); closeRefModal();
    var m = document.getElementById('feedbackModal');
    if (m) m.hidden = false;
    var text = document.getElementById('feedbackText');
    var status = document.getElementById('feedbackStatus');
    var btn = document.getElementById('feedbackSubmit');
    if (text) text.value = '';
    if (status) { status.textContent = T('快捷键：⌘Enter 提交'); status.className = 'feedback-status'; }
    if (btn) { btn.disabled = false; btn.textContent = T('提交反馈'); }
    if (text) setTimeout(function () { text.focus(); }, 0);
  }
  function closeFeedbackModal() { hideModal('feedbackModal'); }
  function submitFeedback() {
    if (!state.user) return;
    var text = document.getElementById('feedbackText');
    var status = document.getElementById('feedbackStatus');
    var btn = document.getElementById('feedbackSubmit');
    var message = text ? text.value.trim() : '';
    if (message.length < 2) {
      if (status) { status.textContent = T('请先描述遇到的问题'); status.className = 'feedback-status error'; }
      if (text) text.focus();
      return;
    }
    if (btn && btn.disabled) return;
    if (btn) { btn.disabled = true; btn.textContent = T('提交中…'); }
    if (status) { status.textContent = ''; status.className = 'feedback-status'; }
    apiJson('/api/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: message,
        docId: state.docId || '',
        docTitle: state.docTitle || '',
        page: location.href
      })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('提交失败'));
      if (status) status.textContent = T('反馈已提交，谢谢！');
      if (btn) btn.textContent = T('已提交');
      setTimeout(closeFeedbackModal, 900);
    }).catch(function (e) {
      if (status) { status.textContent = T('提交失败：{msg}', { msg: errorText(e) }); status.className = 'feedback-status error'; }
      if (btn) { btn.disabled = false; btn.textContent = T('提交反馈'); }
    });
  }
  function openShareModal() {
    if (!state.user || !state.docId) return;
    // A sandbox has a single member and cannot invite: send the user to sign up
    // (which upgrades this sandbox in place, keeping the document).
    if (state.isGuest) { promptGuestUpgrade(T('注册后即可邀请成员协作；当前试用内容会一并保留。')); return; }
    closeDocsModal();
    closeNewDocModal();
    var m = document.getElementById('shareModal');
    if (m) m.hidden = false;
    var st = document.getElementById('shareTitle');
    if (st) st.textContent = state.docTitle || '';
    var status = document.getElementById('inviteStatus');
    if (status) status.textContent = T('正在加载成员…');
    loadMembers();
  }
  function loadDocuments() {
    return fetch('/api/documents', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      state.documents = (res && res.documents) || [];
      return state.documents;
    }).catch(function () { return state.documents; });
  }
  function renderDocsList() {
    var box = document.getElementById('docsList');
    if (!box) return;
    box.innerHTML = '';
    if (!state.documents.length) {
      box.appendChild(diffEl('div', 'docs-empty', T('还没有文档，请使用「文件 → 新建」创建。')));
    }
    for (var i = 0; i < state.documents.length; i++) {
      (function (d) {
        var row = diffEl('div', 'doc-row' + (state.docId === d.id ? ' current' : ''));
        row.appendChild(diffEl('span', 'd-title', d.title || T('未命名')));
        row.appendChild(diffEl('span', 'd-meta', (d.role === 'owner' ? T('拥有者') : T('成员')) + ' · ' + fmtSnapshotTime(d.updatedAt)));
        if (d.role === 'owner') {
          var del = diffEl('button', 'd-del', T('删除'));
          del.type = 'button';
          del.title = T('删除文档');
          del.addEventListener('click', function (e) { e.stopPropagation(); deleteDocument(d); });
          row.appendChild(del);
        }
        row.addEventListener('click', function () { openDocument(d.id); });
        box.appendChild(row);
      })(state.documents[i]);
    }
  }
  function loadMembers() {
    if (!state.docId) return Promise.resolve();
    return fetch(docApi() + '/members', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (res) {
      state.members = (res && res.members) || [];
      state.invites = (res && res.invites) || [];
      if (res && res.role) state.role = res.role;
      renderMembers();
      return res;
    }).catch(function () { return null; });
  }
  function renderMembers() {
    var box = document.getElementById('membersList');
    var inviteBox = document.getElementById('inviteBox');
    var status = document.getElementById('inviteStatus');
    if (!box) return;
    box.innerHTML = '';
    for (var i = 0; i < state.members.length; i++) {
      var m = state.members[i];
      var row = diffEl('div', 'member-row');
      row.appendChild(diffEl('span', 'm-name', m.username || m.email));
      row.appendChild(diffEl('span', 'm-email', m.email || ''));
      row.appendChild(diffEl('span', 'm-role', m.role === 'owner' ? T('拥有者') : T('可编辑')));
      box.appendChild(row);
    }
    for (var j = 0; j < state.invites.length; j++) {
      (function (inv) {
        var r2 = diffEl('div', 'member-row pending');
        r2.appendChild(diffEl('span', 'm-name', inv.email));
        r2.appendChild(diffEl('span', 'm-role', T('待注册/登录后加入')));
        if (inv.token) {
          var copyBtn = diffEl('button', 'm-copy', T('复制邀请链接'));
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', function () { copyInviteLink(inv, copyBtn); });
          r2.appendChild(copyBtn);
        }
        box.appendChild(r2);
      })(state.invites[j]);
    }
    if (!state.members.length && !state.invites.length) box.appendChild(diffEl('div', 'docs-empty', T('暂无成员信息')));
    if (inviteBox) inviteBox.hidden = state.role !== 'owner';
    if (status) status.textContent = state.role === 'owner' ? T('邀请后对方会收到邮件；也可复制邀请链接通过 IM 发送。') : T('只有文档拥有者可以邀请成员。');
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy') ? resolve() : reject(new Error('copy failed')); }
      catch (e) { reject(e); }
      finally { document.body.removeChild(ta); }
    });
  }
  function copyInviteLink(inv, btn) {
    if (!inv || !inv.token) return;
    var url = location.origin + '/?invite=' + encodeURIComponent(inv.token);
    var status = document.getElementById('inviteStatus');
    copyText(url).then(function () {
      if (status) status.textContent = T('邀请链接已复制：{url}', { url: url });
      if (btn) {
        btn.textContent = T('已复制');
        setTimeout(function () { btn.textContent = T('复制邀请链接'); }, 1500);
      }
    }).catch(function () {
      if (status) status.textContent = T('复制失败，请手动复制：{url}', { url: url });
    });
  }
  function inviteMember() {
    if (!state.docId || state.role !== 'owner') return;
    var input = document.getElementById('inviteEmail');
    var status = document.getElementById('inviteStatus');
    var email = input ? input.value.trim() : '';
    if (!email) return;
    if (status) status.textContent = T('邀请中…');
    apiJson(docApi() + '/invites', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, lang: window.MMI18N ? window.MMI18N.lang : '' })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('邀请失败'));
      if (input) input.value = '';
      if (status) {
        status.textContent = res.j.status === 'added'
          ? T('已加入文档')
          : (res.j.emailSent
            ? T('邀请邮件已发送，也可复制链接通过 IM 发送。')
            : T('已记录邀请；对方未注册，可复制邀请链接发给对方。'));
      }
      return loadMembers();
    }).catch(function (e) {
      if (status) status.textContent = T('邀请失败：{msg}', { msg: errorText(e) });
    });
  }
  function createDocFromUI() {
    var input = document.getElementById('newDocTitle');
    var title = input ? input.value.trim() : '';
    var button = document.getElementById('newDocCreate');
    var status = document.getElementById('newDocStatus');
    if (button && button.disabled) return;
    if (button) { button.disabled = true; button.textContent = T('创建中…'); }
    if (status) { status.textContent = ''; status.className = 'newdoc-status'; }
    apiJson('/api/documents', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title || T('新文档') })
    }).then(function (res) {
      if (!res.ok) {
        // Sandbox document budget: turn the limit into the upgrade prompt.
        if (res.j && res.j.code === 'guest_doc_limit') {
          closeNewDocModal();
          promptGuestUpgrade(T('试用沙盒最多 {n} 个文档，注册后即可创建更多。', { n: (state.guest && state.guest.maxDocs) || 3 }));
          return;
        }
        throw new Error((res.j && res.j.error) || T('创建失败'));
      }
      if (input) input.value = '';
      closeNewDocModal();
      return loadDocuments().then(function () {
        var doc = res.j.document;
        if (doc) openDocument(doc.id);
      });
    }).catch(function (e) {
      if (status) {
        status.textContent = T('创建失败：{msg}', { msg: errorText(e) });
        status.className = 'newdoc-status error';
      }
    }).then(function () {
      if (button) { button.disabled = false; button.textContent = T('创建文档'); }
    });
  }
  function updateAIPanelButtons() {
    var report = document.getElementById('aiPanelReport');
    var apply = document.getElementById('aiPanelApply');
    if (report) report.disabled = !state.doc;
    if (apply) apply.disabled = !state.doc || state.readOnly;
  }
  function openAIPanel() {
    if (!state.user) return;
    // AI is paid upstream, so sandboxes are excluded unless the server opts in.
    if (state.isGuest && !(state.guest && state.guest.ai)) {
      promptGuestUpgrade(T('注册后即可使用 AI 整理文档；当前试用内容会一并保留。'));
      return;
    }
    if (state.aiOpen) { closeAIPanel(); return; }
    closeSnapshotsPanel();
    state.aiOpen = true;
    var p = document.getElementById('aiPanel');
    if (p) p.hidden = false;
    updateAIPanelButtons();
    var status = document.getElementById('aiPanelStatus');
    if (status && !status.textContent) status.textContent = T('快捷键：⌘Enter 修改当前文档');
    var input = document.getElementById('aiPanelInput');
    if (input) setTimeout(function () { input.focus(); }, 0);
  }
  function closeAIPanel() {
    state.aiOpen = false;
    hideModal('aiPanel');
  }
  function aiPanelSetStatus(text, isError) {
    var status = document.getElementById('aiPanelStatus');
    if (!status) return;
    status.textContent = text || '';
    status.className = 'ai-side-status' + (isError ? ' error' : '');
  }
  function runAIReport() {
    if (!state.doc) return;
    var input = document.getElementById('aiPanelInput');
    var output = document.getElementById('aiPanelOutput');
    var copy = document.getElementById('aiPanelCopy');
    var reportBtn = document.getElementById('aiPanelReport');
    var applyBtn = document.getElementById('aiPanelApply');
    var instruction = input ? input.value.trim() : '';
    if (output) output.textContent = T('正在生成 Markdown 报告…');
    if (copy) copy.disabled = true;
    if (reportBtn) reportBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    aiPanelSetStatus(T('AI 正在整理报告…'));
    apiJson('/api/ai/report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: state.docTitle || '', content: state.doc, instruction: instruction })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('生成报告失败'));
      var report = res.j && res.j.report ? String(res.j.report) : '';
      if (!report) throw new Error(T('报告为空'));
      if (output) output.textContent = report;
      if (copy) copy.disabled = false;
      aiPanelSetStatus(res.j.source === 'ai' ? T('AI 已生成 Markdown 报告') : T('已生成本地 Markdown 报告'));
    }).catch(function (e) {
      if (output) output.textContent = T('生成报告失败：{msg}', { msg: errorText(e) });
      aiPanelSetStatus(T('生成报告失败'), true);
    }).then(function () { updateAIPanelButtons(); });
  }
  // Apply an AI-returned document and register it on the undo stack. Shared by
  // the AI side panel ("修改当前文档") and the "文字生成思维图" modal.
  function applyAIEditResult(next, before) {
    state.doc = next;
    var root = next.nodes[next.rootId];
    state.docTitle = root ? String(root.text || '').trim() : state.docTitle;
    state.focusInstanceId = null;
    state.selectedIid = null; state.selectedNodeId = null; state.multiSel = {}; state.visitHistory = [];
    commitMutation(before);
    recompute(); centerOnRoot(0.85); updateDocChrome();
  }
  function requestAIEdit(instruction) {
    var before = MM.cloneDoc(state.doc);
    return apiJson('/api/ai/edit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: state.doc, instruction: instruction, title: state.docTitle || '' })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('AI 修改失败'));
      var next = normalizeDoc(res.j && res.j.content);
      if (!next) throw new Error(T('AI 返回的思维图无效'));
      applyAIEditResult(next, before);
      return next;
    });
  }
  function applyAIPanelEdit() {
    if (!state.doc || state.readOnly) return;
    var input = document.getElementById('aiPanelInput');
    var instruction = input ? input.value.trim() : '';
    if (instruction.length < 2) {
      aiPanelSetStatus(T('请先输入修改要求'), true);
      if (input) input.focus();
      return;
    }
    var reportBtn = document.getElementById('aiPanelReport');
    var applyBtn = document.getElementById('aiPanelApply');
    if (applyBtn && applyBtn.disabled) return;
    if (reportBtn) reportBtn.disabled = true;
    if (applyBtn) { applyBtn.disabled = true; applyBtn.textContent = T('修改中…'); }
    aiPanelSetStatus(T('AI 正在修改当前思维图…'));
    requestAIEdit(instruction).then(function () {
      aiPanelSetStatus(T('修改已应用，可用撤销恢复'));
    }).catch(function (e) {
      aiPanelSetStatus(T('修改失败：{msg}', { msg: errorText(e) }), true);
    }).then(function () {
      if (applyBtn) applyBtn.textContent = T('修改当前文档');
      updateAIPanelButtons();
    });
  }
  function openAISummary() {
    if (!state.doc || !state.user) return;
    var m = document.getElementById('aiSummaryModal');
    var text = document.getElementById('aiSummaryText');
    var source = document.getElementById('aiSummarySource');
    var copy = document.getElementById('aiSummaryCopy');
    if (m) m.hidden = false;
    if (text) text.textContent = T('正在总结…');
    if (source) source.textContent = '';
    if (copy) copy.disabled = true;
    apiJson('/api/ai/summary', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: state.docTitle || '', content: state.doc })
    }).then(function (res) {
      if (!res.ok) throw new Error((res.j && res.j.error) || T('总结失败'));
      if (text) text.textContent = res.j.summary || T('没有生成总结');
      if (source) source.textContent = res.j.source === 'ai' ? T('AI 生成') : T('本地整理');
      if (copy) copy.disabled = false;
    }).catch(function (e) {
      if (text) text.textContent = T('总结失败：{msg}', { msg: errorText(e) });
      if (source) source.textContent = '';
    });
  }
  function closeAISummary() { hideModal('aiSummaryModal'); }
  function openAIMindmap() {
    if (!state.user || !state.doc || state.readOnly) return;
    closeAISummary(); closeDocsModal(); closeNewDocModal(); closeShareModal(); closeRefModal(); closeFeedbackModal();
    var m = document.getElementById('aiMindmapModal');
    if (m) m.hidden = false;
    var text = document.getElementById('aiMindmapText');
    var status = document.getElementById('aiMindmapStatus');
    var btn = document.getElementById('aiMindmapGenerate');
    if (text) text.value = '';
    if (status) { status.textContent = T('快捷键：⌘Enter 应用'); status.className = 'ai-status'; }
    if (btn) { btn.disabled = false; btn.textContent = T('应用修改'); }
    if (text) setTimeout(function () { text.focus(); }, 0);
  }
  function closeAIMindmap() { hideModal('aiMindmapModal'); }
  function submitAIMindmap() {
    if (!state.user || !state.doc || state.readOnly) return;
    var textEl = document.getElementById('aiMindmapText');
    var status = document.getElementById('aiMindmapStatus');
    var btn = document.getElementById('aiMindmapGenerate');
    var instruction = textEl ? textEl.value.trim() : '';
    if (instruction.length < 2) {
      if (status) { status.textContent = T('请先输入修改要求'); status.className = 'ai-status error'; }
      if (textEl) textEl.focus();
      return;
    }
    if (btn && btn.disabled) return;
    if (btn) { btn.disabled = true; btn.textContent = T('修改中…'); }
    if (status) { status.textContent = T('AI 正在修改当前思维图…'); status.className = 'ai-status'; }
    requestAIEdit(instruction).then(function () {
      if (status) status.textContent = T('修改已应用');
      closeAIMindmap();
    }).catch(function (e) {
      if (status) { status.textContent = T('修改失败：{msg}', { msg: errorText(e) }); status.className = 'ai-status error'; }
      if (btn) { btn.disabled = false; btn.textContent = T('应用修改'); }
    });
  }
  // Offline CRDT cache key.
  var CRDT_KEY_PREFIX = 'nouscanvas.yjs.';
  function crdtKey() { return CRDT_KEY_PREFIX + (state.docId || 'shared'); }
  function hasCRDT() { return !!(window.MyCRDT && window.MyCRDT.Y && window.MyCRDT.createDoc); }
  function yB64(update) { return window.MyCRDT.toBase64(update); }
  function yFromB64(text) { return window.MyCRDT.fromBase64(text); }
  function initCRDT(serverDoc, forceFresh) {
    if (!hasCRDT()) return false;
    var Y = window.MyCRDT.Y;
    var ydoc = new Y.Doc();
    var key = crdtKey();
    var saved = null;
    if (!forceFresh) { try { saved = localStorage.getItem(key); } catch (e) {} }
    if (saved) { try { Y.applyUpdate(ydoc, yFromB64(saved), 'init'); } catch (e) {} }
    var projected = window.MyCRDT.project(ydoc);
    if (!projected || !projected.rootId || !projected.nodes[projected.rootId]) {
      // Do not hydrate from serverDoc here: the server will send its canonical
      // Yjs state after yjs-sync. Keep serverDoc only as the UI projection until then.
      if (serverDoc) state.doc = normalizeDoc(serverDoc);
    }
    state.ydoc = ydoc;
    state.crdtActive = true;
    state.yAckSeq = 0; state.yLastSent = 0; state.yWaiters = {};
    try { state.yUndo = new Y.UndoManager([ydoc.getMap('meta'), ydoc.getMap('nodes')], { trackedOrigins: new Set(['local']) }); }
    catch (e) { state.yUndo = null; }
    ydoc.on('update', function (update, origin) { onYDocUpdate(update, origin, ydoc); });
    projected = window.MyCRDT.project(ydoc);
    if (projected && projected.rootId && projected.nodes[projected.rootId]) state.doc = normalizeDoc(projected);
    return true;
  }
  function persistYLocal(ydoc) {
    var active = ydoc || state.ydoc;
    if (!active || active !== state.ydoc || !hasCRDT()) return;
    try {
      localStorage.setItem(crdtKey(), yB64(window.MyCRDT.Y.encodeStateAsUpdate(active)));
    } catch (e) {}
  }
  function onYDocUpdate(update, origin, ydoc) {
    if (!state.crdtActive || !state.ydoc || state.ydoc !== ydoc) return;
    persistYLocal(ydoc);
    var projected = window.MyCRDT.project(ydoc);
    var doc = (projected && projected.rootId && projected.nodes[projected.rootId]) ? normalizeDoc(projected) : null;
    if (origin === 'remote') {
      if (state.readOnly) { state.previewStale = true; renderPreviewBanner(); return; }
      if (doc) {
        state.doc = doc;
        if (state.selectedNodeId && !state.doc.nodes[state.selectedNodeId]) { state.selectedIid = null; state.selectedNodeId = null; state.multiSel = {}; }
        state.saveStatus = 'saved';
        recompute();
        updateHUD();
        updateUndoButtons();
      }
      return;
    }
    if (origin === state.yUndo) {
      if (doc) { state.doc = doc; recompute(); updateHUD(); updateUndoButtons(); }
      sendYUpdate(update);
      return;
    }
    if (origin === 'local') {
      sendYUpdate(update);
      state.saveStatus = 'saving';
      updateHUD();
      updateUndoButtons();
    }
  }
  function crdtSyncLocal() {
    if (!state.crdtActive || !state.ydoc || state.readOnly || !hasCRDT()) return;
    try { window.MyCRDT.syncDoc(state.ydoc, state.doc, 'local'); } catch (e) {}
  }
  function sendYUpdate(update, seq) {
    if (!state.ws || state.ws.readyState !== 1) { state.saveStatus = 'offline'; updateHUD(); return; }
    var n = seq == null ? ++state.yAckSeq : seq;
    state.yLastSent = n;
    try { state.ws.send(JSON.stringify({ type: 'yjs-update', update: yB64(update), seq: n })); } catch (e) { state.saveStatus = 'error'; updateHUD(); }
  }
  function sendYFullSync() {
    if (!state.crdtActive || !state.ydoc || !state.ws || state.ws.readyState !== 1) return null;
    var seq = ++state.yAckSeq;
    state.yLastSent = seq;
    try {
      var projected = window.MyCRDT.project(state.ydoc);
      var hasDoc = !!(projected && projected.rootId && projected.nodes[projected.rootId]);
      // An empty Y.Doc still encodes to a 2-byte update. Send an actually empty
      // payload so the server can distinguish "no local CRDT state" and hydrate
      // the document from SQLite.
      var update = hasDoc ? yB64(window.MyCRDT.Y.encodeStateAsUpdate(state.ydoc)) : '';
      state.ws.send(JSON.stringify({ type: 'yjs-sync', update: update, seq: seq }));
      state.saveStatus = 'saving'; updateHUD();
      return seq;
    } catch (e) { return null; }
  }
  function crdtFlush() {
    if (!state.crdtActive) return Promise.resolve();
    var seq = sendYFullSync();
    if (seq == null) return Promise.resolve();
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { delete state.yWaiters[seq]; resolve(); }, 1200);
      state.yWaiters[seq] = function () { clearTimeout(timer); delete state.yWaiters[seq]; resolve(); };
    });
  }
  function applyYRemote(update) {
    if (!state.crdtActive || !state.ydoc) return;
    try { window.MyCRDT.Y.applyUpdate(state.ydoc, update, 'remote'); } catch (e) {}
  }
  // --- WebSocket lifecycle -------------------------------------------------
  // The socket can drop for many reasons (laptop sleep, proxy idle timeout,
  // network flap, server restart). We reconnect with capped exponential backoff
  // and, crucially, detect the two cases where a naive reconnect loop stalls:
  //   1. the socket never reaches OPEN (stuck in CONNECTING) -> connect timeout
  //   2. the TCP connection dies silently (no close event) -> liveness heartbeat
  // Without these the presence panel can sit on "未连接" forever even though the
  // browser is back online.
  // TLS setup to this host can take several seconds on slow / IPv6-broken
  // networks (observed ~8s), so the handshake allowance must stay generous:
  // a too-short value turns a slow-but-healthy network into a permanent retry
  // loop. Silent deaths are still caught by the readyState watchdog below.
  var WS_CONNECT_TIMEOUT = 15000;   // give up a stuck handshake after this long
  var WS_HEARTBEAT_INTERVAL = 10000; // probe cadence while connected
  var WS_DEAD_TIMEOUT = 120000;       // no inbound traffic for this long => dead
  var WS_MAX_BACKOFF = 8000;
  var WS_WATCHDOG_INTERVAL = 500;    // poll readyState: some browsers close silently

  function clearWsConnectTimer() {
    if (state.wsConnectTimer) { clearTimeout(state.wsConnectTimer); state.wsConnectTimer = null; }
  }
  function clearWsWatchdog() {
    if (state.wsWatchdogTimer) { clearInterval(state.wsWatchdogTimer); state.wsWatchdogTimer = null; }
  }
  // WebKit (Safari) occasionally aborts a handshake without firing onerror or
  // onclose, which would leave the panel stuck on "connecting" forever because
  // no retry is ever scheduled. Poll readyState so a socket that already reached
  // CLOSED silently is treated exactly like a real close.
  function startWsWatchdog(ws) {
    clearWsWatchdog();
    state.wsWatchdogTimer = setInterval(function () {
      if (state.ws !== ws) { clearWsWatchdog(); return; }
      if (ws.readyState === 3) {
        clearWsWatchdog();
        state.ws = null;
        onWsDown();
      }
    }, WS_WATCHDOG_INTERVAL);
  }
  function stopWsHeartbeat() {
    if (state.wsHeartbeatTimer) { clearInterval(state.wsHeartbeatTimer); state.wsHeartbeatTimer = null; }
  }
  function wsScheduleReconnect() {
    clearReconnectTimer();
    var base = Math.min(WS_MAX_BACKOFF, state.wsBackoff || 1000);
    // Backoff plus a little jitter so many clients don't hammer a restarting server.
    var delay = base + Math.floor(Math.random() * Math.min(1000, base));
    state.wsBackoff = Math.min(WS_MAX_BACKOFF, base * 2);
    state.wsReconnectTimer = setTimeout(function () { state.wsReconnectTimer = null; connectWS(); }, delay);
  }
  // Called whenever the active socket is gone (real close, or abandoned by the
  // connect timeout). Clears presence state and schedules a retry.
  function onWsDown() {
    state.wsStatus = 'offline'; state.remoteUsers = []; state.yWaiters = {}; state.ySyncPending = false; state.lastPresenceKey = null;
    if (state.crdtActive) state.saveStatus = 'offline';
    stopWsHeartbeat();
    renderPresence(); updateHUD();
    wsScheduleReconnect();
  }
  function connectWS() {
    clearReconnectTimer();
    clearWsConnectTimer();
    if (!state.docId) return; // nothing to join yet
    // Never open a second socket while one is still connecting/open.
    if (state.ws && (state.ws.readyState === 0 || state.ws.readyState === 1)) return;
    try {
      var proto = location.protocol === 'https:' ? 'wss' : 'ws';
      var ws = new WebSocket(proto + '://' + location.host + '/ws');
      state.ws = ws;
      state.wsStatus = 'connecting';
      state.lastWsMessageAt = Date.now();
      renderPresence();
      startWsWatchdog(ws);
      state.wsConnectTimer = setTimeout(function () {
        state.wsConnectTimer = null;
        // Handshake never completed: abandon it and retry. This also covers
        // browsers that never fire onclose for a stuck CONNECTING socket.
        if (state.ws === ws && ws.readyState !== 1) {
          clearWsWatchdog();
          try { ws.close(); } catch (e) {}
          if (state.ws === ws) { state.ws = null; onWsDown(); }
        }
      }, WS_CONNECT_TIMEOUT);
      ws.onopen = function () {
        if (state.ws !== ws) { try { ws.close(); } catch (e) {} return; }
        clearWsConnectTimer();
        clearWsWatchdog();
        state.wsBackoff = 1000; // healthy again: reset backoff
        state.lastWsMessageAt = Date.now();
        state.wsStatus = 'online';
        sendJoin(); sendPresence(); startWsHeartbeat(); updateHUD();
      };
      ws.onmessage = function (ev) {
        if (state.ws !== ws) return;
        state.lastWsMessageAt = Date.now();
        var msg = null; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        handleWsMessage(msg);
      };
      ws.onclose = function (ev) {
        clearWsConnectTimer();
        if (state.ws !== ws) return; // stale socket from an earlier attempt
        clearWsWatchdog();
        state.ws = null;
        var code = ev && ev.code;
        // 4401/4403 are terminal: the session expired or this document is no
        // longer accessible. Retrying the socket would loop forever, so surface
        // the right UI and stop until the user acts (login / pick a document).
        if (code === 4401 || code === 4403) {
          state.wsStatus = 'offline'; state.remoteUsers = []; state.yWaiters = {};
          if (state.crdtActive) state.saveStatus = 'offline';
          stopWsHeartbeat();
          renderPresence(); updateHUD();
          if (code === 4401) location.replace('/');
          else openDocsModal();
          return;
        }
        onWsDown();
      };
      ws.onerror = function () {
        if (state.ws !== ws) return;
        // onclose normally follows; closing here guarantees a retry if it does not.
        try { ws.close(); } catch (e) {}
      };
    } catch (e) {
      state.wsStatus = 'offline';
      wsScheduleReconnect();
    }
  }
  // While the socket is open, prove the link is alive: the server answers a
  // presence message with a broadcast, so a long silence means the connection
  // is half-open and must be replaced.
  function startWsHeartbeat() {
    stopWsHeartbeat();
    state.lastWsMessageAt = Date.now();
    state.wsHeartbeatTimer = setInterval(function () {
      if (!state.ws || state.ws.readyState !== 1) return;
      // Hidden tabs are timer-throttled (Safari freezes them outright), so a
      // silent stretch there is not evidence of a dead link. The visibility
      // handler below re-validates as soon as the page is visible again.
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - (state.lastWsMessageAt || 0) > WS_DEAD_TIMEOUT) {
        var dead = state.ws;
        try { dead.close(); } catch (e) {}
        // Some browsers never fire onclose for a dead link; force a replacement
        // if nothing happened shortly after asking the socket to close.
        setTimeout(function () {
          if (state.ws === dead) { state.ws = null; onWsDown(); }
        }, 2000);
        return;
      }
      sendPresence();
    }, WS_HEARTBEAT_INTERVAL);
  }
  // If the socket opened before the document/CRDT finished loading, send the
  // initial Yjs state now that it is ready.
  function flushPendingYSync() {
    if (!state.ySyncPending) return;
    if (state.wsStatus !== 'online' || !state.crdtActive) return;
    state.ySyncPending = false;
    sendYFullSync();
  }
  function sendJoin() {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'join', docId: state.docId, clientId: state.clientId, name: state.user ? state.user.username : state.clientName, color: state.clientColor }));
    }
  }
  function currentPresenceSelection() {
    var nid = state.selectedNodeId;
    if (!nid || !state.doc || !state.doc.nodes[nid]) return { nodeId: null, iid: null, text: null };
    var t = state.doc.nodes[nid].text;
    // Instance ids (root, root#0, root#1#0, …) derive from the document
    // structure, so they match across clients; sending the selected iid lets
    // peers highlight the exact copy (home node vs reference instance) clicked.
    var iid = (state.selectedIid && state.view && state.view.nodeOf[state.selectedIid] === nid)
      ? state.selectedIid : null;
    return { nodeId: nid, iid: iid, text: String(t == null ? '' : t) };
  }
  function presenceKey(sel) {
    return (sel && sel.nodeId) ? (sel.nodeId + '\u001f' + (sel.iid || '') + '\u001f' + sel.text) : '';
  }
  function sendPresence() {
    if (!state.ws || state.ws.readyState !== 1) return;
    var sel = currentPresenceSelection();
    var key = presenceKey(sel);
    state.lastPresenceKey = key;
    try {
      state.ws.send(JSON.stringify({ type: 'presence', selection: sel.nodeId ? sel : null }));
    } catch (e) {
      // If the send failed, keep it "unsent" so the next update retries.
      state.lastPresenceKey = null;
    }
  }
  function handleWsMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'welcome') {
      state.wsStatus = 'online';
      if (msg.connId) state.connId = msg.connId;
      if (typeof msg.revision === 'number') state.revision = msg.revision;
      sendPresence();
      // The socket may open before the document has finished loading; in that
      // case CRDT isn't ready yet, so remember to sync once initCRDT runs.
      if (state.crdtActive) { state.ySyncPending = false; sendYFullSync(); } else state.ySyncPending = true;
      updateHUD();
    } else if (msg.type === 'presence') {
      state.remoteUsers = msg.users || []; renderPresence(); updateHUD();
    } else if (msg.type === 'doc-deleted') {
      handleDocDeleted(msg.docId);
    } else if (msg.type === 'snapshot') {
      if (state.snapshotsOpen) loadSnapshots();
    } else if (msg.type === 'yjs-state') {
      if (msg.update) applyYRemote(yFromB64(msg.update));
      if (typeof msg.revision === 'number') state.revision = msg.revision;
      updateHUD();
    } else if (msg.type === 'yjs-update') {
      if (msg.connId && msg.connId === state.connId) return;
      if (msg.update) applyYRemote(yFromB64(msg.update));
    } else if (msg.type === 'yjs-ack') {
      if (typeof msg.seq === 'number') {
        if (state.yWaiters[msg.seq]) state.yWaiters[msg.seq]();
        if (msg.seq >= state.yLastSent) { state.saveStatus = 'saved'; updateHUD(); }
      }
    } else if (msg.type === 'doc') {
      if (msg.restored) { handleRestoreNotice(msg); return; }
      if (typeof msg.revision === 'number') state.revision = msg.revision;
      if (state.crdtActive) return;
      if (state.readOnly) { state.previewStale = true; renderPreviewBanner(); return; }
      if (msg.connId && msg.connId === state.connId) return; // this very connection saved it
      if (state.saveTimer || state.saveStatus === 'saving') {
        state.remoteDirty = true; renderRemoteBanner();
      } else {
        reloadFromServer();
      }
    }
  }
  function reloadFromServer() {
    if (state.crdtActive) return Promise.resolve();
    if (state.readOnly) return Promise.resolve();
    return fetchDocContent().then(function (res) {
      var d = normalizeDoc(res && res.content);
      if (!d) return;
      var keepNode = state.selectedNodeId;
      state.doc = d;
      if (typeof res.revision === 'number') state.revision = res.revision;
      state.saveStatus = 'saved'; state.remoteDirty = false; renderRemoteBanner();
      recompute();
      if (keepNode && state.doc.nodes[keepNode]) {
        var home = MM.findHomeInstance(state.doc, state.instTree, keepNode);
        if (home && state.layoutResult && state.layoutResult.pos[home]) { state.selectedIid = home; state.selectedNodeId = keepNode; }
      }
      updateHUD();
    }).catch(function () {});
  }
  function renderPresence() {
    var panel = document.getElementById('presencePanel');
    var hasDoc = !!state.docId;
    // Presence is per-document: with no active document (login page, or all
    // documents deleted) there is nothing to show, so hide the panel instead of
    // leaving a confusing "在线 / 未连接".
    if (panel) panel.hidden = !hasDoc;
    var box = document.getElementById('presenceList'); if (!box) return;
    box.innerHTML = '';
    if (!hasDoc) return;
    var users = state.remoteUsers || [];
    if (!users.length) {
      var e = document.createElement('div'); e.className = 'presence-empty';
      e.textContent = state.wsStatus === 'online' ? T('暂无其他在线')
        : (state.wsStatus === 'connecting'
          ? (state.wsBackoff > 1000 ? T('正在重连…') : T('正在连接…'))
          : T('未连接'));
      box.appendChild(e); return;
    }
    for (var i = 0; i < users.length; i++) {
      (function (u) {
        var row = document.createElement('div'); row.className = 'presence-user';
        var dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = u.color || '#2563eb';
        var name = document.createElement('span'); name.className = 'name';
        name.textContent = (u.name || T('访客')) + (u.clientId === state.clientId ? T('（我）') : '');
        row.appendChild(dot); row.appendChild(name);
        if (u.selection && u.selection.text) {
          var sel = document.createElement('span'); sel.className = 'sel'; sel.textContent = '· ' + u.selection.text;
          row.appendChild(sel);
          row.title = name.textContent + ' · ' + u.selection.text;
        }
        box.appendChild(row);
      })(users[i]);
    }
  }
  function renderRemoteBanner() {
    var b = document.getElementById('remoteBanner'); if (!b) return;
    b.hidden = !state.remoteDirty;
  }

  function isReservedNodeId(id) {
    var k = String(id);
    return k === '__proto__' || k === 'constructor' || k === 'prototype';
  }
  function normalizeDoc(d) {
    if (!d || !d.nodes || typeof d.rootId !== 'string') return null;
    if (isReservedNodeId(d.rootId) || !d.nodes[d.rootId]) return null;
    for (var id in d.nodes) {
      // Guard against ids that shadow Object internals (see server validation).
      if (isReservedNodeId(id)) { delete d.nodes[id]; continue; }
      var n = d.nodes[id]; if (!n) continue;
      n.children = Array.isArray(n.children) ? n.children : [];
      n.refs = Array.isArray(n.refs) ? n.refs : [];
      n.collapsed = !!n.collapsed;
      if (n.text == null) n.text = '';
      if (n.post == null) n.post = '';
      n.tags = MM.normalizeTags(n.tags);
    }
    return { rootId: d.rootId, nodes: d.nodes };
  }
  function loadDocument() {
    return fetchDocContent().then(function (res) {
      var d = normalizeDoc(res && res.content);
      var rootTitle = d && d.nodes[d.rootId] ? String(d.nodes[d.rootId].text == null ? '' : d.nodes[d.rootId].text).trim() : '';
      if (rootTitle) state.docTitle = rootTitle;
      else if (res && res.title) state.docTitle = res.title;
      if (res && res.role) state.role = res.role;
      updateDocChrome();
      if (typeof res.revision === 'number') state.revision = res.revision;
      if (initCRDT(d)) {
        if (!state.doc) {
          state.doc = d || defaultSampleDoc();
          if (!d) crdtSyncLocal();
          state.saveStatus = d ? 'saved' : 'saving';
        } else {
          state.saveStatus = 'saved';
        }
        return;
      }
      if (d) { state.doc = d; state.saveStatus = 'saved'; }
      else {
        state.doc = defaultSampleDoc();
        state.saveStatus = 'idle';
        scheduleSave(true);
      }
    }).catch(function (e) {
      if (e && (e.message === 'auth' || e.message === 'forbidden')) {
        state.doc = null;
        if (e.message === 'auth') location.replace('/');
        else openDocsModal();
        return;
      }
      if (initCRDT(null)) {
        if (!state.doc) { state.doc = defaultSampleDoc(); crdtSyncLocal(); }
        state.saveStatus = 'offline';
        return;
      }
      state.doc = defaultSampleDoc();
      state.saveStatus = 'offline';
    });
  }

  function init() {
    MM.setMeasurer(makeMeasurer());
    initModalDrag();
    // A mouse click leaves the toolbar/menu button focused, and the canvas key
    // handler ignores shortcuts while a button has focus. Blur buttons after
    // pointer clicks so shortcuts keep working; keyboard activation
    // (e.detail === 0) keeps its focus for accessibility.
    document.addEventListener('click', function (e) {
      if (!e.detail) return;
      var t = e.target;
      var btn = t && t.closest ? t.closest('button') : null;
      if (btn && btn.blur) btn.blur();
    }, true);
    // The Milkdown bundle is ~2.7 MB. Warm it once the app has loaded so the
    // first "编辑详情" opens instantly instead of waiting on the download/parse.
    function warmPostEditor() { try { loadMilkdown(); } catch (e) {} }
    function scheduleWarm() {
      if (window.requestIdleCallback) window.requestIdleCallback(warmPostEditor, { timeout: 3000 });
      else setTimeout(warmPostEditor, 1200);
    }
    if (document.readyState === 'complete') scheduleWarm();
    else window.addEventListener('load', scheduleWarm);
    var hudBar = document.getElementById('hudbar');
    if (hudBar) hudBar.hidden = !HUD_ENABLED;
    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('beforeunload', function () {
      persistYLocal();
      if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; doSave(); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') persistYLocal();
      if (document.visibilityState === 'hidden' && state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; doSave(); }
      // Background tabs throttle timers, so a drop that happened while hidden may
      // still be waiting on a delayed retry. On return, reconnect right away.
      if (document.visibilityState === 'visible' && state.docId) {
        if (!state.ws || state.ws.readyState >= 2) {
          connectWS();
        } else if (state.ws.readyState === 1) {
          if (Date.now() - (state.lastWsMessageAt || 0) > WS_DEAD_TIMEOUT) {
            // The link went silent while hidden; replace it now instead of
            // waiting for the heartbeat judge and the retry backoff after it.
            var dead = state.ws;
            state.ws = null;
            try { dead.close(); } catch (e) {}
            onWsDown();
          } else {
            // Prove the link: the server answers presence with a broadcast.
            sendPresence();
          }
        }
      }
    });
    // The browser regained network: retry immediately instead of waiting out the
    // backoff timer.
    window.addEventListener('online', function () {
      if (!state.ws || state.ws.readyState >= 2) connectWS();
    });
    state.history = new MM.History(100);
    ensureClientIdentity();
    renderPresence();
    document.getElementById('docsClose').addEventListener('click', closeDocsModal);
    document.getElementById('docsModal').addEventListener('mousedown', function (e) { if (e.target === this) closeDocsModal(); });
    document.getElementById('newDocCancel').addEventListener('click', closeNewDocModal);
    document.getElementById('newDocCreate').addEventListener('click', createDocFromUI);
    var newDocInput = document.getElementById('newDocTitle');
    bindComposition(newDocInput);
    newDocInput.addEventListener('keydown', function (e) {
      // Enter is also used to confirm Chinese/Japanese IME candidates. Do not
      // treat that Enter as "create document".
      if (e.isComposing || e.keyCode === 229 || newDocInput._composing) return;
      if (e.key === 'Enter') { e.preventDefault(); createDocFromUI(); }
    });
    document.getElementById('newDocModal').addEventListener('mousedown', function (e) { if (e.target === this) closeNewDocModal(); });
    document.getElementById('shareClose').addEventListener('click', closeShareModal);
    document.getElementById('shareModal').addEventListener('mousedown', function (e) { if (e.target === this) closeShareModal(); });
    document.getElementById('inviteBtn').addEventListener('click', inviteMember);
    document.getElementById('inviteEmail').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); inviteMember(); }
    });
    document.getElementById('logoutBtn').addEventListener('click', logout);
    var upgradeBtn = document.getElementById('guestUpgradeBtn');
    if (upgradeBtn) upgradeBtn.addEventListener('click', function () { promptGuestUpgrade(); });
    // Requirement 7: the whole trial badge (countdown included) is a shortcut to
    // the register page, which upgrades the sandbox in place.
    var guestBadge = document.getElementById('guestBadge');
    if (guestBadge) {
      guestBadge.style.cursor = 'pointer';
      guestBadge.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        promptGuestUpgrade();
      });
    }
    var verifyBadgeBtn = document.getElementById('verifyBadgeBtn');
    if (verifyBadgeBtn) verifyBadgeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleVerifyMenu();
    });
    var verifyResendBtn = document.getElementById('verifyResendBtn');
    if (verifyResendBtn) verifyResendBtn.addEventListener('click', function () { resendVerification(); });
    document.addEventListener('click', function (e) {
      var menu = document.getElementById('verifyMenu');
      if (!menu || menu.hidden) return;
      if (e.target && e.target.closest && e.target.closest('#verifyBadge')) return;
      menu.hidden = true;
    });
    // Live countdown for guests and unverified accounts (updated once a second).
    setInterval(function () {
      if (state.isGuest || state.accountRole === 'unverified') updateGuestChrome();
    }, 1000);
    loadAuthProviders();
    requestAnimationFrame(loop);
    // Only now is the boot handshake (which hides the splash) actually running.
    // If init throws earlier, boot-failsafe.js reveals the app so the error
    // banner is visible instead of a stuck splash.
    window.__nousCanvasBooted = true;
    boot();
  }
  init();


})();
