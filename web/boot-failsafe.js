// Boot-screen failsafe for editor.html.
//
// If editor.js never boots (failed download, parse error, crash before init),
// the splash must not stay up forever. editor.js sets __nousCanvasBooted when
// it starts the boot handshake; that handshake removes the splash once
// /api/auth/me settles. This lives in its own file because the app's CSP is
// `script-src 'self'`, which refuses inline scripts.
window.addEventListener('load', function () {
  setTimeout(function () {
    if (window.__nousCanvasBooted) return;
    var b = document.getElementById('bootScreen');
    if (b) b.hidden = true;
  }, 6000);
});
