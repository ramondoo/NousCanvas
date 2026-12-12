// Host trust.
//
// Verification emails and OAuth redirects must never embed a host that the
// caller controls: `Host` / `X-Forwarded-Host` would otherwise let anyone point
// the link at their own server and steal the token. Absolute links therefore
// come from NOUSCANVAS_PUBLIC_URL (required in production); only loopback is
// accepted without it (local development). WebSocket Origins must be same-origin
// with the request Host (or loopback), which blocks cross-site hijacking.
import { HOST_PATTERN, publicUrl } from '../config.js';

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

/** Error thrown when a link cannot be built for an untrusted host. */
export function untrustedHostError() {
  const err = new Error('public URL is not configured for this host');
  err.code = 'UNTRUSTED_HOST';
  return err;
}

/**
 * Absolute origin for generated links: the configured public URL, else the
 * request origin for loopback requests (local development only).
 */
export function publicBase(req) {
  if (publicUrl) return publicUrl;
  const host = requestHost(req);
  // The Host header is caller-controlled. Without PUBLIC_URL only loopback is
  // accepted (development); production rejects a missing PUBLIC_URL at startup,
  // so a link can never be pointed at an attacker's server.
  if (!hostIsLocal(host)) throw untrustedHostError();
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0].trim().toLowerCase();
  return (protoHeader === 'https' ? 'https' : 'http') + '://' + host;
}

/**
 * Browsers always send Origin for WebSockets, so requiring it to match the site
 * defeats cross-site WebSocket hijacking even if the cookie policy changes.
 * Non-browser clients (smoke tests, sync tools) send no Origin.
 *
 * Allowed: only a page whose Origin host equals the request Host
 * (`Host` / `X-Forwarded-Host`). Local development passes automatically because
 * the editor connects to `location.host`; a proxy that rewrites Host must keep
 * `X-Forwarded-Host` pointing at the public name, otherwise the handshake is
 * rejected with 4403. There is deliberately no loopback exception: a local page
 * must not be able to open a production socket with the user's cookies.
 */
export function wsOriginAllowed(origin, req) {
  let parsed;
  try { parsed = new URL(String(origin)); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Browsers send a bare origin (scheme://host[:port]). Anything with
  // credentials, a path, query or fragment is not a browser Origin header and is
  // rejected so a hand-crafted value cannot alias another host.
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
  const host = parsed.host.toLowerCase();
  const reqHost = requestHost(req);
  return !!reqHost && reqHost === host;
}
