// Third-party sign-in (OAuth 2.0).
//
// One generic authorization-code flow, one provider table. A provider is enabled
// only when its client id/secret are configured, so a deployment that only wants
// Google leaves the other buttons hidden. Endpoints are overridable so a
// self-hosted gateway or a mock can be used without code changes:
//   NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID / _CLIENT_SECRET
import crypto from 'node:crypto';
import { adminEmails, env, envFlag } from '../config.js';
import { db } from '../db.js';
import { applyAdminFlag } from '../auth/roles.js';
import { makePassword } from '../auth/passwords.js';
import { newId, normalizeEmail, parseMaybeJson } from '../lib/util.js';
import { claimLegacyShared, createDocument, listDocuments } from './documents.js';
import { acceptPendingInvites, activateUser, uniqueOAuthEmail, uniqueUsername } from './users.js';

const OAUTH_MOCK = envFlag('OAUTH_MOCK', false);

function oauthProviderEnv(name, key) {
  return String(env('OAUTH_' + name.toUpperCase() + '_' + key) || '').trim();
}
function oauthEndpoint(name, key, fallback) {
  const raw = oauthProviderEnv(name, key);
  return raw ? raw : fallback;
}

const oauthProviders = {
  google: {
    label: 'Google',
    scope: 'openid email profile',
    authorizeUrl: oauthEndpoint('GOOGLE', 'AUTHORIZE_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
    tokenUrl: oauthEndpoint('GOOGLE', 'TOKEN_URL', 'https://oauth2.googleapis.com/token'),
    userInfoUrl: oauthEndpoint('GOOGLE', 'USERINFO_URL', 'https://openidconnect.googleapis.com/v1/userinfo'),
    async fetchIdentity(tokenJson) {
      const info = await oauthGetJson(this.userInfoUrl, tokenJson.access_token);
      return { id: info.sub, email: info.email, name: info.name || info.given_name };
    }
  },
  apple: {
    label: 'Apple',
    scope: 'name email',
    authorizeUrl: oauthEndpoint('APPLE', 'AUTHORIZE_URL', 'https://appleid.apple.com/auth/authorize'),
    tokenUrl: oauthEndpoint('APPLE', 'TOKEN_URL', 'https://appleid.apple.com/auth/token'),
    authorizeExtra: { response_mode: 'form_post' },
    // Apple returns no profile endpoint: identity is in the id_token.
    async fetchIdentity(tokenJson) {
      const payload = decodeJwtPayload(tokenJson.id_token);
      if (!payload) throw new Error('apple id_token missing');
      return { id: payload.sub, email: payload.email, name: '' };
    }
  },
  wechat: {
    label: 'WeChat',
    scope: 'snsapi_login',
    authorizeUrl: oauthEndpoint('WECHAT', 'AUTHORIZE_URL', 'https://open.weixin.qq.com/connect/qrconnect'),
    tokenUrl: oauthEndpoint('WECHAT', 'TOKEN_URL', 'https://api.weixin.qq.com/sns/oauth2/access_token'),
    userInfoUrl: oauthEndpoint('WECHAT', 'USERINFO_URL', 'https://api.weixin.qq.com/sns/userinfo'),
    async fetchIdentity(tokenJson) {
      const url = this.userInfoUrl + '?access_token=' + encodeURIComponent(tokenJson.access_token || '')
        + '&openid=' + encodeURIComponent(tokenJson.openid || '') + '&lang=zh_CN';
      const info = await oauthGetJson(url);
      return { id: info.openid || tokenJson.openid, email: '', name: info.nickname };
    }
  },
  qq: {
    label: 'QQ',
    scope: 'get_user_info',
    authorizeUrl: oauthEndpoint('QQ', 'AUTHORIZE_URL', 'https://graph.qq.com/oauth2.0/authorize'),
    tokenUrl: oauthEndpoint('QQ', 'TOKEN_URL', 'https://graph.qq.com/oauth2.0/token'),
    async fetchIdentity(tokenJson) {
      const at = tokenJson.access_token || '';
      const me = await oauthGetJson('https://graph.qq.com/oauth2.0/me?access_token=' + encodeURIComponent(at) + '&fmt=json');
      const openid = me.openid || me.open_id || '';
      let info = {};
      if (openid) {
        info = await oauthGetJson('https://graph.qq.com/user/get_user_info?access_token=' + encodeURIComponent(at)
          + '&oauth_consumer_key=' + encodeURIComponent(this.clientId || '')
          + '&openid=' + encodeURIComponent(openid));
      }
      return { id: openid, email: '', name: info.nickname };
    }
  },
  feishu: {
    label: 'Feishu',
    scope: '',
    authorizeUrl: oauthEndpoint('FEISHU', 'AUTHORIZE_URL', 'https://open.feishu.cn/open-apis/authen/v1/authorize'),
    tokenUrl: oauthEndpoint('FEISHU', 'TOKEN_URL', 'https://open.feishu.cn/open-apis/authen/v2/oauth/token'),
    userInfoUrl: oauthEndpoint('FEISHU', 'USERINFO_URL', 'https://open.feishu.cn/open-apis/authen/v1/user_info'),
    tokenStyle: 'json',
    async fetchIdentity(tokenJson) {
      const accessToken = tokenJson.access_token || (tokenJson.data && tokenJson.data.access_token) || '';
      const res = await oauthGetJson(this.userInfoUrl, accessToken);
      const info = (res && res.data) || res || {};
      return { id: info.open_id || info.user_id || info.union_id, email: info.email || info.enterprise_email || '', name: info.name };
    }
  },
  dingtalk: {
    label: 'DingTalk',
    scope: 'openid',
    authorizeUrl: oauthEndpoint('DINGTALK', 'AUTHORIZE_URL', 'https://login.dingtalk.com/oauth2/auth'),
    tokenUrl: oauthEndpoint('DINGTALK', 'TOKEN_URL', 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken'),
    userInfoUrl: oauthEndpoint('DINGTALK', 'USERINFO_URL', 'https://api.dingtalk.com/v1.0/contact/users/me'),
    tokenStyle: 'json',
    tokenBody({ code, redirectUri, clientId, clientSecret }) {
      return { clientId, clientSecret, code, grantType: 'authorization_code' };
    },
    async fetchIdentity(tokenJson) {
      const accessToken = tokenJson.accessToken || tokenJson.access_token || '';
      const res = await oauthFetch(this.userInfoUrl, { headers: { 'x-acs-dingtalk-access-token': accessToken } });
      const info = parseMaybeJson(res.text) || {};
      return { id: info.unionId || info.openId, email: info.email || '', name: info.nick || info.nickname };
    }
  }
};

// A dev/test provider that never touches the network: the authorize step
// redirects straight back with `code=mock:<email>:<subject>`. Enabled only with
// NOUSCANVAS_OAUTH_MOCK=1 and never listed in production by default.
if (OAUTH_MOCK) {
  oauthProviders.mock = {
    label: 'Mock',
    scope: '',
    async fetchIdentity(tokenJson) {
      const parts = String(tokenJson.mock_code || '').split(':');
      return { id: parts[2] || '0', email: parts[1] || '', name: 'Mock User' };
    }
  };
}
for (const [id, def] of Object.entries(oauthProviders)) {
  def.id = id;
  def.clientId = oauthProviderEnv(id, 'CLIENT_ID');
  def.clientSecret = oauthProviderEnv(id, 'CLIENT_SECRET');
  def.redirectPath = '/api/auth/oauth/' + id + '/callback';
  // The mock provider is controlled solely by its flag.
  def.enabled = id === 'mock'
    ? OAUTH_MOCK
    : !!(def.clientId && def.clientSecret);
}

/** Provider definition by id (undefined when unknown). */
export function oauthProvider(id) {
  return oauthProviders[id];
}

export function enabledOAuthProviders() {
  return Object.values(oauthProviders).filter((def) => def.enabled);
}

/** Public provider list for the login card (never includes secrets). */
export function oauthProviderList() {
  return enabledOAuthProviders().map((def) => ({ id: def.id, label: def.label }));
}

/** Providers already linked to an account (used by the "use third party" hint). */
export function oauthProvidersForUser(userId) {
  const rows = db.prepare('SELECT DISTINCT provider FROM oauth_accounts WHERE user_id = ?').all(userId);
  const enabled = new Set(enabledOAuthProviders().map((def) => def.id));
  const out = [];
  for (const row of rows) {
    if (!enabled.has(row.provider)) continue;
    const def = oauthProviders[row.provider];
    if (def) out.push({ id: def.id, label: def.label });
  }
  return out;
}

// ---- transport helpers ---------------------------------------------------
function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length < 2) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

async function oauthFetch(url, options) {
  const init = Object.assign({}, options || {});
  init.signal = AbortSignal.timeout(15000);
  const res = await fetch(url, init);
  const text = await res.text();
  return { status: res.status, text };
}

async function oauthGetJson(url, accessToken) {
  const headers = {};
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
  const res = await oauthFetch(url, { headers });
  const json = parseMaybeJson(res.text) || {};
  if (res.status >= 400) throw new Error('oauth userinfo http ' + res.status);
  return json;
}

/** Trade an authorization code for provider tokens. */
export async function oauthExchangeCode(def, code, redirectUri) {
  if (def.id === 'mock') return { mock_code: code };
  const params = def.tokenBody
    ? def.tokenBody({ code, redirectUri, clientId: def.clientId, clientSecret: def.clientSecret })
    : {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: def.clientId,
      client_secret: def.clientSecret
    };
  const headers = {};
  let body;
  if (def.tokenStyle === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(params);
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(params).toString();
  }
  const res = await oauthFetch(def.tokenUrl, { method: 'POST', headers, body });
  const json = parseMaybeJson(res.text) || {};
  if (res.status >= 400 || json.error || json.errcode) {
    throw new Error('oauth token error: ' + String(json.error || json.errmsg || res.status).slice(0, 120));
  }
  return json;
}

/** Build the provider's authorize URL for the redirect round-trip. */
export function oauthAuthorizeUrl(def, redirectUri, state) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: def.clientId || '',
    redirect_uri: redirectUri,
    state
  });
  if (def.scope) params.set('scope', def.scope);
  if (def.authorizeExtra) {
    for (const [key, value] of Object.entries(def.authorizeExtra)) {
      if (value === '' && key.startsWith('#')) continue;
      params.set(key, value);
    }
  }
  const join = def.authorizeUrl.includes('?') ? '&' : '?';
  return def.authorizeUrl + join + params.toString();
}

/**
 * Resolve a provider identity to one users row, creating or linking as needed:
 *   1. that provider+subject is already linked -> sign in to that account;
 *   2. the provider's address already belongs to a user -> link it, mark the
 *      address verified and keep a single account (email + third-party both work);
 *   3. otherwise create a new, already-verified account.
 */
export function resolveOAuthUser(def, identity) {
  const providerUserId = String(identity.id || '').trim();
  if (!providerUserId) throw new Error('oauth identity has no subject');
  const providerEmail = normalizeEmail(identity.email || '');
  const now = Date.now();
  const link = db.prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?')
    .get(def.id, providerUserId);
  if (link) {
    const row = db.prepare(
      `SELECT id, email, username, email_verified, is_admin, unverified_expires_at, is_guest, password_set
       FROM users WHERE id = ?`
    ).get(link.user_id);
    if (row) {
      applyAdminFlag(row);
      return { user: row, created: false, linked: false };
    }
    db.prepare('DELETE FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?').run(def.id, providerUserId);
  }
  let existing = providerEmail
    ? db.prepare(
      `SELECT id, email, username, email_verified, is_admin, unverified_expires_at, is_guest, password_set
       FROM users WHERE email = ?`
    ).get(providerEmail)
    : null;
  if (existing && existing.is_guest) existing = null; // .invalid guest addresses never match a real one
  if (existing) {
    db.prepare('INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(def.id, providerUserId, existing.id, providerEmail || existing.email, now);
    // Third-party proof of the address satisfies email verification, so this
    // becomes a single verified account reachable both ways.
    db.prepare(
      `UPDATE users SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?),
                        unverified_expires_at = NULL WHERE id = ?`
    ).run(now, existing.id);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(existing.id);
    existing.emailVerified = true;
    existing.unverifiedExpiresAt = null;
    applyAdminFlag(existing);
    acceptPendingInvites({ id: existing.id, email: existing.email, username: existing.username });
    claimLegacyShared(existing.id);
    if (!listDocuments(existing.id).length) createDocument(existing.id, 'My Nous');
    return { user: existing, created: false, linked: true };
  }
  const email = providerEmail && !providerEmail.endsWith('@oauth.invalid')
    ? providerEmail
    : uniqueOAuthEmail(def.id, providerUserId);
  const username = uniqueUsername(
    (identity.name || (email.includes('@') ? email.split('@')[0] : def.label)) + ' (' + def.label + ')'
  );
  const id = newId('u_');
  const pw = makePassword(crypto.randomBytes(24).toString('hex'));
  db.prepare(
    `INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                        email_verified, email_verified_at, is_guest, is_admin, unverified_expires_at, password_set)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?, NULL, 0)`
  ).run(id, email, username, pw.hash, pw.salt, now, now, adminEmails.has(email) ? 1 : 0);
  db.prepare('INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(def.id, providerUserId, id, providerEmail || '', now);
  const user = { id, email, username, emailVerified: true, isAdmin: adminEmails.has(email), isGuest: false };
  activateUser(user);
  return { user, created: true, linked: false };
}
