/**
 * UI / email language resolution.
 *
 * Resolution order:
 *   1. explicit choice (body.lang or a page's ?lang= switch)
 *   2. the nouscanvas_lang cookie (set when the visitor picks a language, so
 *      the choice sticks across pages and visits)
 *   3. the first Accept-Language entry (browser/client preference)
 *   4. English fallback
 * Only zh and en exist today.
 */
import { parseCookies } from './util.js';

export const LANG_COOKIE = 'nouscanvas_lang';

export function normalizeLang(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'zh' || v.startsWith('zh-') || v.startsWith('zh_')) return 'zh';
  if (v === 'en' || v.startsWith('en-') || v.startsWith('en_')) return 'en';
  return null;
}

/** Language stored by the visitor's explicit choice, or null when unset. */
export function cookieLang(req) {
  const cookies = parseCookies(req && req.headers && req.headers.cookie);
  return normalizeLang(cookies[LANG_COOKIE]);
}

/** Best language for server-generated content (pages, emails, starter docs). */
export function requestLang(req, explicit) {
  const forced = normalizeLang(explicit);
  if (forced) return forced;
  const stored = cookieLang(req);
  if (stored) return stored;
  const header = String((req && req.headers && req.headers['accept-language']) || '');
  const first = header.split(',')[0].trim();
  return normalizeLang(first) || 'en';
}

/** Set-Cookie value that pins the visitor's explicit language choice (1 year). */
export function langCookieValue(lang, secureSuffix) {
  const value = normalizeLang(lang);
  if (!value) return '';
  return LANG_COOKIE + '=' + value + '; Path=/; SameSite=Lax; Max-Age=' + 365 * 24 * 3600 + (secureSuffix || '');
}
