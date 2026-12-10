// AI call log (write path).
//
// Every attempt against the configured provider is stored in `ai_calls` so the
// admin dashboard can report volume, token spend and latency. Accounting must
// never break a request: failures here are logged and swallowed.
import { db } from '../db.js';

const MAX_ERROR_CHARS = 300;

function intOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Record one attempt. `userId`/`kind` come from the route, the rest from askAI. */
export function recordAiCall(entry) {
  const e = entry || {};
  try {
    db.prepare(
      `INSERT INTO ai_calls (user_id, kind, style, model, ok, status,
                             prompt_tokens, completion_tokens, total_tokens,
                             duration_ms, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      e.userId == null ? null : String(e.userId),
      String(e.kind || 'unknown').slice(0, 40),
      e.style ? String(e.style).slice(0, 20) : null,
      e.model ? String(e.model).slice(0, 120) : null,
      e.ok ? 1 : 0,
      intOrNull(e.status),
      intOrNull(e.promptTokens),
      intOrNull(e.completionTokens),
      intOrNull(e.totalTokens),
      Math.max(0, Math.round(Number(e.durationMs) || 0)),
      e.error ? String(e.error).replace(/\s+/g, ' ').slice(0, MAX_ERROR_CHARS) : null,
      Number.isFinite(e.createdAt) ? e.createdAt : Date.now()
    );
    return true;
  } catch (err) {
    console.warn('[ai-usage] failed to record call: ' + (err && err.message ? err.message : err));
    return false;
  }
}

// Call history is diagnostic, not bookkeeping: keep half a year of rows so the
// table cannot grow without bound on a long-running server.
export const AI_CALL_RETENTION_DAYS = 180;

/** Drop call rows older than the retention window; returns the removed count. */
export function sweepAiCalls(now = Date.now()) {
  try {
    const cutoff = now - AI_CALL_RETENTION_DAYS * 86400000;
    const info = db.prepare('DELETE FROM ai_calls WHERE created_at < ?').run(cutoff);
    return Number(info.changes) || 0;
  } catch (e) {
    console.warn('[ai-usage] sweep failed: ' + (e && e.message ? e.message : e));
    return 0;
  }
}
