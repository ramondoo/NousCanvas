// Page-view log for the admin dashboard: one row per HTML entry page opened.
// API calls and static assets are not recorded, so the numbers stay comparable
// with a traditional "page views" metric. `visitor_hash` is the SHA-256 of the
// first-party visitor cookie: enough for daily unique visitors, nothing that
// identifies a person. Rows older than the retention window are pruned lazily.
import { db } from '../db.js';
import { hashToken, newId } from '../lib/util.js';

const RETENTION_MS = 400 * 86400000;
let lastPrune = 0;

/** Record one page view. Never throws into the request path. */
export function recordVisit(path, user, visitorId) {
  try {
    const now = Date.now();
    const visitorHash = visitorId ? hashToken(visitorId) : null;
    db.prepare('INSERT INTO visits (id, path, is_guest, visitor_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(newId('v_'), String(path || '/').slice(0, 40), user && user.isGuest ? 1 : 0, visitorHash, now);
    if (now - lastPrune >= 86400000) {
      lastPrune = now;
      db.prepare('DELETE FROM visits WHERE created_at < ?').run(now - RETENTION_MS);
    }
  } catch {
    // Analytics must never break a page render.
  }
}
