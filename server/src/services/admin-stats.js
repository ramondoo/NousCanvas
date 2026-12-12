// Aggregates for the admin dashboard (`/admin`, `GET /api/admin/stats`).
//
// Read-only SQL over the existing tables. Two caveats are reported to the UI
// instead of being hidden: AI history only exists from the release that
// introduced `ai_calls`, and `documents` has no `created_at`, so document growth
// is measured by `updated_at` (last write) rather than by creation.
import { db } from '../db.js';

const DAY_MS = 86400000;

function pad(n) { return n < 10 ? '0' + n : String(n); }

/** Local calendar day key; matches SQLite's `localtime` modifier. */
function dayKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/** Local midnight of each of the last `count` days, oldest first. */
function windowStarts(nowMs, count) {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const starts = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(today.getTime());
    d.setDate(d.getDate() - i);
    starts.push(d);
  }
  return starts;
}

/**
 * Per-day new rows plus the running total, seeded with the rows that already
 * existed before the window so the cumulative series starts at the real count.
 */
function growthSeries(table, column, starts) {
  const startMs = starts[0].getTime();
  const rows = db.prepare(
    `SELECT date(${column} / 1000, 'unixepoch', 'localtime') AS d, count(*) AS n
     FROM ${table} WHERE ${column} >= ? GROUP BY d`
  ).all(startMs);
  const byDay = new Map(rows.map((row) => [row.d, row.n]));
  let total = db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} < ?`).get(startMs).n;
  return starts.map((d) => {
    const date = dayKey(d.getTime());
    const count = byDay.get(date) || 0;
    total += count;
    return { date, count, total };
  });
}

/** AI calls and tokens per day (ai_calls has no rows before this feature). */
function aiSeries(starts) {
  const startMs = starts[0].getTime();
  const rows = db.prepare(
    `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS d,
            count(*) AS calls, coalesce(sum(total_tokens), 0) AS tokens
     FROM ai_calls WHERE created_at >= ? GROUP BY d`
  ).all(startMs);
  const byDay = new Map(rows.map((row) => [row.d, row]));
  return starts.map((d) => {
    const date = dayKey(d.getTime());
    const row = byDay.get(date) || { calls: 0, tokens: 0 };
    return { date, count: row.calls, tokens: row.tokens };
  });
}

/** PV and UV per local day; UV is the distinct visitor-hash count. */
function visitSeries(starts) {
  const startMs = starts[0].getTime();
  const rows = db.prepare(
    `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS d,
            count(*) AS pv,
            count(DISTINCT visitor_hash) AS uv
     FROM visits WHERE created_at >= ? GROUP BY d`
  ).all(startMs);
  const byDay = new Map(rows.map((row) => [row.d, row]));
  return starts.map((d) => {
    const date = dayKey(d.getTime());
    const row = byDay.get(date) || { pv: 0, uv: 0 };
    return { date, count: row.pv, visitors: row.uv };
  });
}

/** Everything the dashboard renders. `days` is clamped to 1..365. */
export function adminStats({ days = 30, now = Date.now() } = {}) {
  const windowDays = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
  const starts = windowStarts(now, windowDays);
  const todayMs = starts[starts.length - 1].getTime();
  const weekAgo = now - 7 * DAY_MS;
  const countRows = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

  const users = db.prepare(
    `SELECT count(*) AS total,
            sum(CASE WHEN is_guest = 1 THEN 1 ELSE 0 END) AS guests,
            sum(CASE WHEN is_guest = 0 AND email_verified = 1 THEN 1 ELSE 0 END) AS verified,
            sum(CASE WHEN is_guest = 0 AND email_verified = 0 THEN 1 ELSE 0 END) AS unverified
     FROM users`
  ).get();

  const startMs = starts[0].getTime();
  const visits = db.prepare(
    `SELECT count(*) AS total,
            sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today,
            sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS last7d,
            count(DISTINCT visitor_hash) AS uniqueTotal,
            count(DISTINCT CASE WHEN created_at >= ? THEN visitor_hash END) AS uniqueToday,
            count(DISTINCT CASE WHEN created_at >= ? THEN visitor_hash END) AS unique7d
     FROM visits`
  ).get(todayMs, weekAgo, todayMs, weekAgo);

  const ai = db.prepare(
    `SELECT count(*) AS calls,
            sum(CASE WHEN ok = 1 THEN 0 ELSE 1 END) AS failed,
            coalesce(sum(prompt_tokens), 0) AS promptTokens,
            coalesce(sum(completion_tokens), 0) AS completionTokens,
            coalesce(sum(total_tokens), 0) AS totalTokens,
            coalesce(round(avg(duration_ms)), 0) AS avgDurationMs,
            min(created_at) AS since
     FROM ai_calls`
  ).get();

  return {
    generatedAt: new Date(now).toISOString(),
    days: windowDays,
    users: {
      total: users.total || 0,
      verified: users.verified || 0,
      unverified: users.unverified || 0,
      guests: users.guests || 0,
      // Distinct accounts with a session created in the last 7 days (= signed in).
      active7d: db.prepare('SELECT count(DISTINCT user_id) AS n FROM sessions WHERE created_at >= ?')
        .get(weekAgo).n
    },
    visits: {
      total: visits.total || 0,
      today: visits.today || 0,
      last7d: visits.last7d || 0,
      uniqueTotal: visits.uniqueTotal || 0,
      uniqueToday: visits.uniqueToday || 0,
      unique7d: visits.unique7d || 0,
      byDay: visitSeries(starts),
      byPath: db.prepare(
        `SELECT path, count(*) AS count, count(DISTINCT visitor_hash) AS visitors
         FROM visits WHERE created_at >= ? GROUP BY path ORDER BY count DESC`
      ).all(startMs)
    },
    documents: { total: countRows('documents') },
    snapshots: { total: countRows('snapshots') },
    uploads: { total: countRows('uploads') },
    feedback: { total: countRows('feedback') },
    ai: {
      total: ai.calls || 0,
      failed: ai.failed || 0,
      today: db.prepare('SELECT count(*) AS n FROM ai_calls WHERE created_at >= ?').get(todayMs).n,
      last7d: db.prepare('SELECT count(*) AS n FROM ai_calls WHERE created_at >= ?').get(weekAgo).n,
      promptTokens: ai.promptTokens || 0,
      completionTokens: ai.completionTokens || 0,
      totalTokens: ai.totalTokens || 0,
      avgDurationMs: ai.avgDurationMs || 0,
      since: ai.since || null,
      byKind: db.prepare(
        `SELECT kind, count(*) AS calls,
                sum(CASE WHEN ok = 1 THEN 0 ELSE 1 END) AS failed,
                coalesce(sum(total_tokens), 0) AS tokens,
                coalesce(round(avg(duration_ms)), 0) AS avgDurationMs
         FROM ai_calls GROUP BY kind ORDER BY calls DESC`
      ).all()
    },
    growth: {
      users: growthSeries('users', 'created_at', starts),
      // No documents.created_at exists; updated_at is the closest honest signal.
      documents: growthSeries('documents', 'updated_at', starts),
      ai: aiSeries(starts)
    }
  };
}
