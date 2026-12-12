// Email authentication routes.
import {
  adminEmails,
  emailVerificationEnabled,
  mailConfigured,
  unverifiedTtlMs
} from '../config.js';
import { db } from '../db.js';
import { makePassword, checkPassword } from '../auth/passwords.js';
import {
  clearSessionCookie,
  currentUser,
  requireUser,
  sessionToken,
  startSession
} from '../auth/session.js';
import { applyAdminFlag, publicUser } from '../auth/roles.js';
import { createVerificationToken, sendVerificationEmail } from '../auth/mail.js';
import { clientIp, loginRateLimited, rateLimited, tooMany } from '../security/rate-limit.js';
import { publicBase } from '../security/host.js';
import { hashToken, newId, normalizeEmail, normalizeUsername } from '../lib/util.js';
import { normalizeLang, requestLang } from '../lib/lang.js';
import { createDocument, listDocuments } from '../services/documents.js';
import { claimGuestDocuments, guestMeta } from '../services/guest.js';
import { oauthProvidersForUser } from '../services/oauth.js';
import { acceptPendingInvites, activateUser, setUserLang, sweepUnverifiedAccounts } from '../services/users.js';

export function registerAuthRoutes(app) {
  app.post('/api/auth/register', async (req, reply) => {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const username = normalizeUsername(body.username);
    const password = String(body.password || '');
    const passwordConfirm = String(body.passwordConfirm || '');
    const verify = emailVerificationEnabled();
    // The web client sends its chosen UI language; it decides the verification
    // mail language and is remembered for later resends.
    const lang = requestLang(req, body.lang);
    const registerLimit = rateLimited('register:ip:' + clientIp(req), 20, 60 * 60 * 1000);
    if (registerLimit.limited) return tooMany(reply, registerLimit.retryAfter);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
    if (username.length < 2 || username.length > 32) return reply.code(400).send({ error: 'username must be 2-32 chars' });
    if (password.length < 8 || password.length > 200) return reply.code(400).send({ error: 'password must be 8-200 chars' });
    if (password !== passwordConfirm) return reply.code(400).send({ error: 'passwords do not match' });
    if (verify && !mailConfigured() && process.env.NODE_ENV === 'production') {
      return reply.code(503).send({ error: 'email service is not configured' });
    }
    // An expired unverified registration must not block a fresh attempt for the
    // same address: clear it first so the flow below starts cleanly.
    try { sweepUnverifiedAccounts(Date.now()); } catch {}
    const existing = db.prepare('SELECT id FROM users WHERE email = ? OR username = ?').get(email, username);
    if (existing) {
      // With verification on, answer exactly like a fresh registration so the
      // endpoint cannot probe which addresses are already registered. An
      // existing *unverified* email registration still gets a fresh link
      // (rate limited): retrying the form is the natural reaction to a lost or
      // rejected first mail, and silently doing nothing would leave the account
      // stuck until the user finds the resend button.
      if (verify) {
        const row = db.prepare('SELECT id, email, username, email_verified, is_guest FROM users WHERE email = ?').get(email);
        if (row && !row.email_verified && !row.is_guest) {
          setUserLang(row.id, lang);
          const limit = rateLimited('resend:acct:' + email.slice(0, 200), 3, 15 * 60 * 1000);
          if (!limit.limited) {
            try {
              const token = createVerificationToken(row.id);
              const link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
              const delivery = await sendVerificationEmail(row.email, row.username, link, lang);
              if (delivery.devUrl) {
                return { ok: true, verification_required: true, email, message: 'verification email sent', devVerificationUrl: delivery.devUrl };
              }
            } catch (e) {
              req.log.error(e);
            }
          }
        }
        return { ok: true, verification_required: true, email, message: 'verification email sent' };
      }
      return reply.code(409).send({ error: 'email or username already registered' });
    }
    const id = newId('u_');
    const pw = makePassword(password);
    const now = Date.now();
    try {
      db.prepare(`INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                                     email_verified, email_verified_at, unverified_expires_at, password_set, lang)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
        .run(id, email, username, pw.hash, pw.salt, now, verify ? 0 : 1, verify ? null : now,
          verify ? now + unverifiedTtlMs() : null, lang);
    } catch (e) {
      if (verify) return { ok: true, verification_required: true, email, message: 'verification email sent' };
      return reply.code(409).send({ error: 'email or username already registered' });
    }
    if (!verify) {
      // Verification is disabled: activate immediately (pending invites and a
      // starter document) and start the session right away.
      activateUser({ id, email, username });
      const user = { id, email, username, emailVerified: true, isAdmin: adminEmails.has(email) };
      startSession(reply, id);
      return { ok: true, verification_required: false, email, user: publicUser(user), documents: listDocuments(id), guest: null };
    }
    const token = createVerificationToken(id);
    let link;
    try {
      link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
    } catch (e) {
      if (e && e.code === 'UNTRUSTED_HOST') {
        req.log.warn('refusing to build a verification link for an untrusted host; set NOUSCANVAS_PUBLIC_URL (required in production)');
        return reply.code(500).send({ error: 'server public URL is not configured' });
      }
      throw e;
    }
    let delivery;
    try {
      delivery = await sendVerificationEmail(email, username, link, lang);
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'failed to send verification email' });
    }
    // The account is usable right away in "unverified" mode: the top-right
    // countdown reminds the visitor to click the link, and the sweep deletes the
    // account with its documents when the grace period runs out.
    const unverifiedUser = {
      id, email, username, emailVerified: false,
      unverifiedExpiresAt: now + unverifiedTtlMs()
    };
    if (!listDocuments(id).length) createDocument(id, 'My Nous');
    startSession(reply, id);
    const out = {
      ok: true, verification_required: true, email, message: 'verification email sent',
      user: publicUser(unverifiedUser), documents: listDocuments(id), guest: null
    };
    if (delivery.devUrl) out.devVerificationUrl = delivery.devUrl;
    return out;
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    // Refresh the stored language on every sign-in: the resend button and future
    // invitations follow the account's most recent choice.
    const lang = requestLang(req, body.lang);
    if (loginRateLimited(req, reply, email)) return;
    const row = db.prepare(
      `SELECT id, email, username, password_hash, password_salt, email_verified, is_admin,
              unverified_expires_at, password_set, is_guest
       FROM users WHERE email = ?`
    ).get(email);
    if (!row) return reply.code(401).send({ error: 'invalid email or password' });
    // A third-party-only account has no password. Sending the visitor to the
    // provider instead of a generic "wrong password" is more useful.
    if (!row.password_set) {
      return reply.code(409).send({
        error: 'this account signs in with a third-party provider',
        code: 'use_third_party',
        email: row.email,
        providers: oauthProvidersForUser(row.id)
      });
    }
    if (!checkPassword(password, row.password_salt, row.password_hash)) {
      return reply.code(401).send({ error: 'invalid email or password' });
    }
    setUserLang(row.id, lang);
    if (!row.email_verified) {
      if (row.unverified_expires_at && row.unverified_expires_at <= Date.now()) {
        sweepUnverifiedAccounts(Date.now());
        return reply.code(401).send({ error: 'invalid email or password' });
      }
      if (!emailVerificationEnabled()) {
        // Verification is off: activate unverified accounts on first login.
        activateUser({ id: row.id, email: row.email, username: row.username });
        row.email_verified = 1;
      }
      // With verification on the account signs in as "unverified": the app shows a
      // countdown and the account is deleted if the link is never clicked.
    }
    const user = {
      id: row.id, email: row.email, username: row.username,
      emailVerified: !!row.email_verified, isAdmin: !!row.is_admin,
      unverifiedExpiresAt: row.unverified_expires_at || null
    };
    applyAdminFlag(user);
    acceptPendingInvites(user);
    // A sandbox opened in this browser belongs to whoever just signed in: move
    // its documents onto the account before the response lists them, so a guest
    // who edited in /try and then logged in keeps every draft.
    const sandbox = currentUser(req);
    if (sandbox && sandbox.isGuest && sandbox.id !== user.id) {
      claimGuestDocuments(sandbox.id, user.id);
    }
    startSession(reply, user.id);
    return { user: publicUser(user), documents: listDocuments(user.id), guest: null };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    return { user: publicUser(user), documents: listDocuments(user.id), guest: guestMeta(user) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req.headers && req.headers.cookie);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get('/api/auth/verify-email', async (req, reply) => {
    const token = String(req.query.token || '');
    let base = '';
    try {
      base = publicBase(req);
    } catch (e) {
      // Fall back to a relative redirect instead of trusting the request host.
      if (!e || e.code !== 'UNTRUSTED_HOST') throw e;
    }
    if (!token) return reply.redirect(base + '/?verify=invalid');
    const row = db.prepare(
      `SELECT u.id, u.email, u.username, u.email_verified, t.expires_at
       FROM email_verification_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`
    ).get(hashToken(token));
    if (!row || row.expires_at <= Date.now()) {
      if (row) db.prepare('DELETE FROM email_verification_tokens WHERE token_hash = ?').run(hashToken(token));
      return reply.redirect(base + '/?verify=invalid');
    }
    // The token is single use even when the account is already verified.
    db.prepare('DELETE FROM email_verification_tokens WHERE token_hash = ?').run(hashToken(token));
    // A sandbox that was upgraded while verification was on becomes a real account
    // only now, i.e. once the address is actually proven.
    const pending = db.prepare('SELECT * FROM guest_upgrades WHERE user_id = ?').get(row.id);
    if (pending) {
      const taken = db.prepare('SELECT id FROM users WHERE (email = ? OR username = ?) AND id <> ?')
        .get(pending.email, pending.username, row.id);
      if (taken) {
        db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
        return reply.redirect(base + '/?verify=conflict');
      }
      db.prepare(
        `UPDATE users SET email = ?, username = ?, password_hash = ?, password_salt = ?,
                          password_set = 1, is_guest = 0, guest_expires_at = NULL,
                          email_verified = 1, email_verified_at = ?, unverified_expires_at = NULL
         WHERE id = ?`
      ).run(pending.email, pending.username, pending.password_hash, pending.password_salt, Date.now(), row.id);
      db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
      const upgraded = { id: row.id, email: pending.email, username: pending.username };
      applyAdminFlag(upgraded);
      acceptPendingInvites(upgraded);
      if (!listDocuments(upgraded.id).length) createDocument(upgraded.id, 'My Nous');
      // The browser may still hold the short-lived sandbox session; give it a
      // normal account session now that the upgrade has been applied.
      startSession(reply, upgraded.id);
      return reply.redirect(base + '/?verified=1&email=' + encodeURIComponent(pending.email) + '&upgraded=1');
    }
    if (!row.email_verified) activateUser({ id: row.id, email: row.email, username: row.username });
    return reply.redirect(base + '/?verified=1&email=' + encodeURIComponent(row.email));
  });

  app.post('/api/auth/resend-verification', async (req, reply) => {
    const email = normalizeEmail(req.body && req.body.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
    if (!emailVerificationEnabled()) {
      return { ok: true, message: 'email verification is disabled' };
    }
    const byEmail = rateLimited('resend:acct:' + email.slice(0, 200), 3, 15 * 60 * 1000);
    const byIp = rateLimited('resend:ip:' + clientIp(req), 10, 60 * 60 * 1000);
    if (byEmail.limited || byIp.limited) return tooMany(reply, Math.max(byEmail.retryAfter, byIp.retryAfter));
    if (!mailConfigured() && process.env.NODE_ENV === 'production') {
      return reply.code(503).send({ error: 'email service is not configured' });
    }
    const row = db.prepare('SELECT id, email, username, email_verified, lang FROM users WHERE email = ?').get(email);
    // An explicit request language wins and is remembered; otherwise use the
    // language stored at registration/sign-in, then the request headers.
    const asked = normalizeLang(req.body && req.body.lang);
    const lang = asked || normalizeLang(row && row.lang) || requestLang(req);
    let devUrl;
    if (row && !row.email_verified) {
      if (asked) setUserLang(row.id, asked);
      const token = createVerificationToken(row.id);
      let link;
      try {
        link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
      } catch (e) {
        if (e && e.code === 'UNTRUSTED_HOST') {
          req.log.warn('refusing to build a verification link for an untrusted host; set NOUSCANVAS_PUBLIC_URL (required in production)');
          return reply.code(500).send({ error: 'server public URL is not configured' });
        }
        throw e;
      }
      try {
        const delivery = await sendVerificationEmail(row.email, row.username, link, lang);
        if (delivery.devUrl) devUrl = delivery.devUrl;
      } catch (e) {
        req.log.error(e);
        return reply.code(500).send({ error: 'failed to send verification email' });
      }
    }
    const out = { ok: true, message: 'if the account exists and is unverified, a new email has been sent' };
    if (devUrl) out.devVerificationUrl = devUrl;
    return out;
  });
}
