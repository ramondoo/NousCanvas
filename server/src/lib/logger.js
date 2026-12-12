// Minimal logging seam.
//
// Long-lived services (CRDT persistence, WebSocket handlers) need to report
// background errors but are created before Fastify's request logger is wired
// into them. createApp() installs that logger once at boot; every other module
// logs through here so nothing needs the Fastify instance itself.
let sink = console;

/** Install the application logger (a Fastify logger in production). */
export function useLogger(logger) {
  if (logger) sink = logger;
}

/** Report an unexpected background error without ever throwing. */
export function logError(error) {
  try { if (sink && sink.error) sink.error(error); } catch {}
}

/** Report a routine background event (mail attempts, sweeps). */
export function logInfo(message) {
  try { if (sink && sink.info) sink.info(message); } catch {}
}

/** Report a recoverable background warning without ever throwing. */
export function logWarn(message) {
  try { if (sink && sink.warn) sink.warn(message); } catch {}
}
