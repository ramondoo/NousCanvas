// Lightweight in-process rate limiting.
//
// The server is a single process (one SQLite writer, one in-memory Y.Doc map),
// so a fixed-window counter in a Map is enough; it is not shared across
// instances. Buckets are swept lazily to keep the map bounded.
const rateBuckets = new Map();
let rateSweepAt = Date.now() + 60000;

/** Count one hit against `bucket`; reports whether the window is exhausted. */
export function rateLimited(bucket, max, windowMs) {
  const now = Date.now();
  if (now >= rateSweepAt) {
    for (const [key, entry] of rateBuckets) if (entry.reset <= now) rateBuckets.delete(key);
    rateSweepAt = now + 60000;
  }
  let entry = rateBuckets.get(bucket);
  if (!entry || entry.reset <= now) {
    entry = { count: 0, reset: now + windowMs };
    rateBuckets.set(bucket, entry);
  }
  entry.count++;
  if (entry.count > max) {
    return { limited: true, retryAfter: Math.max(1, Math.ceil((entry.reset - now) / 1000)) };
  }
  return { limited: false, retryAfter: 0 };
}

/** Standard 429 response with a Retry-After header. */
export function tooMany(reply, retryAfter) {
  reply.header('Retry-After', String(retryAfter || 60));
  return reply.code(429).send({ error: 'too many requests, please retry later' });
}

/**
 * Client address for rate-limit buckets. req.ip honours Fastify's trustProxy
 * option, so enable NOUSCANVAS_TRUST_PROXY=1 behind a reverse proxy.
 */
export function clientIp(req) {
  return String((req && req.ip) || 'unknown');
}

/** Applies every login guard at once: per account and per source address. */
export function loginRateLimited(req, reply, email) {
  const account = rateLimited('login:acct:' + String(email || '').slice(0, 200), 10, 5 * 60 * 1000);
  const byIp = rateLimited('login:ip:' + clientIp(req), 60, 5 * 60 * 1000);
  if (!account.limited && !byIp.limited) return false;
  tooMany(reply, Math.max(account.retryAfter, byIp.retryAfter));
  return true;
}

/** AI calls cost money: every account gets a fixed budget per window. */
export function aiRateLimited(reply, user) {
  const limit = rateLimited('ai:' + user.id, 30, 5 * 60 * 1000);
  if (!limit.limited) return false;
  tooMany(reply, limit.retryAfter);
  return true;
}
