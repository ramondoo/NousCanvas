// Small, dependency-free helpers shared by every layer.
import crypto from 'node:crypto';

/** A collision-resistant identifier with a readable prefix (e.g. `d_1a2b...`). */
export function newId(prefix) {
  return prefix + crypto.randomBytes(12).toString('hex');
}

/** Canonical form of an email address: trimmed and lower-cased. */
export function normalizeEmail(s) {
  return String(s || '').trim().toLowerCase();
}

/** Canonical form of a username: trimmed, case preserved. */
export function normalizeUsername(s) {
  return String(s || '').trim();
}

/** Session / verification / OAuth-state tokens are stored hashed only. */
export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Parse a Cookie header into a plain object; malformed pairs are skipped. */
export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  });
  return out;
}

/** Escape a string for safe interpolation into HTML text or attributes. */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Node ids and metadata keys become object keys when a document is rebuilt.
 * These names would shadow Object internals, so they are never accepted.
 */
export function isReservedKey(key) {
  const k = String(key);
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

/** JSON.stringify with object keys sorted, so equal documents hash equally. */
export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/** Hex SHA-256 of a string (snapshot hashes, token hashes). */
export function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

/** Parse JSON, or an `a=1&b=2` body, or null. */
export function parseMaybeJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  try {
    const params = new URLSearchParams(String(text));
    if ([...params.keys()].length) return Object.fromEntries(params);
  } catch {}
  return null;
}

/**
 * Only same-origin absolute paths are valid post-login redirects:
 * "//evil.example" would be a protocol-relative URL to another host.
 */
export function safeRedirectPath(value) {
  const path = String(value || '');
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/';
  return path.slice(0, 300);
}
