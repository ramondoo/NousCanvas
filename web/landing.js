/* Landing page: intro + login/register card + trial link + pricing placeholder. */
(function () {
  'use strict';
  var T = window.T || function (s) { return s; };
  var state = { mode: 'login', providers: [], busy: false, isGuest: false };

  function $(id) { return document.getElementById(id); }
  function apiJson(url, options) {
    return fetch(url, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { ok: r.ok, status: r.status, j: j };
      });
    });
  }
  // The API writes errors in English. Customers should only ever see a short
  // localized sentence, so known messages are mapped and unknown ones fall back.
  var ERROR_TEXT = {
    'invalid email or password': '邮箱或密码不正确',
    'email or username already registered': '邮箱或用户名已被注册',
    'invalid email': '请输入有效的邮箱地址',
    'username must be 2-32 chars': '用户名需为 2–32 个字符',
    'password must be 8-200 chars': '密码需为 8–200 位',
    'passwords do not match': '两次输入的密码不一致',
    'email service is not configured': '邮件服务尚未配置，请联系管理员',
    'server public URL is not configured': '服务器配置不完整，请联系管理员',
    'too many requests, please retry later': '操作过于频繁，请稍后再试'
  };
  function errorText(res) {
    var raw = res && res.j && res.j.error ? String(res.j.error) : '';
    if (!raw) return T('请求失败');
    var key = ERROR_TEXT[raw.toLowerCase()];
    if (key) return T(key);
    return /[\u4e00-\u9fff]/.test(raw) ? raw : T('请求失败');
  }
  function setError(text) { var el = $('lpError'); if (el) el.textContent = text || ''; }
  function setNotice(text, link) {
    var el = $('lpNotice');
    if (!el) return;
    el.innerHTML = '';
    if (text) el.appendChild(document.createTextNode(text));
    if (link && isHttpUrl(link)) {
      if (text) el.appendChild(document.createTextNode(' '));
      var a = document.createElement('a');
      a.href = link; a.textContent = T('打开确认链接'); a.target = '_self'; a.rel = 'noopener';
      el.appendChild(a);
    }
  }
  function isHttpUrl(value) {
    try { var u = new URL(String(value)); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch (e) { return false; }
  }
  function queryParam(name) {
    try { return new URLSearchParams(location.search).get(name) || ''; } catch (e) { return ''; }
  }
  // Only same-origin absolute paths are valid post-login redirects.
  function nextPath() {
    var next = queryParam('next');
    if (!next || next.charAt(0) !== '/') return '/';
    try {
      var url = new URL(next, location.href);
      if (url.origin !== location.origin) return '/';
      return url.pathname + url.search + url.hash;
    } catch (e) {
      return '/';
    }
  }
  function setMode(mode) {
    state.mode = mode === 'register' ? 'register' : 'login';
    var buttons = document.querySelectorAll('[data-mode]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle('active', buttons[i].getAttribute('data-mode') === state.mode);
    }
    var userWrap = $('lpUsernameWrap');
    if (userWrap) userWrap.hidden = state.mode !== 'register';
    var confirmWrap = $('lpConfirmWrap');
    if (confirmWrap) confirmWrap.hidden = state.mode !== 'register';
    var submit = $('lpSubmit');
    if (submit) submit.textContent = state.mode === 'register' ? T('注册') : T('登录');
    setError('');
  }
  function providerStartUrl(id) {
    return '/api/auth/oauth/' + encodeURIComponent(id) + '/start?next=' + encodeURIComponent('/');
  }
  // `suggested` = provider ids that can prove the address the visitor typed.
  function renderProviders(suggested) {
    var wrap = $('lpProviders');
    var list = $('lpProviderList');
    if (!wrap || !list) return;
    list.innerHTML = '';
    if (!state.providers.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    for (var i = 0; i < state.providers.length; i++) {
      (function (p) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'lp-provider-btn' + (suggested && suggested.indexOf(p.id) >= 0 ? ' suggested' : '');
        b.textContent = T('使用 {provider} 登录', { provider: p.label });
        b.addEventListener('click', function () { location.href = providerStartUrl(p.id); });
        list.appendChild(b);
      })(state.providers[i]);
    }
  }
  function loadProviders() {
    return apiJson('/api/auth/providers').then(function (res) {
      state.providers = (res && res.ok && res.j && res.j.providers) || [];
      renderProviders();
    }).catch(function () {});
  }
  function submit(e) {
    if (e) e.preventDefault();
    if (state.busy) return;
    var email = ($('lpEmail').value || '').trim();
    var password = $('lpPassword').value || '';
    var username = ($('lpUsername').value || '').trim();
    var confirm = $('lpConfirm').value || '';
    var submitBtn = $('lpSubmit');
    setError('');
    setNotice('');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setError(T('请输入有效的邮箱地址')); return; }
    if (state.mode === 'register' && password !== confirm) {
      setError(T('两次输入的密码不一致'));
      return;
    }
    var lang = window.MMI18N ? window.MMI18N.lang : '';
    var body = state.mode === 'register'
      ? { email: email, username: username, password: password, passwordConfirm: confirm, lang: lang }
      : { email: email, password: password, lang: lang };
    state.busy = true;
    if (submitBtn) submitBtn.disabled = true;
    // A guest registering from the landing page upgrades the sandbox in place,
    // so its documents survive; a normal visitor uses the regular endpoint.
    var endpoint = (state.isGuest && state.mode === 'register')
      ? '/api/guest/upgrade'
      : '/api/auth/' + state.mode;
    apiJson(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) {
        if (res.j && res.j.code === 'email_not_verified') {
          setError(T('邮箱还未验证，请点击邮件中的确认链接。'));
          return;
        }
        if (res.j && res.j.code === 'account_exists') {
          // Registering a sandbox with an address that already has an account:
          // sign in instead; the login endpoint moves the sandbox documents over.
          setMode('login');
          setNotice(T('该邮箱已注册，请直接登录。登录后，试用期间编辑的内容会自动保存到你的账号。'));
          return;
        }
        if (res.j && res.j.code === 'use_third_party') {
          // Route an email login to the provider it was created with.
          var ids = (res.j.providers || []).map(function (p) { return p.id; });
          var labels = (res.j.providers || []).map(function (p) { return p.label; });
          renderProviders(ids);
          setNotice(labels.length
            ? T('该邮箱使用第三方账号注册，请使用 {providers} 登录。', { providers: labels.join(' / ') })
            : T('该邮箱使用第三方账号注册，请使用上方按钮登录。'));
          $('lpPassword').value = '';
          return;
        }
        var localized = new Error(errorText(res));
        localized.localized = true;
        throw localized;
      }
      if (res.j && res.j.verification_required && !res.j.user) {
        // The endpoint answers like a fresh registration even when the address
        // already exists, to avoid leaking which emails are registered.
        var verifyText = state.isGuest
          ? T('确认邮件已发送，点击链接后试用内容会保留。')
          : T('如果账号存在且未验证，新的确认邮件已发送。');
        setNotice(res.j.devVerificationUrl ? T('开发模式确认链接：') : verifyText, res.j.devVerificationUrl || null);
        return;
      }
      // Session cookie is set: go back to the document (or the landing root).
      if (submitBtn) submitBtn.textContent = T('正在进入…');
      location.assign(nextPath());
    }).catch(function (err) {
      var msg = err && err.message ? String(err.message) : '';
      if (err && err.localized) setError(msg);
      else setError(/[\u4e00-\u9fff]/.test(msg) ? msg : T('网络或服务异常，请稍后重试'));
    }).then(function () {
      state.busy = false;
      if (submitBtn) submitBtn.disabled = false;
    });
  }
  // Landing is also the upgrade entry for /try: remember whether this browser
  // holds a guest session so the register form can call /api/guest/upgrade.
  function loadSession() {
    return apiJson('/api/auth/me').then(function (res) {
      if (res.ok && res.j && res.j.user) state.isGuest = !!res.j.user.isGuest;
    }).catch(function () {});
  }
  function applyUpgradeContext() {
    if (queryParam('upgrade') !== '1' || !state.isGuest) return;
    setMode('register');
    setNotice(T('你正在试用模式；完成注册后当前内容会一并保留。'));
  }
  function handleQuery() {
    var p = null;
    try { p = new URLSearchParams(location.search); } catch (e) {}
    if (!p) return;
    var invite = p.get('invite');
    if (invite) loadInvite(invite);
    var email = p.get('email') || '';
    if (email) $('lpEmail').value = email;
    if (p.get('verified') === '1') {
      setNotice(T('邮箱已验证，请使用刚才的邮箱和密码登录。'));
      setMode('login');
    } else if (p.get('verify') === 'invalid') {
      setError(T('确认链接无效或已过期，请重新发送确认邮件。'));
    } else if (p.get('verify') === 'conflict') {
      setMode('register');
      setError(T('该邮箱或用户名已被占用，请换一个再试。'));
    }
    var oauth = p.get('oauth');
    if (oauth) {
      var messages = {
        denied: T('已取消第三方登录。'),
        invalid_state: T('第三方登录已过期，请重新点击登录按钮。'),
        error: T('第三方登录失败，请稍后重试或使用邮箱登录。'),
        account: T('无法为这个第三方账号创建登录，请换一种方式。'),
        config: T('服务器未正确配置第三方登录。')
      };
      setNotice(messages[oauth] || T('第三方登录失败，请重试。'));
    }
  }
  // Shareable invite link: prefill the invited address and point the visitor at
  // sign-up (or sign-in when the address already has an account).
  function loadInvite(token) {
    apiJson('/api/invites/' + encodeURIComponent(token)).then(function (res) {
      if (!res.ok || !res.j || !res.j.email) {
        setError(T('邀请链接无效或已被使用。'));
        return;
      }
      var info = res.j;
      var emailInput = $('lpEmail');
      if (emailInput) emailInput.value = info.email;
      setMode(info.hasAccount ? 'login' : 'register');
      setNotice(T('{inviter} 邀请你协作编辑「{doc}」，请使用 {email} 登录或注册。', {
        inviter: info.inviter || T('有人'),
        doc: info.docTitle || T('共享文档'),
        email: info.email
      }));
    }).catch(function () {
      setError(T('邀请链接无效或已被使用。'));
    });
  }
  function init() {
    // The landing page needs its own language switch; the editor exposes one in
    // its Help menu, but visitors may never reach the editor.
    var langBtn = $('lpLang');
    if (langBtn && window.MMI18N) {
      var isEnglish = window.MMI18N.lang === 'en';
      langBtn.textContent = isEnglish ? '中文' : 'English';
      langBtn.title = isEnglish ? T('切换为中文') : T('切换为英文');
      langBtn.setAttribute('aria-label', langBtn.title);
      langBtn.addEventListener('click', function () { window.MMI18N.toggle(); });
    }
    var form = $('lpForm');
    if (form) form.addEventListener('submit', submit);
    var tabs = document.querySelectorAll('[data-mode]');
    for (var i = 0; i < tabs.length; i++) {
      (function (b) {
        b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
      })(tabs[i]);
    }
    // Highlight the matching provider as soon as the address is recognizable.
    var emailInput = $('lpEmail');
    if (emailInput) {
      emailInput.addEventListener('blur', function () {
        var domain = (emailInput.value || '').split('@')[1] || '';
        var wanted = [];
        if (/^(gmail|googlemail)\.com$/i.test(domain)) wanted = ['google'];
        else if (/^(icloud|me|mac)\.com$/i.test(domain) || /^privaterelay\.appleid\.com$/i.test(domain)) wanted = ['apple'];
        else if (/^(qq|foxmail)\.com$/i.test(domain)) wanted = ['qq'];
        else if (/^(feishu|larksuite|bytedance)\.com$/i.test(domain)) wanted = ['feishu'];
        else if (/^(dingtalk|aliyun)\.com$/i.test(domain)) wanted = ['dingtalk'];
        renderProviders(wanted);
      });
    }
    setMode('login');
    handleQuery();
    loadSession().then(applyUpgradeContext);
    loadProviders();
  }
  init();
})();

