// Feedback routes: the editor's feedback form and the admin inbox.
import { requireAdmin } from '../auth/roles.js';
import { requireUser } from '../auth/session.js';
import { rateLimited, tooMany } from '../security/rate-limit.js';
import { createFeedback, listFeedback } from '../services/feedback.js';
import { isGuest } from '../services/guest.js';

export function registerFeedbackRoutes(app) {
  app.post('/api/feedback', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    // Sandboxes are cheap to obtain, so their feedback is rate limited per account.
    if (isGuest(user)) {
      const limit = rateLimited('feedback:guest:' + user.id, 3, 60 * 60 * 1000);
      if (limit.limited) return tooMany(reply, limit.retryAfter);
    }
    const result = createFeedback(user, req, req.body);
    if (result.error) return reply.code(result.status).send({ error: result.error });
    return { ok: true, id: result.id };
  });

  // Admin inbox: every submission, newest first. Admin-only, like /api/admin/stats.
  app.get('/api/admin/feedback', async (req, reply) => {
    const user = requireAdmin(req, reply);
    if (!user) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const before = Number(req.query.before) || 0;
    const beforeId = String(req.query.beforeId || '');
    return { feedback: listFeedback({ limit, before, beforeId }) };
  });
}
