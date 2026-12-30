// Server-rendered public feature pages (/features and /features/:slug).
// Each page is complete HTML in the visitor's language with its own canonical
// URL, Open Graph tags and JSON-LD, so search engines can index every feature
// without executing JavaScript.
import { FEATURES, featureBySlug } from '../content/features.js';

const UI = {
  zh: {
    htmlLang: 'zh-CN',
    navHome: '首页',
    navFeatures: '功能',
    navPricing: '订阅',
    navTry: '先试用，无需注册',
    navLogin: '登录',
    footTry: '试用',
    langTarget: 'English',
    langTitle: '切换为英文',
    home: '首页',
    allFeatures: '全部功能',
    navDeveloper: '开发者',
    devDocs: '查看开发者文档',
    learnMore: '了解详情',
    featuresTitle: '功能特点',
    scenariosTitle: '应用场景',
    advantagesTitle: '有何优势',
    otherFeatures: '更多功能',
    ctaTitle: '现在就把想法画成图',
    ctaText: '先试用 2 小时，无需注册；也可直接注册长期保存。',
    ctaTry: '先试用 2 小时，无需注册',
    ctaLogin: '登录 / 注册',
    indexTitle: '功能总览 — Nous Canvas',
    indexLead: 'Nous Canvas 是围绕思维导图的协作知识工作台。下面每一项核心能力都有独立页面，详细介绍功能特点、应用场景与优势。',
    footerNote: 'Nous Canvas — 在线协作思维导图与知识工作台',
    notFoundTitle: '页面不存在 — Nous Canvas',
    notFoundText: '没有找到这个功能页面。',
    notFoundBack: '查看全部功能'
  },
  en: {
    htmlLang: 'en',
    navHome: 'Home',
    navFeatures: 'Features',
    navPricing: 'Pricing',
    navTry: 'Try',
    navLogin: 'Sign in',
    footTry: 'Try it',
    langTarget: '中文',
    langTitle: 'Switch to Chinese',
    home: 'Home',
    allFeatures: 'All features',
    navDeveloper: 'Developers',
    devDocs: 'Developer docs',
    learnMore: 'Learn more',
    featuresTitle: 'Key capabilities',
    scenariosTitle: 'Use cases',
    advantagesTitle: 'Why it helps',
    otherFeatures: 'More features',
    ctaTitle: 'Turn your ideas into a map today',
    ctaText: 'Try it free for 2 hours with no sign-up, or create an account to keep your maps.',
    ctaTry: 'Try free for 2 hours, no sign-up',
    ctaLogin: 'Sign in / Sign up',
    indexTitle: 'Features overview — Nous Canvas',
    indexLead: 'Nous Canvas is a collaborative knowledge workspace built around mind maps. Every core capability has its own page describing what it does, where it helps and why it matters.',
    footerNote: 'Nous Canvas — collaborative mind maps and knowledge workspace',
    notFoundTitle: 'Page not found — Nous Canvas',
    notFoundText: 'We could not find that feature page.',
    notFoundBack: 'Browse all features'
  }
};

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pick(value, lang) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return value[lang] != null ? value[lang] : (value.zh != null ? value.zh : '');
}

const CSS = `
*{box-sizing:border-box}
:root{--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--panel:#fff;--soft:#eff6ff;--accent:#2563eb;--accent-dark:#1d4ed8;--ok:#16a34a;--bg:#f8fafc}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;line-height:1.6}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.fp-top{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:18px;flex-wrap:wrap;padding:12px 28px;background:rgba(248,250,252,.88);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.fp-brand{display:inline-flex;align-items:center;font-weight:800;font-size:18px;letter-spacing:-.4px;color:var(--ink)}
.fp-brand img{display:block;height:30px;width:auto}
.fp-brand span{color:var(--accent)}
.fp-nav{margin-left:auto;display:flex;align-items:center;gap:18px;flex-wrap:wrap;font-size:13px;color:var(--muted)}
.fp-nav a{color:var(--muted)}
.fp-nav a:hover{color:var(--ink);text-decoration:none}
.fp-nav .fp-try{color:var(--accent);font-weight:600}
.fp-nav .fp-try:hover{color:var(--accent)}
.fp-nav .fp-lang{padding:0;border:0;background:none;color:var(--muted);font:inherit;cursor:pointer}
.fp-nav .fp-lang:hover{color:var(--ink)}
.fp-main{max-width:1100px;margin:0 auto;padding:28px 24px 48px}
.fp-crumb{font-size:12px;color:var(--muted);margin-bottom:18px;display:flex;gap:6px;flex-wrap:wrap}
.fp-crumb a{color:var(--muted)}
.fp-hero{display:grid;gap:12px;margin-bottom:26px;max-width:780px}
.fp-kicker{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:var(--accent);background:var(--soft);border:1px solid #dbeafe;border-radius:999px;padding:4px 10px;width:max-content}
.fp-hero h1{margin:0;font-size:clamp(26px,4vw,38px);line-height:1.2;letter-spacing:-.8px}
.fp-lead{margin:0;font-size:15px;color:var(--muted);max-width:720px}
.fp-intro{margin:0;font-size:14px;color:var(--muted);max-width:780px}
.fp-cta{display:flex;gap:10px;flex-wrap:wrap;margin-top:6px}
.fp-btn{display:inline-flex;align-items:center;justify-content:center;padding:10px 16px;border-radius:9px;font-size:13px;font-weight:700;border:1px solid var(--line);background:#fff;color:var(--ink)}
.fp-btn:hover{text-decoration:none;border-color:#cbd5e1}
.fp-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.fp-btn.primary:hover{background:var(--accent-dark);border-color:var(--accent-dark)}
.fp-figure{margin:0 0 34px;background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:12px;box-shadow:0 10px 30px rgba(15,23,42,.05)}
.fp-figure svg{display:block;width:100%;height:auto;border-radius:10px}
.fp-figure img{display:block;width:100%;max-width:700px;height:auto;margin:0 auto;border-radius:12px}
.fp-figure figcaption{margin-top:8px;font-size:12px;color:var(--muted);text-align:center}
.fp-sec{margin:0 0 36px;padding-top:28px;border-top:1px solid var(--line)}
.fp-sec h2{margin:0 0 16px;font-size:21px;letter-spacing:-.4px}
.fp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}
.fp-card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
.fp-card h3{margin:0 0 6px;font-size:14px}
.fp-card p{margin:0;font-size:13px;color:var(--muted)}
.fp-card .fp-num{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:7px;background:var(--soft);color:var(--accent);font-size:12px;font-weight:800;margin-bottom:8px}
.fp-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.fp-list li{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;display:grid;grid-template-columns:22px 1fr;gap:10px}
.fp-list li::before{content:"✓";color:var(--ok);font-weight:800;line-height:1.5}
.fp-list strong{display:block;font-size:14px;margin-bottom:2px}
.fp-list span{font-size:13px;color:var(--muted)}
.fp-grid.index{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.fp-linkcard{display:flex;flex-direction:column;gap:8px;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px;color:inherit}
.fp-linkcard:hover{text-decoration:none;border-color:#bfdbfe;box-shadow:0 10px 24px rgba(37,99,235,.08)}
.fp-linkcard .fp-icon{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:9px;background:var(--soft);color:var(--accent);font-size:16px}
.fp-linkcard h2{margin:0;font-size:16px;letter-spacing:-.2px}
.fp-linkcard p{margin:0;font-size:13px;color:var(--muted);flex:1}
.fp-linkcard .fp-more{font-size:12px;font-weight:700;color:var(--accent)}
.fp-band{margin-top:10px;background:linear-gradient(135deg,#eff6ff,#f5f3ff);border:1px solid #dbeafe;border-radius:16px;padding:26px;display:grid;gap:10px;justify-items:start}
.fp-band h2{margin:0;font-size:21px}
.fp-band p{margin:0;color:var(--muted);font-size:14px}
.fp-others{display:flex;flex-wrap:wrap;gap:8px}
.fp-others a{background:var(--panel);border:1px solid var(--line);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:600;color:var(--ink)}
.fp-others a:hover{border-color:#bfdbfe;color:var(--accent);text-decoration:none}
.fp-footer{max-width:1100px;margin:0 auto;padding:18px 24px 40px;border-top:1px solid var(--line);color:var(--muted);font-size:12px;display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.fp-footer nav{margin-left:auto;display:flex;gap:12px;flex-wrap:wrap}
.fp-footer a{color:var(--muted)}
.dev-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin:0 0 30px}
.dev-fact{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.dev-fact b{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:4px}
.dev-fact span{font-size:13px;font-weight:600;word-break:break-word}
.dev-step{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:0 0 14px}
.dev-step h3{margin:0 0 8px;font-size:15px;display:flex;align-items:center;gap:8px}
.dev-step h3 i{font-style:normal;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:7px;background:var(--soft);color:var(--accent);font-size:12px;font-weight:800}
.dev-step p{margin:0 0 10px;font-size:13px;color:var(--muted)}
.dev-code{margin:10px 0;padding:12px 14px;background:#0f172a;color:#e2e8f0;border-radius:10px;font:12px/1.65 ui-monospace,Menlo,Consolas,monospace;overflow-x:auto;white-space:pre-wrap;word-break:break-word}
.dev-code .m{color:#93c5fd}
.dev-tablewrap{overflow-x:auto;margin:0 0 26px;background:var(--panel);border:1px solid var(--line);border-radius:14px}
.dev-table{width:100%;border-collapse:collapse;font-size:13px;min-width:640px}
.dev-table th{text-align:left;padding:10px 14px;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:var(--muted);border-bottom:1px solid var(--line);background:#f8fafc}
.dev-table td{padding:10px 14px;border-bottom:1px solid var(--line);vertical-align:top}
.dev-table tr:last-child td{border-bottom:0}
.dev-table code{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;background:#f1f5f9;padding:2px 5px;border-radius:4px;word-break:break-word}
.dev-table .path{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:var(--ink);word-break:break-word;min-width:210px}
.dev-method{display:inline-block;min-width:46px;text-align:center;font:700 10px/1.6 ui-monospace,Menlo,monospace;border-radius:5px;padding:2px 6px;margin-right:4px}
.dev-method.get{background:#eff6ff;color:#1d4ed8}
.dev-method.post{background:#f0fdf4;color:#15803d}
.dev-method.patch{background:#fffbeb;color:#b45309}
.dev-method.put{background:#f5f3ff;color:#6d28d9}
.dev-method.delete{background:#fef2f2;color:#b91c1c}
.dev-article h2{margin:0 0 12px;font-size:21px;letter-spacing:-.4px}
.dev-article h3{margin:18px 0 8px;font-size:15px}
.dev-article p{margin:0 0 12px;font-size:14px;color:var(--muted);max-width:820px}
.dev-article ul{margin:0 0 14px;padding-left:20px;font-size:13px;color:var(--muted)}
.dev-article li{margin-bottom:5px}
.dev-article li code,.dev-article p code{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;background:#f1f5f9;padding:2px 5px;border-radius:4px;color:var(--ink)}
.dev-sub{font-size:13px;font-weight:700;margin:22px 0 10px;color:var(--ink)}
.dev-footlinks{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}
@media (max-width:700px){.fp-top{padding:10px 16px;gap:8px}.fp-main{padding:20px 16px 36px}.fp-nav{margin-left:0;width:100%;gap:8px 12px;font-size:12px;justify-content:space-between}.fp-footer{padding:16px}}
`;

function shell({ lang, title, description, canonical, pathname, jsonLd, body }) {
  const ui = UI[lang];
  // Top-right menu mirrors the landing page: 功能 / 订阅 / 登录 / language / 先试用，无需注册.
  const other = lang === 'zh' ? 'en' : 'zh';
  const langTarget = '<a class="fp-lang" href="' + esc(pathname + '?lang=' + other) + '" hreflang="' + other
    + '" lang="' + (other === 'zh' ? 'zh-CN' : 'en') + '" title="' + esc(ui.langTitle) + '">' + esc(ui.langTarget) + '</a>';
  return '<!DOCTYPE html>\n<html lang="' + esc(ui.htmlLang) + '">\n<head>\n'
    + '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + esc(title) + '</title>\n'
    + '<meta name="description" content="' + esc(description) + '">\n'
    + (canonical ? '<link rel="canonical" href="' + esc(canonical) + '">\n' : '')
    + '<meta property="og:title" content="' + esc(title) + '">\n'
    + '<meta property="og:description" content="' + esc(description) + '">\n'
    + '<meta property="og:type" content="website">\n'
    + (canonical ? '<meta property="og:url" content="' + esc(canonical) + '">\n' : '')
    + '<meta name="twitter:card" content="summary">\n'
    + '<link rel="icon" href="/favicon.ico" sizes="any">\n'
    + '<link rel="icon" type="image/svg+xml" href="/assets/logo-icon.svg">\n'
    + '<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">\n'
    + '<style>' + CSS + '</style>\n'
    + (jsonLd ? '<script type="application/ld+json">' + JSON.stringify(jsonLd).replace(/</g, '\\u003c') + '</script>\n' : '')
    + '</head>\n<body>\n'
    + '<header class="fp-top">'
    + '<a class="fp-brand" href="/" aria-label="Nous Canvas"><img src="/assets/logo.svg" alt="Nous Canvas" width="124" height="32"></a>'
    + '<nav class="fp-nav">'
    + '<a href="/">' + esc(ui.navHome) + '</a>'
    + '<a href="/features">' + esc(ui.navFeatures) + '</a>'
    + '<a href="/#pricing">' + esc(ui.navPricing) + '</a>'
    + '<a href="/#login">' + esc(ui.navLogin) + '</a>'
    + langTarget
    + '<a class="fp-try" href="/try">' + esc(ui.navTry) + '</a>'
    + '</nav></header>\n'
    + '<main class="fp-main">' + body + '</main>\n'
    + '<footer class="fp-footer"><span>' + esc(ui.footerNote) + '</span>'
    + '<nav><a href="/">' + esc(ui.home) + '</a><a href="/features">' + esc(ui.allFeatures) + '</a>'
    + '<a href="/developer">' + esc(ui.navDeveloper) + '</a>'
    + '<a href="/#pricing">' + esc(ui.navPricing) + '</a><a href="/try">' + esc(ui.footTry) + '</a></nav></footer>\n'
    + '</body>\n</html>\n';
}

function renderFeaturePage(slug, lang, base) {
  const f = featureBySlug(slug);
  if (!f) return null;
  const ui = UI[lang];
  const t = (v) => esc(pick(v, lang));
  const pathname = '/features/' + f.slug;
  const canonical = (base || '') + pathname;
  const title = t(f.title) + ' — Nous Canvas';
  const description = t(f.summary);

  const featureCards = f.features.map((item, i) => '<div class="fp-card">'
    + '<span class="fp-num">' + (i + 1) + '</span>'
    + '<h3>' + t(item.title) + '</h3><p>' + t(item.text) + '</p></div>').join('');
  const scenarioCards = f.scenarios.map((item) => '<div class="fp-card">'
    + '<h3>' + t(item.title) + '</h3><p>' + t(item.text) + '</p></div>').join('');
  const advantageItems = f.advantages.map((item) => '<li><div>'
    + '<strong>' + t(item.title) + '</strong><span>' + t(item.text) + '</span></div></li>').join('');
  const otherLinks = FEATURES.filter((x) => x.slug !== f.slug).map((x) =>
    '<a href="/features/' + esc(x.slug) + '">' + esc(x.icon) + ' ' + esc(pick(x.title, lang)) + '</a>').join('');

  const body = '<nav class="fp-crumb" aria-label="breadcrumb">'
    + '<a href="/">' + esc(ui.home) + '</a><span>›</span>'
    + '<a href="/features">' + esc(ui.allFeatures) + '</a><span>›</span>'
    + '<span>' + t(f.title) + '</span></nav>'
    + '<section class="fp-hero">'
    + '<span class="fp-kicker">' + esc(f.icon) + ' ' + esc(ui.navFeatures) + '</span>'
    + '<h1>' + t(f.title) + '</h1>'
    + '<p class="fp-lead">' + t(f.summary) + '</p>'
    + '<p class="fp-intro">' + t(f.intro) + '</p>'
    + '<div class="fp-cta">'
    + '<a class="fp-btn primary" href="/try">' + esc(ui.ctaTry) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.ctaLogin) + '</a>'
    + (f.slug === 'api' ? '<a class="fp-btn" href="/developer">' + esc(ui.devDocs) + ' →</a>' : '')
    + '</div></section>'
    + '<figure class="fp-figure">' + f.illustration + '<figcaption>' + t(f.caption) + '</figcaption></figure>'
    + '<section class="fp-sec"><h2>' + esc(ui.featuresTitle) + '</h2><div class="fp-grid">' + featureCards + '</div></section>'
    + '<section class="fp-sec"><h2>' + esc(ui.scenariosTitle) + '</h2><div class="fp-grid">' + scenarioCards + '</div></section>'
    + '<section class="fp-sec"><h2>' + esc(ui.advantagesTitle) + '</h2><ul class="fp-list">' + advantageItems + '</ul></section>'
    + '<section class="fp-sec"><h2>' + esc(ui.otherFeatures) + '</h2><div class="fp-others">' + otherLinks
    + '<a href="/features">' + esc(ui.allFeatures) + ' →</a></div></section>'
    + '<section class="fp-band"><h2>' + esc(ui.ctaTitle) + '</h2><p>' + esc(ui.ctaText) + '</p>'
    + '<div class="fp-cta"><a class="fp-btn primary" href="/try">' + esc(ui.ctaTry) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.ctaLogin) + '</a></div></section>';

  const url = canonical || pathname;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebPage', name: title, description, inLanguage: ui.htmlLang, url },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: ui.home, item: (base || '') + '/' },
          { '@type': 'ListItem', position: 2, name: ui.allFeatures, item: (base || '') + '/features' },
          { '@type': 'ListItem', position: 3, name: pick(f.title, lang), item: url }
        ]
      }
    ]
  };

  return shell({ lang, title, description, canonical, pathname, jsonLd, body });
}

function renderFeaturesIndex(lang, base) {
  const ui = UI[lang];
  const pathname = '/features';
  const canonical = (base || '') + pathname;
  const heading = lang === 'zh' ? '功能总览' : 'Features overview';
  const cards = FEATURES.map((f) => '<a class="fp-linkcard" href="/features/' + esc(f.slug) + '">'
    + '<span class="fp-icon">' + esc(f.icon) + '</span>'
    + '<h2>' + esc(pick(f.title, lang)) + '</h2>'
    + '<p>' + esc(pick(f.summary, lang)) + '</p>'
    + '<span class="fp-more">' + esc(ui.learnMore) + ' →</span></a>').join('');
  const body = '<nav class="fp-crumb" aria-label="breadcrumb"><a href="/">' + esc(ui.home)
    + '</a><span>›</span><span>' + esc(ui.allFeatures) + '</span></nav>'
    + '<section class="fp-hero"><span class="fp-kicker">Nous Canvas</span><h1>' + esc(heading) + '</h1>'
    + '<p class="fp-lead">' + esc(ui.indexLead) + '</p>'
    + '<div class="fp-cta"><a class="fp-btn primary" href="/try">' + esc(ui.ctaTry) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.ctaLogin) + '</a></div></section>'
    + '<div class="fp-grid index">' + cards + '</div>'
    + '<section class="fp-band" style="margin-top:32px"><h2>' + esc(ui.ctaTitle) + '</h2>'
    + '<p>' + esc(ui.ctaText) + '</p><div class="fp-cta">'
    + '<a class="fp-btn primary" href="/try">' + esc(ui.ctaTry) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.ctaLogin) + '</a></div></section>';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: ui.indexTitle,
    description: ui.indexLead,
    inLanguage: ui.htmlLang,
    url: canonical || pathname,
    hasPart: FEATURES.map((f) => ({
      '@type': 'WebPage',
      name: pick(f.title, lang),
      url: (base || '') + '/features/' + f.slug
    }))
  };
  return shell({ lang, title: ui.indexTitle, description: ui.indexLead, canonical, pathname, jsonLd, body });
}

function renderFeatureNotFound(lang, base) {
  const ui = UI[lang];
  const body = '<section class="fp-hero"><span class="fp-kicker">404</span>'
    + '<h1>' + esc(ui.notFoundText) + '</h1>'
    + '<div class="fp-cta"><a class="fp-btn primary" href="/features">' + esc(ui.notFoundBack) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.home) + '</a></div></section>';
  return shell({ lang, title: ui.notFoundTitle, description: ui.notFoundText, canonical: '', pathname: '/features', jsonLd: null, body });
}

export { renderFeaturePage, renderFeaturesIndex, renderFeatureNotFound, shell as renderPublicShell, esc as escapeHtml };
