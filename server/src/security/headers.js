// Baseline security response headers.
//
// The SPA only loads same-origin scripts (no inline <script>, no inline event
// handlers) and Milkdown/KaTeX inject inline styles, hence the style exception.
// `ws:`/`wss:` stay in connect-src because the collaboration socket may be
// reached through a different origin than the HTTP API.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

/** Register the onSend hook that adds security headers to every response. */
export function registerSecurityHeaders(app) {
  app.addHook('onSend', async (req, reply, payload) => {
    const headers = reply.getHeaders();
    // Routes that need a stricter policy (uploads) set their own header first.
    if (!headers['content-security-policy']) reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    if (!headers['x-content-type-options']) reply.header('X-Content-Type-Options', 'nosniff');
    if (!headers['x-frame-options']) reply.header('X-Frame-Options', 'DENY');
    if (!headers['referrer-policy']) reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!headers['permissions-policy']) reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!headers['strict-transport-security']) {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').split(',')[0].trim().toLowerCase();
      if (proto === 'https') reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    return payload;
  });
}
