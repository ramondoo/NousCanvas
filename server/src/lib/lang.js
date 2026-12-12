/**
 * UI / email language resolution.
 *
 * The web client sends its chosen language explicitly (body.lang); otherwise the
 * first Accept-Language entry decides. Only zh and en exist today; anything else
 * falls back to English, matching the browser-only UI default.
 */
export function normalizeLang(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'zh' || v.startsWith('zh-') || v.startsWith('zh_')) return 'zh';
  if (v === 'en' || v.startsWith('en-') || v.startsWith('en_')) return 'en';
  return null;
}

/** Best language for server-generated content (emails, starter documents). */
export function requestLang(req, explicit) {
  const forced = normalizeLang(explicit);
  if (forced) return forced;
  const header = String((req && req.headers && req.headers['accept-language']) || '');
  const first = header.split(',')[0].trim();
  return normalizeLang(first) || 'en';
}
