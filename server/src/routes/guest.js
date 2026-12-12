// Guest sandbox routes: start a /try session or upgrade it to a real account.
import {
  GUEST_ENABLED,
  GUEST_SESSIONS_PER_DAY,
  GUEST_SESSIONS_PER_IP,
  emailVerificationEnabled,
  guestTtlMs,
  mailConfigured
} from '../config.js';
import { db } from '../db.js';
import { makePassword } from '../auth/passwords.js';
import { currentUser, requireUser, startSession } from '../auth/session.js';
import { applyAdminFlag, publicUser } from '../auth/roles.js';
import { createVerificationToken, sendVerificationEmail } from '../auth/mail.js';
import { clientIp, rateLimited, tooMany } from '../security/rate-limit.js';
import { publicBase } from '../security/host.js';
import { normalizeEmail, normalizeUsername } from '../lib/util.js';
import { normalizeLang, requestLang } from '../lib/lang.js';
import { insertDocument, listDocuments } from '../services/documents.js';
import {
  applyGuestUpgrade,
  createGuestUser,
  guestLang,
  guestMeta,
  guestStarterContent,
  isGuest
} from '../services/guest.js';
import { acceptPendingInvites, setUserLang } from '../services/users.js';

export function registerGuestRoutes(app) {
  app.post('/api/guest/session', async (req, reply) => {
    if (!GUEST_ENABLED) {
      return reply.code(403).send({ error: 'guest sandbox is disabled', code: 'guest_disabled' });
    }
    const existing = currentUser(req);
    // Idempotent: a browser that already has a live session (guest or real) reuses
    // it, so reloading /try never piles up empty sandboxes.
    if (existing) {
      return {
        user: publicUser(existing),
        documents: listDocuments(existing.id),
        guest: guestMeta(existing),
        reused: true
      };
    }
    const byIp = rateLimited('guest:ip:' + clientIp(req), GUEST_SESSIONS_PER_IP, 60 * 60 * 1000);
    const daily = rateLimited('guest:day', GUEST_SESSIONS_PER_DAY, 24 * 60 * 60 * 1000);
    if (byIp.limited || daily.limited) return tooMany(reply, Math.max(byIp.retryAfter, daily.retryAfter));
    const lang = guestLang(req, req.body && req.body.lang);
    const user = createGuestUser(lang);
    const title = lang === 'zh' ? '试用 Nous Canvas' : 'Try Nous Canvas';
    const doc = insertDocument(user.id, title, guestStarterContent(lang));
    startSession(reply, user.id, guestTtlMs());
    return {
      user: publicUser(user),
      documents: listDocuments(user.id),
      guest: guestMeta(user),
      reused: false,
      docId: doc.id
    };
  });

  // Converts the current sandbox into a real account in place: same user id, so
  // every document/snapshot/membership already created in /try is kept.
  app.post('/api/guest/upgrade', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    if (!isGuest(user)) {
      return reply.code(400).send({ error: 'this session is already a real account', code: 'not_guest' });
    }
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const username = normalizeUsername(body.username);
    const password = String(body.password || '');
    const passwordConfirm = String(body.passwordConfirm || '');
    const limit = rateLimited('guest:upgrade:' + clientIp(req), 10, 60 * 60 * 1000);
    if (limit.limited) return tooMany(reply, limit.retryAfter);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
    if (username.length < 2 || username.length > 32) return reply.code(400).send({ error: 'username must be 2-32 chars' });
    if (password.length < 8 || password.length > 200) return reply.code(400).send({ error: 'password must be 8-200 chars' });
    if (password !== passwordConfirm) return reply.code(400).send({ error: 'passwords do not match' });
    // Upgrading keeps the language chosen in the sandbox unless the form sends a
    // newer one; the confirmation mail must match it.
    const lang = normalizeLang(body.lang) || normalizeLang(user.lang) || requestLang(req);
    setUserLang(user.id, lang);
    const taken = db.prepare('SELECT id FROM users WHERE (email = ? OR username = ?) AND id <> ?').get(email, username, user.id);
    if (taken) {
      // The address/name already belongs to an account: the visitor should sign
      // in instead, and email login will move this sandbox's documents over.
      return reply.code(409).send({ error: 'email or username already registered', code: 'account_exists' });
    }
    if (emailVerificationEnabled()) {
      if (!mailConfigured() && process.env.NODE_ENV === 'production') {
        return reply.code(503).send({ error: 'email service is not configured' });
      }
      // The address is not proven yet, so the sandbox keeps its is_guest flag (and
      // its expiry) until the confirmation link is clicked. Otherwise an unverified
      // row could squat an address that its real owner still wants to register.
      const pw = makePassword(password);
      db.prepare(
        `INSERT INTO guest_upgrades (user_id, email, username, password_hash, password_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, username = excluded.username,
           password_hash = excluded.password_hash, password_salt = excluded.password_salt,
           created_at = excluded.created_at`
      ).run(user.id, email, username, pw.hash, pw.salt, Date.now());
      const token = createVerificationToken(user.id);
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
      const out = { ok: true, verification_required: true, email, message: 'verification email sent' };
      if (delivery.devUrl) out.devVerificationUrl = delivery.devUrl;
      return out;
    }
    const upgraded = applyGuestUpgrade(user.id, email, username, password, true, lang);
    applyAdminFlag(upgraded);
    acceptPendingInvites(upgraded);
    // The sandbox session was created with the short guest TTL; replace it with
    // a normal account session so the visitor stays signed in after upgrading.
    startSession(reply, upgraded.id);
    return {
      ok: true,
      verification_required: false,
      user: publicUser(upgraded),
      documents: listDocuments(upgraded.id)
    };
  });
}
