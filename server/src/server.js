// Process entry point: start the HTTP/WebSocket server and schedule the
// background cleanup of expired sandboxes and unverified accounts.
import { createApp } from './app.js';
import {
  GUEST_AI_ENABLED,
  GUEST_ENABLED,
  GUEST_MAX_DOCS,
  GUEST_SWEEP_MS,
  GUEST_TTL_HOURS,
  UNVERIFIED_TTL_HOURS,
  port
} from './config.js';
import { oauthProviderList } from './services/oauth.js';
import { sweepSessions } from './auth/session.js';
import { sweepGuests } from './services/guest.js';
import { sweepUnverifiedAccounts } from './services/users.js';
import { sweepAiCalls } from './services/ai-usage.js';

const app = await createApp();
await app.listen({ port, host: '0.0.0.0' });
console.log('Nous Canvas server on http://localhost:' + port);

if (GUEST_ENABLED) {
  // Expired sandboxes are removed shortly after they expire; the boot-time sweep
  // covers a server that was down while they aged out.
  try {
    const removed = sweepGuests();
    if (removed) console.log('[guest] removed ' + removed + ' expired sandbox(es) at startup');
  } catch (e) {
    console.error('[guest] startup sweep failed: ' + (e && e.message ? e.message : e));
  }
  const sweepTimer = setInterval(() => {
    try {
      const removed = sweepGuests();
      if (removed) console.log('[guest] removed ' + removed + ' expired sandbox(es)');
    } catch (e) {
      console.error('[guest] sweep failed: ' + (e && e.message ? e.message : e));
    }
  }, GUEST_SWEEP_MS);
  sweepTimer.unref();
  console.log('[guest] sandbox enabled: ttl=' + GUEST_TTL_HOURS + 'h, maxDocs=' + GUEST_MAX_DOCS
    + ', ai=' + (GUEST_AI_ENABLED ? 'on' : 'off') + ', sweep=' + GUEST_SWEEP_MS + 'ms');
} else {
  console.log('[guest] sandbox disabled (NOUSCANVAS_GUEST=0): /try redirects to /');
}

// Unverified email registrations are swept on the same cadence: the boot-time
// pass covers accounts that expired while the server was down.
try {
  const removed = sweepUnverifiedAccounts();
  if (removed) console.log('[auth] removed ' + removed + ' expired unverified account(s) at startup');
} catch (e) {
  console.error('[auth] startup unverified sweep failed: ' + (e && e.message ? e.message : e));
}
// Expired sessions are dropped at boot too: a restart is the one moment where the
// table is guaranteed to be cleaned even if the process never stayed up long
// enough for the interval below.
try {
  const removed = sweepSessions();
  if (removed) console.log('[auth] removed ' + removed + ' expired session(s) at startup');
} catch (e) {
  console.error('[auth] startup session sweep failed: ' + (e && e.message ? e.message : e));
}
const unverifiedSweepTimer = setInterval(() => {
  try {
    const removed = sweepUnverifiedAccounts();
    if (removed) console.log('[auth] removed ' + removed + ' expired unverified account(s)');
  } catch (e) {
    console.error('[auth] unverified sweep failed: ' + (e && e.message ? e.message : e));
  }
  // Sessions expire on their own schedule (30 days for accounts, the sandbox TTL
  // for guests), so they need their own pass: a verified account that never comes
  // back would otherwise leave rows behind forever.
  try {
    const removed = sweepSessions();
    if (removed) console.log('[auth] removed ' + removed + ' expired session(s)');
  } catch (e) {
    console.error('[auth] session sweep failed: ' + (e && e.message ? e.message : e));
  }
}, GUEST_SWEEP_MS);
unverifiedSweepTimer.unref();
console.log('[auth] unverified accounts expire after ' + UNVERIFIED_TTL_HOURS + 'h'
  + '; third-party providers: ' + (oauthProviderList().map((p) => p.id).join(', ') || 'none'));

// AI call history is only used for the admin dashboard; prune it at startup so a
// long-running server does not accumulate rows forever.
try {
  const removed = sweepAiCalls();
  if (removed) console.log('[ai-usage] pruned ' + removed + ' AI call row(s) older than the retention window');
} catch (e) {
  console.error('[ai-usage] startup sweep failed: ' + (e && e.message ? e.message : e));
}

