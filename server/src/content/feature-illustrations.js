// Inline SVG illustrations for the public feature pages. Kept self-contained
// (no external images / fonts / scripts) so every page is a single fast HTML
// response and prints crisply at any resolution.
const svg = (inner) => '<svg viewBox="0 0 640 300" role="img" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">'
  + '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0" stop-color="#eff6ff"/><stop offset="1" stop-color="#f5f3ff"/></linearGradient></defs>'
  + '<rect x="16" y="16" width="608" height="268" rx="18" fill="url(#bg)"/>'
  + inner + '</svg>';

const node = (x, y, w, h, fill, stroke) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="${fill}" stroke="${stroke || fill}" stroke-width="1.5"/>`;
const bar = (x, y, w, color) => `<rect x="${x}" y="${y}" width="${w}" height="6" rx="3" fill="${color}"/>`;
const link = (d, color, dash) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" ${dash ? 'stroke-dasharray="5 4"' : ''}/>`;

export const ILLUSTRATIONS = {
  keyboard: svg(
    '<g font-family="ui-monospace,Menlo,monospace" font-size="11" text-anchor="middle">'
    + '<rect x="42" y="60" width="74" height="34" rx="8" fill="#fff" stroke="#cbd5e1"/><text x="79" y="81" fill="#334155">Tab</text>'
    + '<rect x="42" y="108" width="74" height="34" rx="8" fill="#fff" stroke="#cbd5e1"/><text x="79" y="129" fill="#334155">Enter</text>'
    + '<rect x="42" y="156" width="74" height="34" rx="8" fill="#fff" stroke="#cbd5e1"/><text x="79" y="177" fill="#334155">F2</text>'
    + '<rect x="42" y="204" width="74" height="34" rx="8" fill="#fff" stroke="#cbd5e1"/><text x="79" y="225" fill="#334155">⌘Z</text></g>'
    + link('M250 150 C290 150 290 86 330 86', '#94a3b8')
    + link('M250 150 C290 150 290 150 330 150', '#94a3b8')
    + link('M250 150 C290 150 290 214 330 214', '#94a3b8')
    + node(160, 126, 96, 48, '#2563eb') + bar(178, 142, 60, '#bfdbfe') + bar(178, 154, 40, '#dbeafe')
    + node(330, 66, 130, 40, '#fff', '#bfdbfe') + bar(348, 82, 88, '#93c5fd')
    + node(330, 130, 160, 40, '#fff', '#2563eb') + bar(348, 146, 120, '#60a5fa')
    + node(330, 194, 120, 40, '#fff', '#bfdbfe') + bar(348, 210, 78, '#93c5fd')
    + '<rect x="506" y="130" width="70" height="40" rx="9" fill="#eff6ff" stroke="#bfdbfe"/>'
    + '<text x="541" y="155" text-anchor="middle" font-family="ui-sans-serif,system-ui" font-size="12" fill="#2563eb">+ Enter</text>'
  ),
  collaboration: svg(
    link('M196 150 C246 150 246 84 296 84', '#94a3b8')
    + link('M196 150 C246 150 246 150 296 150', '#94a3b8')
    + link('M196 150 C246 150 246 216 296 216', '#94a3b8')
    + node(70, 126, 126, 48, '#2563eb') + bar(90, 142, 84, '#bfdbfe') + bar(90, 154, 52, '#dbeafe')
    + node(296, 64, 150, 42, '#fff', '#16a34a') + bar(316, 81, 100, '#86efac')
    + node(296, 130, 170, 42, '#fff', '#f59e0b') + bar(316, 147, 118, '#fcd34d')
    + node(296, 196, 140, 42, '#fff', '#a855f7') + bar(316, 213, 88, '#d8b4fe')
    + '<path d="M392 60l7 18 5-7 8-2-20-9z" fill="#16a34a"/>'
    + '<circle cx="420" cy="52" r="10" fill="#16a34a"/><text x="420" y="56" text-anchor="middle" font-family="ui-sans-serif" font-size="10" fill="#fff">A</text>'
    + '<path d="M470 126l7 18 5-7 8-2-20-9z" fill="#f59e0b"/>'
    + '<circle cx="498" cy="118" r="10" fill="#f59e0b"/><text x="498" y="122" text-anchor="middle" font-family="ui-sans-serif" font-size="10" fill="#fff">B</text>'
    + '<path d="M448 192l7 18 5-7 8-2-20-9z" fill="#a855f7"/>'
    + '<circle cx="476" cy="184" r="10" fill="#a855f7"/><text x="476" y="188" text-anchor="middle" font-family="ui-sans-serif" font-size="10" fill="#fff">C</text>'
    + link('M228 108 C240 78 258 66 282 58', '#16a34a', true)
    + link('M228 168 C240 198 258 214 282 224', '#a855f7', true)
  ),
  references: svg(
    link('M180 150 C230 150 230 90 278 90', '#94a3b8')
    + link('M180 150 C230 150 230 210 278 210', '#94a3b8')
    + link('M340 90 C380 90 380 150 420 150', '#a855f7', true)
    + node(70, 126, 110, 48, '#2563eb') + bar(90, 142, 70, '#bfdbfe') + bar(90, 154, 46, '#dbeafe')
    + node(278, 68, 130, 44, '#fff', '#2563eb') + bar(298, 86, 90, '#93c5fd')
    + node(278, 188, 130, 44, '#fff', '#bfdbfe') + bar(298, 206, 82, '#bfdbfe')
    + '<rect x="420" y="128" width="150" height="44" rx="9" fill="#faf5ff" stroke="#a855f7" stroke-dasharray="5 4" stroke-width="1.5"/>'
    + '<path d="M432 142l10 7-10 7" fill="none" stroke="#a855f7" stroke-width="2"/>' + bar(450, 143, 96, '#d8b4fe')
    + '<rect x="420" y="62" width="118" height="34" rx="17" fill="#faf5ff" stroke="#d8b4fe"/>'
    + '<text x="479" y="83" text-anchor="middle" font-family="ui-sans-serif,system-ui" font-size="12" fill="#7c3aed">re-used ×2</text>'
  ),
  history: svg(
    '<path d="M60 160h520" stroke="#cbd5e1" stroke-width="3" stroke-dasharray="2 6" stroke-linecap="round"/>'
    + '<circle cx="120" cy="160" r="13" fill="#fff" stroke="#2563eb" stroke-width="3"/><circle cx="120" cy="160" r="5" fill="#2563eb"/>'
    + '<circle cx="260" cy="160" r="13" fill="#2563eb"/><circle cx="260" cy="160" r="5" fill="#fff"/>'
    + '<circle cx="400" cy="160" r="13" fill="#fff" stroke="#a855f7" stroke-width="3"/><circle cx="400" cy="160" r="5" fill="#a855f7"/>'
    + '<circle cx="530" cy="160" r="13" fill="#fff" stroke="#16a34a" stroke-width="3"/><circle cx="530" cy="160" r="5" fill="#16a34a"/>'
    + '<g font-family="ui-sans-serif,system-ui" font-size="11" fill="#64748b" text-anchor="middle">'
    + '<text x="120" y="192">s1</text><text x="260" y="192">s2</text><text x="400" y="192">s3</text><text x="530" y="192">s4</text></g>'
    + '<rect x="196" y="38" width="120" height="66" rx="10" fill="#fff" stroke="#bfdbfe"/>'
    + bar(210, 54, 70, '#2563eb') + bar(210, 68, 90, '#cbd5e1') + bar(210, 82, 56, '#cbd5e1')
    + '<rect x="330" y="46" width="220" height="80" rx="10" fill="#fff" stroke="#cbd5e1"/>'
    + '<rect x="342" y="58" width="196" height="20" rx="4" fill="#fef2f2"/><text x="350" y="72" font-family="ui-monospace" font-size="11" fill="#b91c1c">- old node</text>'
    + '<rect x="342" y="82" width="196" height="20" rx="4" fill="#f0fdf4"/><text x="350" y="96" font-family="ui-monospace" font-size="11" fill="#166534">+ new node</text>'
    + bar(342, 110, 120, '#cbd5e1')
  ),
  ai: svg(
    '<rect x="44" y="66" width="170" height="168" rx="12" fill="#fff" stroke="#cbd5e1"/>'
    + bar(64, 88, 120, '#94a3b8') + bar(64, 106, 132, '#cbd5e1') + bar(64, 124, 100, '#cbd5e1')
    + bar(64, 142, 128, '#cbd5e1') + bar(64, 160, 86, '#cbd5e1') + bar(64, 178, 110, '#cbd5e1')
    + '<defs><marker id="a" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0l8 4-8 4z" fill="#a855f7"/></marker></defs>'
    + '<path d="M214 150h74" stroke="#a855f7" stroke-width="2.5" marker-end="url(#a)"/>'
    + '<circle cx="330" cy="150" r="34" fill="#faf5ff" stroke="#a855f7" stroke-width="2"/>'
    + '<path d="M330 128l6 16 16 6-16 6-6 16-6-16-16-6 16-6 6-16z" fill="#a855f7"/>'
    + link('M364 150 C400 150 400 92 436 92', '#94a3b8')
    + link('M364 150 C400 150 400 150 436 150', '#94a3b8')
    + link('M364 150 C400 150 400 208 436 208', '#94a3b8')
    + node(436, 74, 140, 36, '#fff', '#bfdbfe') + bar(454, 89, 86, '#93c5fd')
    + node(436, 132, 150, 36, '#fff', '#2563eb') + bar(454, 147, 104, '#60a5fa')
    + node(436, 190, 132, 36, '#fff', '#bfdbfe') + bar(454, 205, 76, '#93c5fd')
  ),
  'ai-evolution': svg(
    '<rect x="48" y="54" width="360" height="196" rx="14" fill="#fff" stroke="#cbd5e1"/>'
    + '<path d="M84 214H376" stroke="#e2e8f0" stroke-width="1.5"/>'
    + '<path d="M84 190 C130 182 150 160 190 156 C230 152 250 120 292 110 C330 101 348 76 372 66" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round"/>'
    + '<circle cx="190" cy="156" r="5" fill="#2563eb"/><circle cx="292" cy="110" r="5" fill="#2563eb"/><circle cx="372" cy="66" r="6" fill="#16a34a"/>'
    + '<rect x="332" y="34" width="64" height="24" rx="12" fill="#f0fdf4" stroke="#86efac"/><text x="364" y="50" text-anchor="middle" font-family="ui-sans-serif" font-size="11" fill="#166534">↑ better</text>'
    + '<rect x="440" y="72" width="150" height="38" rx="19" fill="#eff6ff" stroke="#bfdbfe"/><text x="515" y="96" text-anchor="middle" font-family="ui-sans-serif" font-size="12" fill="#2563eb">OpenAI-compatible</text>'
    + '<rect x="440" y="122" width="150" height="38" rx="19" fill="#f5f3ff" stroke="#ddd6fe"/><text x="515" y="146" text-anchor="middle" font-family="ui-sans-serif" font-size="12" fill="#7c3aed">Anthropic</text>'
    + '<rect x="440" y="172" width="150" height="38" rx="19" fill="#f0fdf4" stroke="#bbf7d0"/><text x="515" y="196" text-anchor="middle" font-family="ui-sans-serif" font-size="12" fill="#166534">Ollama / self-hosted</text>'
  ),
  clients: svg(
    // Desktop monitor with a mind map
    '<rect x="44" y="56" width="300" height="178" rx="14" fill="#fff" stroke="#cbd5e1"/>'
    + '<rect x="56" y="68" width="276" height="140" rx="8" fill="#f8fafc"/>'
    + bar(72, 82, 70, '#2563eb') + bar(160, 82, 46, '#cbd5e1') + bar(228, 82, 40, '#cbd5e1')
    + link('M150 150 C180 150 180 116 208 116', '#94a3b8')
    + link('M150 150 C180 150 180 176 208 176', '#94a3b8')
    + node(92, 130, 74, 40, '#2563eb') + bar(106, 144, 44, '#bfdbfe') + bar(106, 156, 30, '#dbeafe')
    + node(208, 98, 96, 34, '#fff', '#bfdbfe') + bar(222, 112, 62, '#93c5fd')
    + node(208, 160, 110, 34, '#fff', '#bfdbfe') + bar(222, 174, 74, '#93c5fd')
    + '<rect x="150" y="234" width="88" height="10" rx="5" fill="#cbd5e1"/>'
    + '<rect x="122" y="244" width="144" height="8" rx="4" fill="#e2e8f0"/>'
    // Phone with the touch UI
    + '<rect x="382" y="48" width="104" height="204" rx="20" fill="#fff" stroke="#2563eb" stroke-width="2"/>'
    + '<rect x="390" y="74" width="88" height="160" rx="10" fill="#eff6ff"/>'
    + '<rect x="420" y="58" width="28" height="5" rx="2.5" fill="#cbd5e1"/>'
    + node(404, 96, 58, 24, '#2563eb') + bar(414, 106, 36, '#bfdbfe')
    + link('M433 120 C433 140 433 146 433 156', '#94a3b8')
    + node(404, 156, 60, 26, '#fff', '#bfdbfe') + bar(414, 166, 38, '#93c5fd')
    + '<rect x="398" y="202" width="72" height="22" rx="11" fill="#fff" stroke="#bfdbfe"/>'
    + '<circle cx="412" cy="213" r="4" fill="#2563eb"/><circle cx="426" cy="213" r="4" fill="#60a5fa"/>'
    + '<circle cx="440" cy="213" r="4" fill="#60a5fa"/><circle cx="454" cy="213" r="4" fill="#60a5fa"/>'
    // Tablet in the middle, syncing with both
    + '<rect x="506" y="92" width="94" height="132" rx="12" fill="#fff" stroke="#a855f7" stroke-width="2"/>'
    + '<rect x="514" y="104" width="78" height="102" rx="6" fill="#faf5ff"/>'
    + node(530, 116, 46, 20, '#a855f7') + bar(538, 124, 28, '#e9d5ff')
    + link('M553 136 C553 150 553 154 553 162', '#c4b5fd')
    + node(524, 162, 58, 20, '#fff', '#ddd6fe') + bar(534, 169, 34, '#ddd6fe')
    + node(524, 190, 58, 20, '#fff', '#ddd6fe') + bar(534, 197, 34, '#ddd6fe')
    // Realtime sync arrows
    + link('M488 120 C500 108 500 108 506 108', '#a855f7', true)
    + link('M488 200 C500 212 500 212 506 212', '#a855f7', true)
    + '<rect x="268" y="22" width="160" height="30" rx="15" fill="#eff6ff" stroke="#bfdbfe"/>'
    + '<text x="348" y="42" text-anchor="middle" font-family="ui-sans-serif,system-ui" font-size="12" fill="#2563eb">sync · same URL</text>'
  ),
  api: svg(
    // Left: the verbatim command and response from a real run against the app
    // (the doc and node shown on the right were created by this exact command).
    '<rect x="24" y="34" width="320" height="232" rx="14" fill="#0f172a"/>'
    + '<circle cx="42" cy="52" r="3.5" fill="#f87171"/><circle cx="54" cy="52" r="3.5" fill="#fbbf24"/><circle cx="66" cy="52" r="3.5" fill="#34d399"/>'
    + '<text x="82" y="55" font-family="ui-monospace,Menlo,monospace" font-size="9" fill="#64748b">terminal</text>'
    + '<path d="M24 64H344" stroke="#1e293b"/>'
    + '<g font-family="ui-monospace,Menlo,monospace" font-size="8.8">'
    + '<text x="38" y="82" fill="#86efac">$ <tspan fill="#e2e8f0">BASE=http://localhost:8787</tspan></text>'
    + '<text x="38" y="97.2" fill="#86efac">$ <tspan fill="#e2e8f0">DOC=d_3b55e4eb725d160a107dfe30</tspan></text>'
    + '<text x="38" y="112.4" fill="#86efac">$ <tspan fill="#e2e8f0">curl -b cookies.txt -X POST \\</tspan></text>'
    + '<text x="38" y="127.6" fill="#93c5fd">  $BASE/api/documents/$DOC/nodes \\</text>'
    + '<text x="38" y="142.8" fill="#e2e8f0">  -H \'Content-Type: application/json\' \\</text>'
    + '<text x="38" y="158" fill="#a7f3d0">  -d \'{"parentId":"n1","text":"API spec","tags":["api"]}\'</text>'
    + '<text x="38" y="173.2" fill="#cbd5e1">{"ok":true,"node":{"id":"n_90234710cf395ffdff62c4a0","</text>'
    + '<text x="38" y="188.4" fill="#cbd5e1">parentId":"n1","text":"API spec","post":"","tags":["ap</text>'
    + '<text x="38" y="203.6" fill="#cbd5e1">i"],"children":[],"refs":[],"collapsed":false},"revisi</text>'
    + '<text x="38" y="218.8" fill="#cbd5e1">on":7,"updatedAt":1797517665085}</text></g>'
    // Arrow: no decoration, just pointing from the terminal to the real canvas.
    + '<path d="M344 150h10m-4-4 4 4-4 4" fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
    // Right: the unedited screenshot of the real editor canvas (shows the
    // "API spec" node with its "api" tag). Nothing is drawn over it.
    + '<defs><clipPath id="apiShot"><rect x="358" y="38" width="254" height="224" rx="12"/></clipPath></defs>'
    + '<image href="/feature-assets/api-canvas.png" x="358" y="38" width="254" height="224" preserveAspectRatio="xMidYMid slice" clip-path="url(#apiShot)"/>'
    + '<rect x="358" y="38" width="254" height="224" rx="12" fill="none" stroke="#e2e8f0"/>'
  )
};
