/**
 * The blog's stylesheet.
 *
 * Every colour, radius and font is a --blog-* variable with a neutral
 * fallback. A host maps them to its own design tokens once (see the host's
 * blog.wiring.ts) and the blog takes the site's look without any of this
 * file changing. Class names are all prefixed `blog-` so they cannot collide
 * with the host's own.
 *
 * The tokens: ink = headings; body = paragraphs; muted = small meta text
 * (keep it at 4.5:1 or more on surface and soft); line = borders; accent =
 * fills (buttons, the reading bar); accent-ink = accent-coloured TEXT and
 * links, so it must read on a light background (it is not "text on accent");
 * accent-soft = a pale accent wash; surface = cards; soft = quiet panels.
 */
export const BLOG_CSS = `
.blog{
  --b-ink:var(--blog-ink,#111318);
  --b-body:var(--blog-body,#3d424d);
  --b-muted:var(--blog-muted,#676b77); /* 4.7:1 on #f3f1ec, 5.3:1 on white */
  --b-line:var(--blog-line,rgba(17,19,24,.1));
  --b-accent:var(--blog-accent,#ef5a24);
  --b-accent-ink:var(--blog-accent-ink,#c2410c); /* accent-coloured text, not text on the accent */
  --b-accent-soft:var(--blog-accent-soft,rgba(239,90,36,.1));
  --b-surface:var(--blog-surface,#fff);
  --b-soft:var(--blog-soft,#f4f3ef);
  --b-radius:var(--blog-radius,22px);
  --b-mono:var(--blog-mono,ui-monospace,SFMono-Regular,Menlo,monospace);
  --b-max:var(--blog-max,1180px);
  color:var(--b-ink)
}
/* The layout's widths assume border-box; not every host sets it globally. */
.blog,.blog *,.blog *::before,.blog *::after{box-sizing:border-box}
.blog-wrap{width:100%;max-width:var(--b-max);margin:0 auto;padding:0 24px}
.blog-label{display:inline-block;font:500 12px/1 var(--b-mono);text-transform:uppercase;letter-spacing:.08em;color:var(--b-accent-ink);text-decoration:none}
.blog-hero{position:relative;padding:72px 0 40px;isolation:isolate;overflow:hidden}
.blog-hero::before{content:"";position:absolute;left:50%;top:-340px;width:980px;height:620px;margin-left:-490px;z-index:-1;border-radius:50%;background:radial-gradient(closest-side,var(--b-accent-soft),transparent)}
.blog-hero.post{padding-bottom:32px}
.blog-h1{margin:18px 0 0;max-width:900px;font-size:clamp(36px,5.4vw,64px);font-weight:600;letter-spacing:-.04em;line-height:1.04;color:var(--b-ink)}
.blog-lede{margin:20px 0 0;max-width:720px;font-size:clamp(18px,1.6vw,20px);line-height:1.55;color:var(--b-body)}
.blog-hero-location{margin:14px 0 0;font-size:16px;color:var(--b-muted)}
.blog-hero-avatar{margin-top:24px}
.blog-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;margin:22px 0 0;font-size:14px;color:var(--b-muted)}
.blog-meta>*+*::before{content:"·";margin-right:16px;color:var(--b-line)}
.blog-byline{display:inline-flex;align-items:center;gap:10px;color:var(--b-ink);font-weight:500;text-decoration:none}
.blog-byline:hover{color:var(--b-accent-ink)}
.blog-avatar{display:inline-grid;place-items:center;flex:none;border-radius:50%;object-fit:cover;background:var(--b-accent-soft);color:var(--b-accent-ink);font-weight:600}
.blog-avatar.sm{width:32px;height:32px;font-size:12px}
.blog-avatar.lg{width:64px;height:64px;font-size:20px}
.blog-cats{display:flex;flex-wrap:wrap;gap:8px;margin-top:32px}
.blog-cats a{padding:9px 16px;border-radius:999px;background:var(--b-surface);box-shadow:0 0 0 1px var(--b-line);font-size:14px;color:var(--b-body);text-decoration:none;transition:box-shadow .2s,color .2s}
.blog-cats a:hover{color:var(--b-ink);box-shadow:0 0 0 1px var(--b-accent)}
.blog-cats a[aria-current]{background:var(--b-ink);color:var(--b-surface);box-shadow:none}
.blog-list{padding:16px 0 110px}
.blog-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:28px 24px}
.blog-card{display:flex;flex-direction:column;min-width:0}
.blog-card-media{display:block;aspect-ratio:16/9;overflow:hidden;border-radius:var(--b-radius);background:var(--b-soft);box-shadow:0 0 0 1px var(--b-line)}
.blog-card-media.empty{display:grid;place-items:end start;padding:22px;background:radial-gradient(120% 90% at 100% 0%,var(--b-accent-soft),transparent 60%),var(--b-soft)}
.blog-card-ph{font-size:clamp(22px,2.4vw,30px);font-weight:600;letter-spacing:-.03em;line-height:1.05;color:var(--b-accent-ink);opacity:.55}
.blog-card.featured .blog-card-ph{font-size:clamp(34px,4vw,54px)}
.blog-card-media img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .6s cubic-bezier(.2,.7,.2,1)}
.blog-card:hover .blog-card-media img{transform:scale(1.03)}
.blog-card-body{display:flex;flex-direction:column;gap:10px;padding:18px 4px 0}
.blog-kicker{font:500 11.5px/1 var(--b-mono);text-transform:uppercase;letter-spacing:.08em;color:var(--b-accent-ink);text-decoration:none}
.blog-card-title{margin:0;font-size:21px;font-weight:600;letter-spacing:-.02em;line-height:1.25}
.blog-card-title a{color:var(--b-ink);text-decoration:none}
.blog-card-title a:hover{color:var(--b-accent-ink)}
.blog-card-excerpt{margin:0;font-size:15.5px;line-height:1.55;color:var(--b-body);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.blog-card .blog-meta{margin-top:4px;font-size:13px}
.blog-card.featured{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:40px;align-items:center;margin-bottom:56px}
.blog-card.featured .blog-card-media{aspect-ratio:16/10}
.blog-card.featured .blog-card-title{font-size:clamp(26px,2.6vw,36px);letter-spacing:-.03em;line-height:1.12}
.blog-card.featured .blog-card-excerpt{font-size:17px;-webkit-line-clamp:4}
.blog-empty{padding:48px 0;font-size:17px;color:var(--b-muted)}
.blog-pages{display:flex;justify-content:space-between;align-items:center;margin-top:56px;padding-top:24px;border-top:1px solid var(--b-line);font-size:15px}
.blog-pages a{color:var(--b-ink);font-weight:500;text-decoration:none}
.blog-pages a:hover{color:var(--b-accent-ink)}
.blog-pages-n{color:var(--b-muted);font:500 12.5px var(--b-mono);text-transform:uppercase;letter-spacing:.06em}
.blog-crumbs ol{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 22px;padding:0;list-style:none;font-size:13.5px;color:var(--b-muted)}
.blog-crumbs li+li::before{content:"/";margin-right:6px;color:var(--b-line)}
.blog-crumbs a{color:var(--b-muted);text-decoration:none}
.blog-crumbs a:hover{color:var(--b-ink)}
.blog-cover{margin:0 0 8px}
.blog-cover img{display:block;width:100%;height:auto;max-height:620px;object-fit:cover;border-radius:calc(var(--b-radius) + 6px);box-shadow:0 0 0 1px var(--b-line)}
.blog-body{padding:40px 0 72px}
.blog-body .blog-wrap{display:grid;grid-template-columns:minmax(0,760px);justify-content:center}
.blog-body.with-toc .blog-wrap{grid-template-columns:220px minmax(0,760px);gap:64px;justify-content:center;align-items:start}
.blog-toc{position:sticky;top:110px;padding-top:18px;border-top:1px solid var(--b-line)}
.blog-toc ol{display:grid;gap:2px;margin:14px 0 0;padding:0;list-style:none}
.blog-toc a{display:block;padding:7px 10px;margin-left:-10px;border-radius:10px;font-size:14px;line-height:1.4;color:var(--b-body);text-decoration:none}
.blog-toc a:hover{background:var(--b-soft);color:var(--b-ink)}
.blog-prose{font-size:18px;line-height:1.75;color:var(--b-body)}
.blog-prose>*:first-child{margin-top:0}
.blog-prose p,.blog-prose ul,.blog-prose ol,.blog-prose blockquote,.blog-prose figure,.blog-prose pre,.blog-prose .blog-table,.blog-prose .blog-embed{margin:0 0 22px}
.blog-prose h2{margin:52px 0 16px;font-size:clamp(25px,2.4vw,31px);font-weight:600;letter-spacing:-.025em;line-height:1.2;color:var(--b-ink);scroll-margin-top:110px}
.blog-prose h3{margin:36px 0 12px;font-size:22px;font-weight:600;letter-spacing:-.015em;line-height:1.3;color:var(--b-ink)}
.blog-prose h4{margin:28px 0 10px;font-size:18px;font-weight:600;color:var(--b-ink)}
.blog-prose strong,.blog-prose b{color:var(--b-ink);font-weight:600}
/* Only plain links: a classed link (a host button in a CTA block) keeps its own look. */
.blog-prose a:not([class]){color:var(--b-accent-ink);text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
.blog-prose a:not([class]):hover{text-decoration-thickness:2px}
/* Hosts often reset list-style globally; posts need their markers back. */
.blog-prose ul,.blog-prose ol{padding-left:1.4em}
.blog-prose ul{list-style:disc}
.blog-prose ol{list-style:decimal}
.blog-prose ul ul{list-style:circle}
.blog-prose li{margin:6px 0;padding-left:4px}
.blog-prose ul li::marker{color:var(--b-accent)}
.blog-prose blockquote{padding:4px 0 4px 22px;border-left:3px solid var(--b-accent);font-size:20px;line-height:1.6;color:var(--b-ink)}
.blog-prose hr{height:1px;margin:44px 0;border:0;background:var(--b-line)}
.blog-prose img{display:block;max-width:100%;height:auto;border-radius:16px}
.blog-prose figcaption{margin-top:10px;font-size:14px;color:var(--b-muted);text-align:center}
.blog-prose code{padding:2px 6px;border-radius:6px;background:var(--b-soft);font:500 .88em var(--b-mono);color:var(--b-ink)}
.blog-prose pre{padding:18px 20px;overflow-x:auto;border-radius:14px;background:var(--b-ink);color:#f4f4f5;font-size:14.5px;line-height:1.6}
.blog-prose pre code{padding:0;background:none;color:inherit}
.blog-prose mark{background:var(--b-accent-soft);color:var(--b-ink);padding:0 3px;border-radius:3px}
.blog-table{overflow-x:auto;border-radius:14px;box-shadow:0 0 0 1px var(--b-line)}
.blog-table table{width:100%;border-collapse:collapse;font-size:15.5px;line-height:1.5}
.blog-table th,.blog-table td{padding:12px 16px;text-align:left;vertical-align:top;border-bottom:1px solid var(--b-line)}
.blog-table th{background:var(--b-soft);color:var(--b-ink);font-weight:600}
.blog-table tr:last-child td{border-bottom:0}
.blog-embed{position:relative;aspect-ratio:16/9;overflow:hidden;border-radius:16px;background:#000}
.blog-embed iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.blog-yt a{position:absolute;inset:0;display:block}
.blog-yt img{width:100%;height:100%;object-fit:cover;opacity:.92;transition:opacity .2s}
.blog-yt a:hover img,.blog-yt a:focus-visible img{opacity:1}
.blog-yt-btn{position:absolute;left:50%;top:50%;width:72px;height:50px;margin:-25px 0 0 -36px;border-radius:14px;background:rgba(15,15,15,.82);transition:background .2s}
.blog-yt-btn::after{content:"";position:absolute;left:29px;top:15px;border-style:solid;border-width:10px 0 10px 18px;border-color:transparent transparent transparent #fff}
.blog-yt a:hover .blog-yt-btn,.blog-yt a:focus-visible .blog-yt-btn{background:#f00}
.blog-cta-inline{margin:36px 0;padding:28px;border-radius:var(--b-radius);background:var(--b-soft);box-shadow:0 0 0 1px var(--b-line)}
.blog-faq{margin-top:56px}
.blog-faq h2{margin:0 0 18px;font-size:clamp(24px,2.3vw,30px);font-weight:600;letter-spacing:-.025em;color:var(--b-ink)}
.blog-faq details{border-top:1px solid var(--b-line)}
.blog-faq details:last-child{border-bottom:1px solid var(--b-line)}
.blog-faq summary{display:flex;justify-content:space-between;gap:16px;padding:18px 0;cursor:pointer;font-size:17px;font-weight:600;color:var(--b-ink);list-style:none}
.blog-faq summary::-webkit-details-marker{display:none}
.blog-faq summary::after{content:"+";flex:none;font-weight:400;color:var(--b-accent);transition:transform .2s}
.blog-faq details[open] summary::after{transform:rotate(45deg)}
.blog-faq details p{margin:0 0 20px;font-size:16.5px;line-height:1.65;color:var(--b-body)}
.blog-tags{display:flex;flex-wrap:wrap;gap:8px;margin:40px 0 0;padding:0;list-style:none}
.blog-tags a{display:inline-block;padding:6px 12px;border-radius:999px;background:var(--b-soft);font-size:13.5px;color:var(--b-body);text-decoration:none}
.blog-tags a:hover{color:var(--b-ink);background:var(--b-accent-soft)}
.blog-author{display:flex;gap:20px;align-items:flex-start;margin-top:40px;padding:26px;border-radius:var(--b-radius);background:var(--b-surface);box-shadow:0 0 0 1px var(--b-line),0 24px 48px -36px rgba(17,19,24,.3)}
.blog-author>div{display:flex;flex-direction:column;gap:4px}
.blog-author-name{margin-top:6px;font-size:18px;font-weight:600;color:var(--b-ink);text-decoration:none}
.blog-author-name:hover{color:var(--b-accent-ink)}
.blog-author-role,.blog-author-location{font-size:14px;color:var(--b-muted)}
.blog-author p{margin:8px 0 0;font-size:15.5px;line-height:1.6;color:var(--b-body)}
.blog-footer-cta{padding:0 0 72px}
.blog-related{padding:72px 0 110px;background:var(--b-soft)}
.blog-related h2{margin:0 0 28px;font-size:clamp(26px,2.6vw,34px);font-weight:600;letter-spacing:-.03em;color:var(--b-ink)}
.blog-preview-bar{position:sticky;top:0;z-index:50;padding:10px 24px;background:#fef3c7;color:#78350f;font-size:14px;font-weight:500;text-align:center;box-shadow:0 1px 0 rgba(120,53,15,.2)}
@media(max-width:1000px){
  .blog-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .blog-body.with-toc .blog-wrap{grid-template-columns:minmax(0,760px);gap:28px}
  .blog-toc{position:static}
}
@media(max-width:720px){
  .blog-hero{padding:44px 0 28px}
  .blog-grid{grid-template-columns:1fr}
  .blog-card.featured{grid-template-columns:1fr;gap:0;margin-bottom:40px}
  .blog-prose{font-size:17px}
  .blog-author{flex-direction:column;padding:22px}
  .blog-list{padding-bottom:80px}
  .blog-related{padding:56px 0 80px}
}
`;
