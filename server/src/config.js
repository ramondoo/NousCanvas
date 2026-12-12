// Central configuration.
//
// Precedence (highest first): process environment (shell / docker compose) >
// <repo>/config/env > the defaults in this file. Every option is read through
// env(), i.e. the NOUSCANVAS_<NAME> prefix, except a few settings that are
// deliberately platform-standard (PORT, NODE_ENV, AI_*).
//
// This module also owns the startup validation: a missing *required* value must
// fail loudly before any file or database is touched, while a missing optional
// value only falls back to its default.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Repository root (the directory that contains server/, web/, config/). */
export const rootDir = path.resolve(__dirname, '..', '..');

/** Read a NOUSCANVAS_-prefixed setting. */
export function env(name) {
  return process.env['NOUSCANVAS_' + name];
}

/** Read a boolean flag; an unset or empty value falls back to `fallback`. */
export function envFlag(name, fallback) {
  const raw = env(name);
  if (raw == null || String(raw).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

/** Read a bounded number; an unset or invalid value falls back to `fallback`. */
export function envNumber(name, fallback, min, max) {
  const raw = env(name);
  if (raw == null || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/** hostname / IPv4 / bracketed IPv6, each with an optional port. */
export const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$|^\[[0-9a-f:.]+\](?::\d{1,5})?$|^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$/;

// ---- config file ---------------------------------------------------------
// NOUSCANVAS_CONFIG_FILE is a bootstrap setting, so it is read from the real
// environment only. loadEnvFile() never overrides an already-set variable,
// which is exactly the precedence documented above.
export const configFile = env('CONFIG_FILE')
  ? path.resolve(env('CONFIG_FILE'))
  : path.join(rootDir, 'config', 'env');
try {
  process.loadEnvFile(configFile);
} catch (e) {
  // A missing file is normal: everything is optional unless its feature is on.
  // A file that exists but cannot be read or parsed must fail loudly, otherwise
  // the failure looks like "required value missing" and points at the wrong fix.
  if (fs.existsSync(configFile)) {
    console.error('[nouscanvas] cannot load config file: ' + configFile);
    console.error('  cause: ' + (e && e.message ? e.message : e));
    process.exit(1);
  }
}

// ---- feature predicates --------------------------------------------------
/** SMTP is usable: a host plus a sender address (or user) is configured. */
export function mailConfigured() {
  return !!(env('SMTP_HOST') && (env('SMTP_FROM') || env('SMTP_USER')));
}

/**
 * Email verification is opt-in: off unless NOUSCANVAS_EMAIL_VERIFICATION is
 * truthy. When off, registration activates the account and signs in directly.
 */
export function emailVerificationEnabled() {
  const v = String(env('EMAIL_VERIFICATION') || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

// ---- validation ----------------------------------------------------------
function isPortNumber(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Validate every configuration value at once and exit(1) with an actionable
 * report when any is wrong. Optional values only fail when present but invalid.
 */
export function validateConfig() {
  const errors = [];
  const aiDisabled = process.env.AI_DISABLED === '1' || env('AI_DISABLED') === '1';

  // Required: AI cannot work without a key, so enabling AI without one is a
  // configuration error rather than a silent downgrade to the local fallback.
  if (!aiDisabled && !String(process.env.AI_API_KEY || '').trim()) {
    errors.push('AI_API_KEY is required while AI is enabled; set AI_API_KEY, ' +
      'or set AI_DISABLED=1 to run without AI');
  }

  // Required: in production the confirmation mail is the only way to activate an
  // account, so SMTP must exist when verification is on. In development the
  // outbox file keeps working without SMTP.
  if (emailVerificationEnabled() && process.env.NODE_ENV === 'production' && !mailConfigured()) {
    errors.push('NOUSCANVAS_SMTP_HOST and (NOUSCANVAS_SMTP_FROM or NOUSCANVAS_SMTP_USER) are required ' +
      'while NOUSCANVAS_EMAIL_VERIFICATION is on in production; configure SMTP, ' +
      'or set NOUSCANVAS_EMAIL_VERIFICATION=0');
  }

  // Optional but validated when present: a typo here would otherwise surface as
  // a confusing runtime failure (or be silently ignored).
  const style = String(process.env.AI_API_STYLE || '').trim().toLowerCase();
  if (style && style !== 'openai' && style !== 'anthropic') {
    errors.push('AI_API_STYLE="' + style + '" is not supported; use "openai" or "anthropic"');
  }
  const baseUrl = String(process.env.AI_BASE_URL || '').trim();
  if (baseUrl) {
    let parsed = null;
    try { parsed = new URL(baseUrl); } catch {}
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      errors.push('AI_BASE_URL="' + baseUrl + '" must be an absolute http:// or https:// URL');
    }
  }
  const port = String(process.env.PORT || '').trim();
  if (port && !isPortNumber(port)) {
    errors.push('PORT="' + port + '" must be an integer between 1 and 65535');
  }
  const smtpPort = String(env('SMTP_PORT') || '').trim();
  if (smtpPort && !isPortNumber(smtpPort)) {
    errors.push('NOUSCANVAS_SMTP_PORT="' + smtpPort + '" must be an integer between 1 and 65535');
  }
  for (const name of ['AI_DISABLED', 'NOUSCANVAS_AI_DISABLED', 'NOUSCANVAS_BEHIND_PROXY',
    'NOUSCANVAS_GUEST', 'NOUSCANVAS_GUEST_AI']) {
    const value = String(process.env[name] || '').trim();
    if (value && value !== '0' && value !== '1') {
      errors.push(name + '="' + value + '" must be 0 or 1');
    }
  }
  // Numbers below are parsed silently at runtime (envNumber clamps), so a typo
  // here is rejected at startup instead of quietly falling back to the default.
  const numericSettings = [
    ['NOUSCANVAS_GUEST_TTL_HOURS', 1 / 3600, 24 * 30],
    ['NOUSCANVAS_GUEST_MAX_DOCS', 1, 20],
    ['NOUSCANVAS_GUEST_SESSIONS_PER_IP', 1, 1000],
    ['NOUSCANVAS_GUEST_SESSIONS_PER_DAY', 10, 100000],
    ['NOUSCANVAS_GUEST_SWEEP_MS', 200, 24 * 60 * 60 * 1000],
    ['NOUSCANVAS_UNVERIFIED_TTL_HOURS', 1 / 3600, 24 * 365],
    ['NOUSCANVAS_MAX_SESSIONS_PER_USER', 1, 100]
  ];
  for (const [name, min, max] of numericSettings) {
    const raw = String(process.env[name] || '').trim();
    if (!raw) continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < min || num > max) {
      errors.push(name + '="' + raw + '" must be a number between ' + min + ' and ' + max);
    }
  }

  // NOUSCANVAS_PUBLIC_URL is the only source for absolute links (verification
  // mail, OAuth redirects). In production it is mandatory: a link built from the
  // caller's Host header could be pointed at an attacker-controlled server (and
  // leak the token).
  const publicUrlRaw = String(env('PUBLIC_URL') || '').trim();
  if (publicUrlRaw) {
    let parsed = null;
    try { parsed = new URL(publicUrlRaw); } catch {}
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      errors.push('NOUSCANVAS_PUBLIC_URL="' + publicUrlRaw + '" must be an absolute http:// or https:// URL');
    } else if (/[,\s]/.test(publicUrlRaw) || parsed.username || parsed.password ||
      parsed.pathname !== '/' || parsed.search || parsed.hash) {
      // Commas would otherwise parse as a hostname ("a.example,https") and
      // silently produce broken links.
      errors.push('NOUSCANVAS_PUBLIC_URL="' + publicUrlRaw + '" must be a single bare origin like ' +
        'https://example.com (no path, query, credentials or commas)');
    }
  }
  if (process.env.NODE_ENV === 'production' && !publicUrlRaw) {
    errors.push('NOUSCANVAS_PUBLIC_URL is required in production: it is the only source for absolute links ' +
      '(verification mail, OAuth redirects)');
  }

  if (!errors.length) return;
  console.error('[nouscanvas] configuration error, refusing to start:');
  for (const message of errors) console.error('  - ' + message);
  console.error('  config file: ' + configFile + (fs.existsSync(configFile) ? '' : ' (not found, which is fine)'));
  console.error('  hint: environment variables win over the file; every option, its default and whether it is required are listed in config/env.example');
  process.exit(1);
}

// Runs before any file or database work.
validateConfig();

// Production is HTTPS-only by policy: cookies always carry Secure, so a browser
// drops them when the site is served over plain HTTP. Warn loudly if the declared
// public URL is http (the login would fail until HTTPS is configured).
if (process.env.NODE_ENV === 'production' && /^http:\/\//i.test(String(env('PUBLIC_URL') || '').trim())) {
  console.warn('[nouscanvas] NOUSCANVAS_PUBLIC_URL uses http:// in production; session cookies are Secure ' +
    'and will be dropped by browsers. Serve the site over HTTPS.');
}

// ---- filesystem layout ---------------------------------------------------
/** Static web root: the production front-end lives in web/. */
export const webDir = path.join(rootDir, 'web');
/** Data directory: SQLite, uploads and (in development) the mail outbox. */
export const dataDir = env('DATA_DIR') ? path.resolve(env('DATA_DIR')) : path.join(rootDir, 'server', 'data');
/** Uploaded images (served through an authenticated route). */
export const uploadsDir = path.join(dataDir, 'uploads');

// An empty (or missing) data directory is expected on first deploy: everything
// below creates itself. Only fail early with a clear hint when it is not writable.
try {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.accessSync(dataDir, fs.constants.W_OK);
  fs.mkdirSync(uploadsDir, { recursive: true });
} catch (e) {
  console.error('[nouscanvas] data directory is not writable: ' + dataDir);
  console.error('  hint: the container runs as uid 1000 (node). On Linux bind mounts, run:');
  console.error('        mkdir -p <host-dir> && sudo chown -R 1000:1000 <host-dir>');
  console.error('  cause: ' + (e && e.message ? e.message : e));
  process.exit(1);
}

// ---- deployment / security settings --------------------------------------
/** Canonical public origin, or '' when it should be derived per request. */
export const publicUrl = (() => {
  const raw = String(env('PUBLIC_URL') || '').trim();
  return raw ? raw.replace(/\/+$/, '') : '';
})();
/** Addresses promoted to the admin role on sign-in/registration. */
export const adminEmails = (() => {
  const set = new Set();
  for (const item of String(env('ADMIN_EMAILS') || '').split(',')) {
    const email = String(item || '').trim().toLowerCase();
    if (email) set.add(email);
  }
  return set;
})();
/**
 * True when the instance runs behind a reverse proxy (nginx, Caddy, ...) that
 * terminates TLS and forwards X-Forwarded-For / -Proto / -Host. Fastify then
 * derives request.ip, request.protocol and request.host from those headers, so
 * per-IP rate limits see the real client and Secure-cookie detection sees https.
 */
export const behindProxy = envFlag('BEHIND_PROXY', false);
export const port = Number(process.env.PORT || 8787);

// ---- resource limits -----------------------------------------------------
// Every value below is enforced per request; they exist to stop an authenticated
// account from turning the server into a memory/disk amplifier.
export const MAX_DOC_NODES = 10000;
export const MAX_DOC_JSON_BYTES = 8 * 1024 * 1024;
export const MAX_DOCUMENTS_PER_USER = 200;
export const MAX_SNAPSHOTS_PER_DOC = 500;
/** Live sessions kept per account; older ones are dropped on the next sign-in. */
export const MAX_SESSIONS_PER_USER = Math.floor(envNumber('MAX_SESSIONS_PER_USER', 20, 1, 100));
export const MAX_WS_PAYLOAD = 1024 * 1024;
export const MAX_YJS_UPDATE_B64 = 1400000;

// ---- guest sandbox (Try page) -------------------------------------------
export const GUEST_ENABLED = envFlag('GUEST', true);
// Fractions are allowed (the smoke test uses a few seconds); the floor keeps the
// sweep meaningful and the ceiling stops an accidental "forever" sandbox.
export const GUEST_TTL_HOURS = envNumber('GUEST_TTL_HOURS', 2, 1 / 3600, 24 * 30);
export const GUEST_MAX_DOCS = Math.floor(envNumber('GUEST_MAX_DOCS', 3, 1, 20));
export const GUEST_AI_ENABLED = envFlag('GUEST_AI', false);
export const GUEST_SESSIONS_PER_IP = Math.floor(envNumber('GUEST_SESSIONS_PER_IP', 20, 1, 1000));
export const GUEST_SESSIONS_PER_DAY = Math.floor(envNumber('GUEST_SESSIONS_PER_DAY', 500, 10, 100000));
export const GUEST_SWEEP_MS = Math.floor(envNumber('GUEST_SWEEP_MS', 30 * 60 * 1000, 200, 24 * 60 * 60 * 1000));
export function guestTtlMs() { return Math.round(GUEST_TTL_HOURS * 3600 * 1000); }

// Unverified email registrations get a grace period (default 2 days) to click
// the confirmation link. When it runs out the account and its documents are
// removed, exactly like an expired sandbox.
export const UNVERIFIED_TTL_HOURS = envNumber('UNVERIFIED_TTL_HOURS', 48, 1 / 3600, 24 * 365);
export function unverifiedTtlMs() { return Math.round(UNVERIFIED_TTL_HOURS * 3600 * 1000); }
