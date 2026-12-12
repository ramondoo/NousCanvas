// Third-party sign-in routes (authorization-code flow).
import crypto from 'node:crypto';
import { db } from '../db.js';
import { cookieSecureSuffix, currentUser, startSession } from '../auth/session.js';
import { hashToken, normalizeEmail, parseCookies, safeRedirectPath } from '../lib/util.js';
import { clientIp, rateLimited, tooMany } from '../security/rate-limit.js';
import { publicBase } from '../security/host.js';
import {
  oauthAuthorizeUrl,
  oauthExchangeCode,
  oauthProvider,
  resolveOAuthUser
} from '../services/oauth.js';

const OAUTH_STATE_COOKIE = 'nouscanvas_oauth_state';

function setOAuthStateCookie(reply, state) {
  reply.header('Set-Cookie', OAUTH_STATE_COOKIE + '=' + encodeURIComponent(state) +
    '; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=600' +
    cookieSecureSuffix(reply && reply.request));
}

function clearOAuthStateCookie(reply) {
  reply.header('Set-Cookie', OAUTH_STATE_COOKIE + '=; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=0' +
    cookieSecureSuffix(reply && reply.request));
}

/**
 * The state cookie binds the callback to the browser that started the flow;
 * the database row makes it one-shot and adds the expiry that a cookie alone
 * cannot guarantee.
 */
function consumeOAuthState(provider, state, cookieState) {
  if (!state || !cookieState || state !== cookieState) return null;
  const stateHash = hashToken(state);
  const row = db.prepare('SELECT provider, redirect_to, expires_at FROM oauth_states WHERE state_hash = ?').get(stateHash);
  db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);
  if (!row || row.provider !== provider || row.expires_at <= Date.now()) return null;
  return { next: safeRedirectPath(row.redirect_to) };
}

export function registerOAuthRoutes(app) {
  // Apple posts its callback as form data; parse it without another dependency.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    try { done(null, Object.fromEntries(new URLSearchParams(String(body || '')))); }
    catch (e) { done(e); }
  });

  app.get('/api/auth/oauth/:provider/start', async (req, reply) => {
    const id = String(req.params.provider || '');
    const def = oauthProvider(id);
    if (!def || !def.enabled) return reply.code(404).send({ error: 'provider not available' });
    const limit = rateLimited('oauth:start:' + clientIp(req), 30, 5 * 60 * 1000);
    if (limit.limited) return tooMany(reply, limit.retryAfter);
    const query = req.query || {};
    const state = crypto.randomBytes(24).toString('hex');
    const next = safeRedirectPath(query.next);
    const now = Date.now();
    db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO oauth_states (state_hash, provider, redirect_to, expires_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(state), id, next, now + 10 * 60 * 1000);
    setOAuthStateCookie(reply, state);
    // The mock provider short-circuits to its own callback (dev / smoke tests).
    if (def.id === 'mock') {
      const email = normalizeEmail(query.email || 'mock@example.com');
      const subject = String(query.sub || 'mock-1');
      const code = 'mock:' + email + ':' + subject;
      return reply.redirect(def.redirectPath + '?code=' + encodeURIComponent(code)
        + '&state=' + encodeURIComponent(state), 302);
    }
    let redirectUri;
    try { redirectUri = publicBase(req) + def.redirectPath; }
    catch (e) {
      if (e && e.code === 'UNTRUSTED_HOST') return reply.code(500).send({ error: 'server public URL is not configured' });
      throw e;
    }
    return reply.redirect(oauthAuthorizeUrl(def, redirectUri, state), 302);
  });

  app.all('/api/auth/oauth/:provider/callback', async (req, reply) => {
    const id = String(req.params.provider || '');
    const def = oauthProvider(id);
    if (!def || !def.enabled) return reply.code(404).send({ error: 'provider not available' });
    const query = Object.assign({}, req.query || {}, req.body || {});
    const cookieState = parseCookies(req.headers && req.headers.cookie)[OAUTH_STATE_COOKIE] || '';
    const consumed = consumeOAuthState(id, String(query.state || ''), cookieState);
    const failed = (code) => {
      clearOAuthStateCookie(reply);
      return reply.redirect('/?oauth=' + encodeURIComponent(code) + '&provider=' + encodeURIComponent(id), 302);
    };
    if (!consumed) return failed('invalid_state');
    if (query.error) return failed('denied');
    const code = String(query.code || '');
    if (!code) return failed('missing_code');
    let redirectUri;
    try { redirectUri = publicBase(req) + def.redirectPath; }
    catch (e) { return failed('config'); }
    let identity;
    try {
      const tokenJson = await oauthExchangeCode(def, code, redirectUri);
      identity = await def.fetchIdentity(tokenJson);
    } catch (e) {
      req.log.warn('[oauth] ' + id + ' failed: ' + (e && e.message ? e.message : e));
      return failed('error');
    }
    let resolved;
    try {
      resolved = resolveOAuthUser(def, identity || {});
    } catch (e) {
      req.log.warn('[oauth] ' + id + ' account resolution failed: ' + (e && e.message ? e.message : e));
      return failed('account');
    }
    const user = resolved.user;
    // If the browser was a guest sandbox, move its documents onto the new account
    // instead of orphaning them when the sandbox is cleaned up.
    const prior = currentUser(req);
    if (prior && prior.isGuest && prior.id !== user.id) {
      const owned = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(prior.id);
      for (const doc of owned) {
        db.prepare('UPDATE documents SET owner_id = ? WHERE id = ?').run(user.id, doc.id);
        db.prepare('INSERT OR IGNORE INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
          .run(doc.id, user.id, 'owner', Date.now());
        db.prepare('DELETE FROM document_members WHERE document_id = ? AND user_id = ?').run(doc.id, prior.id);
      }
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(prior.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(prior.id);
    }
    startSession(reply, user.id);
    return reply.redirect(consumed.next || '/', 302);
  });
}
