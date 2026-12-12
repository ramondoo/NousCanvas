// Admin dashboard: the /admin HTML shell and its aggregate JSON.
//
// Admin is configuration (NOUSCANVAS_ADMIN_EMAILS), never a self-service role.
// The page redirects anyone else to the landing page so its existence is not
// advertised; only the JSON endpoint answers with an explicit 401/403.
import fs from 'node:fs';
import path from 'node:path';
import { mailConfigured, webDir } from '../config.js';
import { currentUser } from '../auth/session.js';
import { requireAdmin } from '../auth/roles.js';
import { createVerificationToken, sendVerificationEmail } from '../auth/mail.js';
import { publicBase } from '../security/host.js';
import { rateLimited, tooMany } from '../security/rate-limit.js';
import { normalizeLang, requestLang } from '../lib/lang.js';
import { db } from '../db.js';
import { adminStats } from '../services/admin-stats.js';
import { systemStats } from '../services/system-stats.js';
import { countUsers, listUsersPage } from '../services/users.js';

export function registerAdminRoutes(app) {
  app.get('/admin', async (req, reply) => {
    const user = currentUser(req);
    if (!user || !user.isAdmin) return reply.redirect('/', 302);
    // Same no-cache policy as the other HTML entries: the decision is per user.
    reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    reply.type('text/html; charset=utf-8');
    return reply.send(fs.readFileSync(path.join(webDir, 'admin.html')));
  });
  app.get('/admin/', async (req, reply) => reply.redirect('/admin', 302));

  app.get('/api/admin/stats', async (req, reply) => {
    const user = requireAdmin(req, reply);
    if (!user) return;
    const days = Number((req.query && req.query.days) || 30);
    const stats = adminStats({ days });
    // Current host readings: disk/memory are instant, CPU comes from a short
    // sampling window (os.cpus() only exposes cumulative counters).
    stats.system = await systemStats();
    return stats;
  });

  // Paginated account list for the dashboard. Guests are included and the UI
  // labels them; only their synthetic address tells them apart from real ones.
  app.get('/api/admin/users', async (req, reply) => {
    const user = requireAdmin(req, reply);
    if (!user) return;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    return { users: listUsersPage({ limit, offset }), total: countUsers(), limit, offset };
  });

  // Re-issue a verification link for an account that never clicked the first
  // one. Admin-initiated, so it is not gated by EMAIL_VERIFICATION: accounts
  // created while verification was on stay usable after the flag is turned off.
  app.post('/api/admin/users/:id/send-verification', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const row = db.prepare('SELECT id, email, username, email_verified, is_guest, lang FROM users WHERE id = ?')
      .get(String((req.params && req.params.id) || ''));
    if (!row) return reply.code(404).send({ error: 'user not found' });
    if (row.is_guest) return reply.code(409).send({ error: 'guest accounts cannot verify an email address' });
    if (row.email_verified) return reply.code(409).send({ error: 'email already verified' });
    if (!mailConfigured() && process.env.NODE_ENV === 'production') {
      return reply.code(503).send({ error: 'email service is not configured' });
    }
    // The target inbox is a third party: cap how often one admin action can
    // mail it, even though the caller is trusted.
    const limit = rateLimited('admin:verification:' + row.id, 5, 15 * 60 * 1000);
    if (limit.limited) return tooMany(reply, limit.retryAfter);
    const token = createVerificationToken(row.id);
    let link;
    try {
      link = publicBase(req) + '/api/auth/verify-email?token=' + encodeURIComponent(token);
    } catch (e) {
      if (e && e.code === 'UNTRUSTED_HOST') {
        req.log.warn('refusing to build a verification link for an untrusted host; set NOUSCANVAS_PUBLIC_URL');
        return reply.code(500).send({ error: 'server public URL is not configured' });
      }
      throw e;
    }
    try {
      // The target's own language wins; the admin's request is only a fallback
      // for accounts created before the preference was stored.
      const lang = normalizeLang(row.lang) || requestLang(req);
      const delivery = await sendVerificationEmail(row.email, row.username, link, lang);
      const out = { ok: true, email: row.email, sent: !!delivery.sent };
      // Development without SMTP: the link is in the outbox and shown inline.
      if (delivery.devUrl) out.devVerificationUrl = delivery.devUrl;
      return out;
    } catch (e) {
      req.log.error(e);
      return reply.code(500).send({ error: 'failed to send verification email' });
    }
  });
}
