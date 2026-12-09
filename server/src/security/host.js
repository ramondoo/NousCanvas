// Host trust.
//
// Verification emails and redirects must never embed a host that the caller
// controls: with an unset NOUSCANVAS_PUBLIC_URL, `Host` / `X-Forwarded-Host`
// would otherwise let anyone point the link at their own server and steal the
// token. These helpers decide which host names are trusted and build absolute
// URLs from them.
import { HOST_PATTERN, allowedHosts, publicUrl } from '../config.js';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Host part of a `host[:port]` value, keeping bracketed IPv6 intact. */
export function hostNameOf(host) {
  const value = String(host || '');
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0];
}

/** True for localhost / 127.0.0.0-8 / ::1. */
export function hostIsLocal(host) {
  const name = hostNameOf(host).toLowerCase();
  if (LOOPBACK_HOSTS.has(name)) return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
}

/** The effective request host, normalised, or '' when it is not a valid host. */
export function requestHost(req) {
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  return HOST_PATTERN.test(raw) ? raw : '';
}

/**
 * An explicit allowlist always wins; without one only loopback is trusted, so
 * a source checkout keeps working while any other host must be opted in via
 * NOUSCANVAS_ALLOWED_HOSTS (or NOUSCANVAS_PUBLIC_URL).
 */
export function hostIsTrusted(host) {
  if (!host) return false;
  if (allowedHosts.size) return allowedHosts.has(host);
  return hostIsLocal(host);
}

/** Error thrown when a link cannot be built for an untrusted host. */
export function untrustedHostError() {
  const err = new Error('public URL is not configured for this host');
  err.code = 'UNTRUSTED_HOST';
  return err;
}

/** Absolute origin for generated links: configured URL, else the request host. */
export function publicBase(req) {
  if (publicUrl) return publicUrl;
  const host = requestHost(req);
  if (!hostIsTrusted(host)) throw untrustedHostError();
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0].trim().toLowerCase();
  return (protoHeader === 'https' ? 'https' : 'http') + '://' + host;
}

/**
 * Browsers always send Origin for WebSockets, so requiring it to match the site
 * defeats cross-site WebSocket hijacking even if the cookie policy changes.
 * Non-browser clients (smoke tests, sync tools) send no Origin.
 */
export function wsOriginAllowed(origin, req) {
  let parsed;
  try { parsed = new URL(String(origin)); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.host.toLowerCase();
  if (allowedHosts.size) return allowedHosts.has(host);
  if (hostIsLocal(host)) return true;
  const reqHost = requestHost(req);
  return !!reqHost && reqHost === host;
}
