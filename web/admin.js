/* Admin dashboard: renders GET /api/admin/stats (admin-only aggregate JSON). */
(function () {
  'use strict';
  var T = window.T || function (s) { return s; };
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var state = { days: 30, data: null, busy: false };

  function $(id) { return document.getElementById(id); }
  function num(n) {
    var v = Number(n) || 0;
    try { return v.toLocaleString(window.MMI18N && window.MMI18N.lang === 'en' ? 'en-US' : 'zh-CN'); }
    catch (e) { return String(v); }
  }
  function compact(n) {
    var v = Number(n) || 0;
    if (Math.abs(v) >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (Math.abs(v) >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(v));
  }
  function fmtDuration(ms) {
    var v = Number(ms) || 0;
    if (v <= 0) return '–';
    if (v < 1000) return Math.round(v) + ' ms';
    return (v / 1000).toFixed(1) + ' s';
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '–';
    try { return d.toLocaleString(window.MMI18N && window.MMI18N.lang === 'en' ? 'en-US' : 'zh-CN'); }
    catch (e) { return d.toISOString(); }
  }
  function fmtBytes(n) {
    var v = Number(n);
    if (!isFinite(v) || v < 0) return '–';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (v >= 1024 && i < units.length - 1) { v = v / 1024; i++; }
    return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + units[i];
  }
  function fmtPercent(p) {
    var v = Number(p);
    if (p == null || !isFinite(v)) return '–';
    return (Math.round(v * 10) / 10) + '%';
  }
  function shortDate(key) { return String(key || '').slice(5); }
  function setText(id, text) { var el = $(id); if (el) el.textContent = text; }
  function setStatus(text, isError) {
    var el = $('adStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'ad-status' + (isError ? ' error' : '');
  }

  // ---- tiny SVG charts (no external library, CSP-friendly) -----------------
  function svgEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) el.setAttribute(k, attrs[k]);
    }
    return el;
  }
  function axes(host, W, H, padL, padR, padT, padB, series, valueOf) {
    var values = series.map(valueOf);
    var max = Math.max.apply(null, values.concat([0]));
    var min = Math.min.apply(null, values.concat([0]));
    if (max === min) max = min + 1;
    var innerW = W - padL - padR, innerH = H - padT - padB;
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img' });
    for (var g = 0; g <= 2; g++) {
      var val = min + (max - min) * g / 2;
      var gy = padT + innerH - innerH * (val - min) / (max - min);
      svg.appendChild(svgEl('line', { class: 'ad-grid', x1: padL, y1: gy, x2: W - padR, y2: gy }));
      var label = svgEl('text', { class: 'ad-axis', x: 2, y: gy + 3 });
      label.textContent = compact(val);
      svg.appendChild(label);
    }
    if (series.length) {
      var first = svgEl('text', { class: 'ad-axis', x: padL, y: H - 4 });
      first.textContent = shortDate(series[0].date);
      svg.appendChild(first);
      var last = svgEl('text', { class: 'ad-axis', x: W - padR, y: H - 4, 'text-anchor': 'end' });
      last.textContent = shortDate(series[series.length - 1].date);
      svg.appendChild(last);
    }
    return {
      svg: svg,
      x: function (i) { return padL + (series.length <= 1 ? innerW / 2 : innerW * i / (series.length - 1)); },
      y: function (v) { return padT + innerH - innerH * (v - min) / (max - min); },
      base: H - padB
    };
  }
  /** Running-total line with a soft area fill. */
  function lineChart(host, series, field) {
    if (!host) return;
    host.textContent = '';
    if (!series || !series.length) return;
    var a = axes(host, 560, 150, 38, 10, 10, 20, series, function (d) { return Number(d[field]) || 0; });
    var pts = series.map(function (d, i) { return a.x(i).toFixed(1) + ',' + a.y(Number(d[field]) || 0).toFixed(1); });
    a.svg.appendChild(svgEl('path', { class: 'ad-area', d: 'M ' + a.x(0) + ',' + a.base + ' L ' + pts.join(' L ') + ' L ' + a.x(series.length - 1) + ',' + a.base + ' Z' }));
    a.svg.appendChild(svgEl('polyline', { class: 'ad-line', points: pts.join(' ') }));
    host.appendChild(a.svg);
  }
  /** Per-day bars, used for the AI call volume. */
  function barChart(host, series) {
    if (!host) return;
    host.textContent = '';
    if (!series || !series.length) return;
    var a = axes(host, 560, 150, 38, 10, 10, 20, series, function (d) { return Number(d.count) || 0; });
    var slot = (560 - 48) / series.length;
    var width = Math.max(1.5, Math.min(14, slot * 0.66));
    series.forEach(function (d, i) {
      var v = Number(d.count) || 0;
      var top = a.y(v);
      var h = Math.max(v > 0 ? 1.5 : 0, a.base - top);
      a.svg.appendChild(svgEl('rect', {
        class: 'ad-bar',
        x: (a.x(i) - width / 2).toFixed(1), y: (a.base - h).toFixed(1),
        width: width.toFixed(1), height: h.toFixed(1), rx: 1.5
      }));
    });
    host.appendChild(a.svg);
  }
  /** PV bars with the UV series drawn as a line on the same axes. */
  function barLineChart(host, series) {
    if (!host) return;
    host.textContent = '';
    if (!series || !series.length) return;
    var a = axes(host, 560, 150, 38, 10, 10, 20, series, function (d) {
      return Math.max(Number(d.count) || 0, Number(d.visitors) || 0);
    });
    var slot = (560 - 48) / series.length;
    var width = Math.max(1.5, Math.min(14, slot * 0.66));
    series.forEach(function (d, i) {
      var v = Number(d.count) || 0;
      var top = a.y(v);
      var h = Math.max(v > 0 ? 1.5 : 0, a.base - top);
      a.svg.appendChild(svgEl('rect', {
        class: 'ad-bar',
        x: (a.x(i) - width / 2).toFixed(1), y: (a.base - h).toFixed(1),
        width: width.toFixed(1), height: h.toFixed(1), rx: 1.5
      }));
    });
    var pts = series.map(function (d, i) {
      return a.x(i).toFixed(1) + ',' + a.y(Number(d.visitors) || 0).toFixed(1);
    });
    a.svg.appendChild(svgEl('polyline', { class: 'ad-line-uv', points: pts.join(' ') }));
    series.forEach(function (d, i) {
      a.svg.appendChild(svgEl('circle', {
        class: 'ad-uv-dot',
        cx: a.x(i).toFixed(1), cy: a.y(Number(d.visitors) || 0).toFixed(1), r: 1.8
      }));
    });
    host.appendChild(a.svg);
  }

  // ---- rendering -----------------------------------------------------------
  var KIND_LABELS = { summary: '总结', report: '报告', mindmap: '文字转导图', edit: '修改文档' };
  function kindLabel(kind) {
    return KIND_LABELS[kind] ? T(KIND_LABELS[kind]) : String(kind || '–');
  }
  function sumCount(series) {
    return (series || []).reduce(function (sum, d) { return sum + (Number(d.count) || 0); }, 0);
  }
  function renderAiKinds(rows) {
    var body = $('adAiKinds');
    if (!body) return;
    body.textContent = '';
    var list = rows || [];
    $('adAiEmpty').hidden = list.length > 0;
    list.forEach(function (row) {
      var tr = document.createElement('tr');
      [kindLabel(row.kind), num(row.calls), num(row.failed), num(row.tokens), fmtDuration(row.avgDurationMs)]
        .forEach(function (value) {
          var td = document.createElement('td');
          td.textContent = value;
          tr.appendChild(td);
        });
      body.appendChild(tr);
    });
  }
  /** Host readings: disk and memory are instant, CPU is a short sample. */
  function renderSystem(system) {
    var disk = system && system.disk;
    setText('adDiskUsed', disk ? fmtPercent(disk.usedPercent) : '–');
    setText('adDiskUsedAbs', disk ? fmtBytes(disk.used) : '–');
    setText('adDiskFree', disk ? fmtBytes(disk.free) : '–');
    setText('adDiskTotal', disk ? fmtBytes(disk.total) : '–');

    var memory = system && system.memory;
    setText('adMemoryUsed', memory ? fmtPercent(memory.usedPercent) : '–');
    setText('adMemoryUsedAbs', memory ? fmtBytes(memory.used) : '–');
    setText('adMemoryAvailable', memory ? fmtBytes(memory.available) : '–');
    setText('adMemoryTotal', memory ? fmtBytes(memory.total) : '–');

    var cpu = system && system.cpu;
    setText('adCpuUsed', cpu ? fmtPercent(cpu.usedPercent) : '–');
    setText('adCpuCores', cpu ? num(cpu.cores) : '–');
    var load = $('adCpuLoad');
    if (load) {
      load.textContent = cpu && cpu.loadavg
        ? cpu.loadavg.map(function (n) { return (Math.round(Number(n) * 100) / 100).toFixed(2); }).join(' / ')
        : '–';
      load.title = T('1 / 5 / 15 分钟平均负载');
    }
  }

  function render() {
    var d = state.data;
    if (!d) return;
    setText('adUsersTotal', num(d.users.total));
    setText('adUsersVerified', num(d.users.verified));
    setText('adUsersUnverified', num(d.users.unverified));
    setText('adUsersGuests', num(d.users.guests));
    setText('adUsersActive', num(d.users.active7d));
    if (d.visits) {
      setText('adVisitsToday', num(d.visits.today));
      setText('adVisits7d', num(d.visits.last7d));
      setText('adVisitsTotal', num(d.visits.total));
      setText('adUvToday', num(d.visits.uniqueToday));
      setText('adUv7d', num(d.visits.unique7d));
      setText('adUvTotal', num(d.visits.uniqueTotal));
    }
    setText('adDocsTotal', num(d.documents.total));
    setText('adSnapshotsTotal', num(d.snapshots.total));
    setText('adUploadsTotal', num(d.uploads.total));
    setText('adFeedbackTotal', num(d.feedback.total));

    setText('adAiTotal', num(d.ai.total));
    setText('adAiToday', num(d.ai.today));
    setText('adAi7d', num(d.ai.last7d));
    setText('adAiFailed', num(d.ai.failed));
    setText('adAiTokens', num(d.ai.totalTokens));
    setText('adAiPrompt', num(d.ai.promptTokens));
    setText('adAiCompletion', num(d.ai.completionTokens));
    setText('adAiAvg', fmtDuration(d.ai.avgDurationMs));
    renderSystem(d.system);

    setText('adUpdated', T('数据生成于 {time}', { time: fmtTime(d.generatedAt) }));
    $('adCharts').hidden = false;

    var growth = d.growth || {};
    lineChart($('adChartUsers'), growth.users, 'total');
    lineChart($('adChartDocs'), growth.documents, 'total');
    barChart($('adChartAi'), growth.ai);
    var visits = d.visits || { byDay: [] };
    barLineChart($('adChartVisits'), visits.byDay);
    setText('adUsersDelta', T('窗口内新增 {n}', { n: num(sumCount(growth.users)) }));
    setText('adDocsDelta', T('窗口内改动 {n}', { n: num(sumCount(growth.documents)) }));
    setText('adAiDelta', T('窗口内 {n} 次', { n: num(sumCount(growth.ai)) }));
    setText('adVisitsDelta', T('窗口内 {n} 次 · 柱 PV · 线 UV', { n: num(sumCount(visits.byDay)) }));

    renderAiKinds(d.ai.byKind);
    setText('adAiSince', d.ai.since
      ? T('AI 调用从 {time} 开始记录。', { time: fmtTime(new Date(d.ai.since).toISOString()) })
      : T('这台服务器还没有记录过 AI 调用。'));
  }

  // ---- feedback inbox ------------------------------------------------------
  // Loaded separately from the aggregates so a long inbox never blocks the
  // dashboard, and so "load more" can append without refetching everything.
  var FEEDBACK_PAGE = 20;
  var feedback = { items: [], before: 0, beforeId: '', done: false, busy: false };

  function chip(label, value, title) {
    var span = document.createElement('span');
    var b = document.createElement('b');
    b.textContent = label;
    span.appendChild(b);
    span.appendChild(document.createTextNode(value ? ' ' + value : ' –'));
    if (title) span.title = title;
    return span;
  }

  function renderFeedback() {
    var host = $('adFeedbackList');
    if (!host) return;
    host.textContent = '';
    feedback.items.forEach(function (row) {
      var item = document.createElement('article');
      item.className = 'ad-fb-item';
      var meta = document.createElement('div');
      meta.className = 'ad-fb-meta';
      meta.appendChild(chip(T('时间'), fmtTime(new Date(row.createdAt).toISOString())));
      meta.appendChild(chip(T('账号'), row.email || row.userId || T('已删除')));
      meta.appendChild(chip(T('文档'), row.docTitle || row.docId || T('未关联文档'),
        row.docId ? T('文档 ID') + ' ' + row.docId : ''));
      meta.appendChild(chip(T('页面'), row.page || '–', row.page || ''));
      meta.appendChild(chip(T('用户代理'), row.userAgent || '–', row.userAgent || ''));
      item.appendChild(meta);
      var msg = document.createElement('p');
      msg.className = 'ad-fb-msg';
      msg.textContent = row.message || '';
      item.appendChild(msg);
      host.appendChild(item);
    });
    var empty = $('adFeedbackEmpty');
    if (empty) empty.hidden = feedback.items.length > 0;
    var more = $('adFeedbackMore');
    if (more) more.hidden = feedback.done || feedback.items.length === 0;
  }

  function loadFeedback(reset) {
    if (feedback.busy) return;
    feedback.busy = true;
    var more = $('adFeedbackMore');
    if (more) more.disabled = true;
    if (reset) { feedback.items = []; feedback.before = 0; feedback.beforeId = ''; feedback.done = false; }
    var url = '/api/admin/feedback?limit=' + FEEDBACK_PAGE
      + (feedback.before
        ? '&before=' + encodeURIComponent(feedback.before) + '&beforeId=' + encodeURIComponent(feedback.beforeId)
        : '');
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { location.replace('/'); return null; }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!json) return;
        var rows = (json && json.feedback) || [];
        feedback.items = feedback.items.concat(rows);
        if (rows.length) {
          feedback.before = rows[rows.length - 1].createdAt;
          feedback.beforeId = rows[rows.length - 1].id;
        }
        feedback.done = rows.length < FEEDBACK_PAGE;
        renderFeedback();
      })
      .catch(function (e) {
        console.warn('[admin] feedback failed: ' + (e && e.message ? e.message : e));
        setStatus(T('无法加载反馈'), true);
      })
      .then(function () {
        feedback.busy = false;
        if (more) more.disabled = false;
      });
  }

  // ---- user list -----------------------------------------------------------
  // Separate paginated endpoint from the aggregates: the dashboard may hold
  // thousands of accounts, and paging keeps the payload small.
  var USERS_PAGE = 20;
  var users = { items: [], total: 0, offset: 0, busy: false, sent: {} };

  function roleBadge(row) {
    var cls = 'ad-badge';
    var label;
    if (row.isGuest) { cls += ' ad-badge-guest'; label = T('访客'); }
    else if (!row.emailVerified) { cls += ' ad-badge-unverified'; label = T('未验证'); }
    else if (row.isAdmin) { cls += ' ad-badge-admin'; label = T('管理员'); }
    else { cls += ' ad-badge-verified'; label = T('已验证'); }
    var span = document.createElement('span');
    span.className = cls;
    span.textContent = label;
    return span;
  }

  function td(text, className, title) {
    var cell = document.createElement('td');
    if (className) cell.className = className;
    cell.textContent = text;
    if (title) cell.title = title;
    return cell;
  }

  function sendVerification(row, btn) {
    btn.disabled = true;
    btn.textContent = T('发送中…');
    fetch('/api/admin/users/' + encodeURIComponent(row.id) + '/send-verification', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) { location.replace('/'); return null; }
      return res.json().catch(function () { return {}; })
        .then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
    }).then(function (out) {
      if (!out) return;
      if (!out.ok) {
        var error = (out.body && out.body.error) || '';
        var message = T('验证邮件发送失败');
        if (/guest accounts/i.test(error)) message = T('访客账号不能发送验证邮件');
        else if (/already verified/i.test(error)) message = T('对方已经验证邮箱');
        else if (/not configured/i.test(error)) message = T('邮件服务尚未配置，请联系管理员');
        else if (out.status === 429) message = T('操作过于频繁，请稍后再试');
        setStatus(message, true);
        btn.disabled = false;
        btn.textContent = T('发送验证邮件');
        return;
      }
      users.sent[row.id] = (out.body && out.body.devVerificationUrl) || true;
      setStatus(T('验证邮件已发送'));
      renderUsers();
    }).catch(function (e) {
      setStatus(T('验证邮件发送失败'), true);
      console.warn('[admin] send verification failed: ' + (e && e.message ? e.message : e));
      btn.disabled = false;
      btn.textContent = T('发送验证邮件');
    });
  }

  function userRow(row) {
    var tr = document.createElement('tr');
    tr.appendChild(td(row.username || '–', 'ad-user-name'));
    tr.appendChild(td(row.email || '–', 'ad-user-mail', row.email || ''));
    var state = document.createElement('td');
    state.appendChild(roleBadge(row));
    tr.appendChild(state);
    tr.appendChild(td(fmtTime(new Date(row.createdAt).toISOString())));
    tr.appendChild(td(row.lastLoginAt ? fmtTime(new Date(row.lastLoginAt).toISOString()) : '–'));

    var action = document.createElement('td');
    action.className = 'ad-user-actions';
    if (!row.isGuest && !row.emailVerified) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ad-user-action';
      btn.textContent = users.sent[row.id] ? T('重新发送') : T('发送验证邮件');
      btn.addEventListener('click', function () { sendVerification(row, btn); });
      action.appendChild(btn);
      // Development without SMTP: the generated link is shown so it can be
      // opened without digging through the outbox directory.
      var devUrl = users.sent[row.id];
      if (typeof devUrl === 'string') {
        var link = document.createElement('a');
        link.href = devUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = T('打开验证链接');
        action.appendChild(link);
      }
    } else {
      action.textContent = '–';
    }
    tr.appendChild(action);
    return tr;
  }

  function renderUsers() {
    var body = $('adUserRows');
    if (!body) return;
    body.textContent = '';
    users.items.forEach(function (row) { body.appendChild(userRow(row)); });
    var empty = $('adUsersEmpty');
    if (empty) empty.hidden = users.items.length > 0 || users.busy;
    var pages = Math.max(1, Math.ceil(users.total / USERS_PAGE));
    var page = Math.floor(users.offset / USERS_PAGE) + 1;
    setText('adUsersPage', users.busy && !users.items.length
      ? T('加载中…')
      : T('第 {page} / {pages} 页 · 共 {total} 个用户', { page: page, pages: pages, total: num(users.total) }));
    var prev = $('adUsersPrev');
    if (prev) prev.disabled = users.busy || users.offset <= 0;
    var next = $('adUsersNext');
    if (next) next.disabled = users.busy || users.offset + USERS_PAGE >= users.total;
  }

  function loadUsers(reset) {
    if (users.busy) return;
    users.busy = true;
    if (reset) { users.items = []; users.total = 0; users.offset = 0; }
    renderUsers();
    var url = '/api/admin/users?limit=' + USERS_PAGE + '&offset=' + users.offset;
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { location.replace('/'); return null; }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!json) return;
        users.items = (json && json.users) || [];
        users.total = Number(json && json.total) || 0;
        users.offset = Number(json && json.offset) || 0;
        users.busy = false;
        renderUsers();
      })
      .catch(function (e) {
        users.busy = false;
        renderUsers();
        setStatus(T('无法加载用户列表'), true);
        console.warn('[admin] users failed: ' + (e && e.message ? e.message : e));
      });
  }

  // ---- data ----------------------------------------------------------------
  function load() {
    if (state.busy) return;
    state.busy = true;
    var btn = $('adRefresh');
    if (btn) btn.disabled = true;
    setStatus(T('加载中…'));
    fetch('/api/admin/stats?days=' + encodeURIComponent(state.days), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (res) {
      // The session expired or the account is no longer an admin.
      if (res.status === 401 || res.status === 403) { location.replace('/'); return null; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (json) {
      if (!json) return;
      state.data = json;
      render();
      setStatus('');
    }).catch(function (e) {
      setStatus(T('无法加载统计数据'), true);
      console.warn('[admin] stats failed: ' + (e && e.message ? e.message : e));
    }).then(function () {
      state.busy = false;
      if (btn) btn.disabled = false;
    });
  }

  /** The signed-in admin, shown in the header. Failure is not fatal. */
  function loadIdentity() {
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (json) {
        var user = json && json.user;
        setText('adWho', user ? (user.username || user.email || '') : '');
      })
      .catch(function () {});
  }

  function init() {
    var range = $('adRange');
    try {
      var requested = Number(new URLSearchParams(location.search).get('days'));
      if ([7, 30, 90].indexOf(requested) >= 0) { state.days = requested; range.value = String(requested); }
    } catch (e) {}
    if (range) {
      state.days = Number(range.value) || state.days;
      range.addEventListener('change', function () {
        state.days = Number(range.value) || 30;
        load();
      });
    }
    var refresh = $('adRefresh');
    if (refresh) refresh.addEventListener('click', function () { load(); loadFeedback(true); loadUsers(true); });
    var more = $('adFeedbackMore');
    if (more) more.addEventListener('click', function () { loadFeedback(false); });
    var usersPrev = $('adUsersPrev');
    if (usersPrev) usersPrev.addEventListener('click', function () {
      if (users.offset <= 0) return;
      users.offset = Math.max(0, users.offset - USERS_PAGE);
      loadUsers(false);
    });
    var usersNext = $('adUsersNext');
    if (usersNext) usersNext.addEventListener('click', function () {
      users.offset += USERS_PAGE;
      loadUsers(false);
    });
    var lang = $('adLang');
    if (lang) {
      lang.textContent = (window.MMI18N && window.MMI18N.lang === 'en') ? '中文' : 'English';
      lang.addEventListener('click', function () {
        if (window.MMI18N) window.MMI18N.toggle();
      });
    }
    // Keep the numbers fresh while the tab is visible; one minute is enough for
    // a dashboard that reads a SQLite file on the same box.
    setInterval(function () { if (!document.hidden) load(); }, 60000);
    loadIdentity();
    load();
    loadUsers(true);
    loadFeedback(true);
  }

  init();
})();
