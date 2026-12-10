// Admin dashboard: the /admin HTML shell and its aggregate JSON.
//
// Admin is configuration (NOUSCANVAS_ADMIN_EMAILS), never a self-service role.
// The page redirects anyone else to the landing page so its existence is not
// advertised; only the JSON endpoint answers with an explicit 401/403.
import fs from 'node:fs';
import path from 'node:path';
import { webDir } from '../config.js';
import { currentUser } from '../auth/session.js';
import { requireAdmin } from '../auth/roles.js';
import { adminStats } from '../services/admin-stats.js';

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
    return adminStats({ days });
  });
}
