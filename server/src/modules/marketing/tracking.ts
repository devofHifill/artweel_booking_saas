import { escapeHtml } from './render';
import { readSiteFile, type SiteFileProblem } from './site-files';

/**
 * Tracking and verification: the analytics IDs, the Search Console tag and
 * the three custom code boxes, as settings an administrator edits in the
 * dashboard instead of a developer editing a template.
 *
 * Stored as JSON in `site_files` under the key TRACKING, which is why there
 * is no table here: that row already carries history, rollback, a "nobody has
 * saved this" default and an audit entry per save (see site-files.ts). The
 * settings are not a file anyone fetches, but they want exactly those four
 * things, and reusing the row was far less code than a second mechanism.
 *
 * Read SYNCHRONOUSLY at render time through `trackingSnapshot()`, because the
 * blog's layout hook is synchronous and the marketing pages render a dozen
 * times a second. The cache is primed at boot (server.ts), refreshed the
 * moment somebody saves, and re-read lazily once a minute so a second API
 * process picks up a change without a restart. Same shape as the PLANS cache
 * in modules/billing/plan.ts, and the same reasoning.
 */

export interface TrackingSettings {
  /** Google Analytics 4 measurement ID: G-XXXXXXXXXX. */
  ga4Id: string;
  ga4Enabled: boolean;
  /**
   * GA4 is configured as a tag INSIDE the Tag Manager container, so gtag.js
   * must not also be loaded here. This is the answer to "avoid counting
   * visits twice if GA4 is also installed through Tag Manager": the ID stays
   * recorded, and only the container loads.
   */
  ga4ViaGtm: boolean;
  /** Google Tag Manager container ID: GTM-XXXXXXX. */
  gtmId: string;
  gtmEnabled: boolean;
  /** The Search Console ownership token, not the whole <meta> element. */
  gscTag: string;
  gscEnabled: boolean;
  /**
   * 'OFF': the tags load for every visitor, which is what a US-only site
   * normally does. 'REQUIRED': nothing loads until the visitor accepts, and a
   * banner asks. See `consentJs` for what each one emits.
   */
  consent: 'OFF' | 'REQUIRED';
  /** Raw HTML, injected into <head> as typed. Platform admins only. */
  headHtml: string;
  /** Raw HTML, injected right after <body>. Platform admins only. */
  bodyStartHtml: string;
  /** Raw HTML, injected right before </body>. Platform admins only. */
  bodyEndHtml: string;
  /**
   * Hosts the custom code is allowed to load from. The site sends a
   * Content-Security-Policy, so a pasted snippet pointing at another domain
   * is blocked until its host is listed here — silently, in the console only,
   * which is a miserable thing to debug without being told.
   */
  extraDomains: string[];
}

/**
 * Google Search Console ownership token for bookaihub.com (from the SEO team,
 * 2026-11-30). It lived in landing.ts as a constant until this file existed.
 *
 * It is the DEFAULT, not a fallback applied on top of saved settings: a fresh
 * database and a never-edited one serve exactly the tag they served before,
 * and an administrator who deliberately clears the field really clears it.
 * Public by design — it loads nothing and tracks no one. Removing it
 * un-verifies the property in Search Console.
 */
export const GOOGLE_SITE_VERIFICATION = 'u5s5jwdFQeDw6atOWF86H8oYE5OwG9qf0XiAaKqu2QM';

export const DEFAULT_TRACKING: TrackingSettings = {
  ga4Id: '',
  ga4Enabled: false,
  ga4ViaGtm: false,
  gtmId: '',
  gtmEnabled: false,
  gscTag: GOOGLE_SITE_VERIFICATION,
  gscEnabled: true,
  consent: 'OFF',
  headHtml: '',
  bodyStartHtml: '',
  bodyEndHtml: '',
  extraDomains: [],
};

/** Per code box. A tag snippet is a few hundred bytes; this is a paste guard. */
export const MAX_CODE_BYTES = 8 * 1024;
export const MAX_DOMAINS = 20;

export const GA4_PATTERN = /^G-[A-Z0-9]{4,20}$/;
export const GTM_PATTERN = /^GTM-[A-Z0-9]{4,12}$/;
/** The token Search Console issues: 43 base64url characters today. */
export const GSC_PATTERN = /^[A-Za-z0-9_-]{20,120}$/;
const DOMAIN_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function defaultTrackingJson(): string {
  return JSON.stringify(DEFAULT_TRACKING, null, 2);
}

// --- Reading ---------------------------------------------------------------

const str = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

/**
 * Settings out of stored text, and never a throw.
 *
 * A field that is missing or the wrong type falls back to its default, so a
 * row written by an older version of this file — or edited straight in the
 * database — still renders a page rather than a 500.
 */
export function parseTracking(content: string): TrackingSettings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  // Text that is not an object at all is treated as no settings rather than
  // as empty ones, so a row that somehow holds nonsense still serves the
  // built-in verification tag instead of quietly serving none.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_TRACKING };
  const raw = parsed as Record<string, unknown>;

  const domains = Array.isArray(raw.extraDomains)
    ? raw.extraDomains.filter((d): d is string => typeof d === 'string').slice(0, MAX_DOMAINS)
    : [];

  return {
    ga4Id: str(raw.ga4Id, ''),
    ga4Enabled: bool(raw.ga4Enabled, false),
    ga4ViaGtm: bool(raw.ga4ViaGtm, false),
    gtmId: str(raw.gtmId, ''),
    gtmEnabled: bool(raw.gtmEnabled, false),
    gscTag: str(raw.gscTag, ''),
    gscEnabled: bool(raw.gscEnabled, false),
    consent: raw.consent === 'REQUIRED' ? 'REQUIRED' : 'OFF',
    headHtml: str(raw.headHtml, ''),
    bodyStartHtml: str(raw.bodyStartHtml, ''),
    bodyEndHtml: str(raw.bodyEndHtml, ''),
    extraDomains: domains,
  };
}

/**
 * What a paste becomes before it is checked.
 *
 * The two Google IDs are uppercase alphanumeric by definition, and the
 * Search Console field is where somebody will paste the whole <meta> element
 * Google showed them, because that is what Google showed them.
 */
export function normalizeTracking(input: TrackingSettings): TrackingSettings {
  const meta = /<meta[^>]*content\s*=\s*["']([^"']+)["']/i.exec(input.gscTag.trim());

  return {
    ...input,
    ga4Id: input.ga4Id.trim().toUpperCase(),
    gtmId: input.gtmId.trim().toUpperCase(),
    gscTag: (meta?.[1] ?? input.gscTag).trim(),
    extraDomains: [
      ...new Set(
        input.extraDomains
          .map((d) =>
            d
              .trim()
              .toLowerCase()
              .replace(/^https?:\/\//, '')
              .replace(/\/.*$/, ''),
          )
          .filter(Boolean),
      ),
    ].slice(0, MAX_DOMAINS),
  };
}

// --- Checking --------------------------------------------------------------

export interface TrackingCheck {
  problems: SiteFileProblem[];
  /** GA4 loaded directly AND a container that may hold its own GA4 tag. */
  countsTwice: boolean;
}

const problem = (message: string, severity: 'error' | 'warning'): SiteFileProblem => ({
  line: 0,
  text: '',
  message,
  severity,
});

export function checkTracking(s: TrackingSettings): TrackingCheck {
  const problems: SiteFileProblem[] = [];

  if (s.ga4Enabled && !GA4_PATTERN.test(s.ga4Id)) {
    problems.push(problem('A GA4 measurement ID looks like G-AB12CD34EF.', 'error'));
  }
  if (s.gtmEnabled && !GTM_PATTERN.test(s.gtmId)) {
    problems.push(problem('A Tag Manager container ID looks like GTM-AB12CD3.', 'error'));
  }
  if (s.gscEnabled && !GSC_PATTERN.test(s.gscTag)) {
    problems.push(
      problem('A Search Console token is a long string of letters, digits, - and _ — not the whole meta tag.', 'error'),
    );
  }
  if (s.ga4ViaGtm && !s.gtmEnabled) {
    problems.push(
      problem('GA4 is set to load through Tag Manager, but Tag Manager is off, so nothing would load.', 'error'),
    );
  }
  for (const domain of s.extraDomains) {
    if (!DOMAIN_PATTERN.test(domain)) problems.push(problem(`"${domain}" is not a domain name.`, 'error'));
  }
  for (const [label, html] of [
    ['Head code', s.headHtml],
    ['Body start code', s.bodyStartHtml],
    ['Body end code', s.bodyEndHtml],
  ] as const) {
    if (html.length > MAX_CODE_BYTES) {
      problems.push(problem(`${label} is over ${Math.floor(MAX_CODE_BYTES / 1024)} KB.`, 'error'));
      continue;
    }
    // Everything below is a mistake, not a rule: this HTML goes out as typed
    // and there is no safe way to "fix" it for them.
    const opens = (html.match(/<script\b/gi) ?? []).length;
    const closes = (html.match(/<\/script\s*>/gi) ?? []).length;
    if (opens > closes) problems.push(problem(`${label} has a <script> that is never closed.`, 'warning'));
    if (/<\/?(?:html|head|body)\b/i.test(html)) {
      problems.push(problem(`${label} contains <html>, <head> or <body>, which browsers will drop.`, 'warning'));
    }
    const host = /https?:\/\/([a-z0-9.-]+)/i.exec(html);
    if (host && !s.extraDomains.some((d) => hostMatches(host[1]!.toLowerCase(), d))) {
      problems.push(
        problem(
          `${label} loads from ${host[1]}. Add that domain below, or the site's security policy will block it.`,
          'warning',
        ),
      );
    }
    if (/googletagmanager\.com|gtag\(/i.test(html) && (s.ga4Enabled || s.gtmEnabled)) {
      problems.push(problem(`${label} looks like a Google tag, which the switches above already load.`, 'warning'));
    }
  }

  const countsTwice = s.ga4Enabled && !s.ga4ViaGtm && s.gtmEnabled;
  if (countsTwice) {
    problems.push(
      problem(
        'GA4 loads directly AND Tag Manager loads. If the container holds a GA4 tag for the same property, every visit is counted twice.',
        'warning',
      ),
    );
  }
  if (s.consent === 'REQUIRED') {
    if (!s.ga4Enabled && !s.gtmEnabled && !s.headHtml && !s.bodyStartHtml && !s.bodyEndHtml) {
      problems.push(problem('Consent is required, but there is nothing to ask about yet.', 'warning'));
    }
    // Only the switches above are held back. Custom code is opaque HTML: it
    // cannot be paused and resumed, and pretending otherwise would be worse
    // than saying so, because somebody would rely on it.
    if (s.headHtml || s.bodyStartHtml || s.bodyEndHtml) {
      problems.push(
        problem('Custom code is not held back by consent — it loads for everyone. Only the switches above wait.', 'warning'),
      );
    }
  }

  return { problems, countsTwice };
}

function hostMatches(host: string, allowed: string): boolean {
  if (allowed.startsWith('*.')) {
    const root = allowed.slice(2);
    return host === root || host.endsWith(`.${root}`);
  }
  return host === allowed;
}

/**
 * True when saving `next` would stop serving a verification tag that `before`
 * was serving — switched off, cleared, or replaced with a different token.
 *
 * Its own function because it is the one change here that silently breaks
 * something outside this system: Search Console re-checks the tag on its own
 * schedule, finds it gone, and un-verifies the property weeks later.
 */
export function verificationLost(before: TrackingSettings, next: TrackingSettings): boolean {
  if (!before.gscEnabled || !before.gscTag) return false;
  return !next.gscEnabled || next.gscTag !== before.gscTag;
}

// --- The cache -------------------------------------------------------------

let cached: TrackingSettings = { ...DEFAULT_TRACKING };
let cachedAt = 0;
let refreshing = false;
const TTL_MS = 60_000;

/** Re-read the row. Called at boot, after every save, and once a minute. */
export async function refreshTracking(): Promise<void> {
  try {
    const { content } = await readSiteFile('TRACKING');
    cached = parseTracking(content);
    cachedAt = Date.now();
  } catch (err) {
    const { logger } = await import('../../lib/logger');
    logger.error({ err }, 'Could not read the tracking settings; keeping the ones in memory');
  }
}

/**
 * The settings, synchronously.
 *
 * Before the first read completes this returns the defaults — the Search
 * Console tag and nothing else, which is what the site served for its whole
 * life before this file — so a page rendered during boot is never wrong in a
 * way that matters.
 */
export function trackingSnapshot(): TrackingSettings {
  if (!refreshing && Date.now() - cachedAt > TTL_MS) {
    refreshing = true;
    void refreshTracking().finally(() => {
      refreshing = false;
    });
  }
  return cached;
}

/** For tests: set the cache without a database. */
export function setTrackingForTests(settings: Partial<TrackingSettings>): void {
  cached = { ...DEFAULT_TRACKING, ...settings };
  cachedAt = Date.now();
}

// --- Rendering -------------------------------------------------------------

export interface TrackingTags {
  /** For <head>. */
  head: string;
  /** Immediately after <body>. */
  bodyStart: string;
  /** Immediately before </body>. */
  bodyEnd: string;
}

const EMPTY: TrackingTags = { head: '', bodyStart: '', bodyEnd: '' };

const js = (value: string) => JSON.stringify(value);

/**
 * The tags for a public page.
 *
 * `on: false` renders nothing at all, and is what a draft preview passes:
 * a page nobody but its author can see has no business in anyone's analytics,
 * and the verification tag on a noindex preview means nothing.
 *
 * Reads the cache rather than taking settings as an argument so that the five
 * page shells in landing.ts, and the blog's layout hook, all stay synchronous.
 */
export function siteTracking(on = true): TrackingTags {
  if (!on) return EMPTY;
  const s = trackingSnapshot();

  // Re-checked here, not trusted from the row: these go inside a <script>,
  // and a row edited straight in the database must not be able to put
  // anything but an ID there.
  const ga4 = s.ga4Enabled && !s.ga4ViaGtm && GA4_PATTERN.test(s.ga4Id) ? s.ga4Id : '';
  const gtm = s.gtmEnabled && GTM_PATTERN.test(s.gtmId) ? s.gtmId : '';
  const gate = s.consent === 'REQUIRED';

  const verification =
    s.gscEnabled && GSC_PATTERN.test(s.gscTag)
      ? `<meta name="google-site-verification" content="${escapeHtml(s.gscTag)}">`
      : '';

  const loader = ga4 || gtm ? `<script>${loaderJs(ga4, gtm, gate)}</script>` : '';

  return {
    head: verification + loader + s.headHtml,
    // Tag Manager's no-JavaScript fallback. Left out when consent is
    // required: without JavaScript there is no way to ask, so the honest
    // answer is to load nothing.
    bodyStart:
      (gtm && !gate
        ? `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${escapeHtml(gtm)}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`
        : '') + s.bodyStartHtml,
    bodyEnd: s.bodyEndHtml + (gate && (ga4 || gtm) ? consentBanner() : ''),
  };
}

/**
 * Loads gtag.js and/or the Tag Manager container, after consent when consent
 * is required.
 *
 * Consent is implemented as "load nothing", not as Google's cookieless
 * pings: a visitor who has not answered sends no request to Google at all.
 * Consent Mode v2 signals are still set, because a tag inside a Tag Manager
 * container reads them once the container does load.
 */
function loaderJs(ga4: string, gtm: string, gate: boolean): string {
  const start = [
    '(function(w,d){',
    'var dl=w.dataLayer=w.dataLayer||[];',
    'function gtag(){dl.push(arguments)}',
    'w.gtag=w.gtag||gtag;',
    'function add(src){var s=d.createElement("script");s.async=true;s.src=src;d.head.appendChild(s)}',
    'function load(){',
    'gtag("js",new Date());',
    ga4 ? `gtag("config",${js(ga4)});add("https://www.googletagmanager.com/gtag/js?id="+encodeURIComponent(${js(ga4)}));` : '',
    gtm
      ? `dl.push({"gtm.start":new Date().getTime(),event:"gtm.js"});add("https://www.googletagmanager.com/gtm.js?id="+encodeURIComponent(${js(gtm)}));`
      : '',
    '}',
  ].join('');

  if (!gate) return `${start}load()})(window,document);`;

  return `${start}${[
    'var SIGNALS=["ad_storage","ad_user_data","ad_personalization","analytics_storage"];',
    'function set(v){var o={};for(var i=0;i<SIGNALS.length;i++)o[SIGNALS[i]]=v;gtag("consent",v==="granted"?"update":"default",o)}',
    'set("denied");',
    'var m=/(?:^|;\\s*)site_consent=(granted|denied)/.exec(d.cookie);',
    'var choice=m?m[1]:"";',
    // Global Privacy Control is a browser-sent refusal. Treating it as one
    // means those visitors are never asked and never tracked.
    'if(!choice&&w.navigator&&w.navigator.globalPrivacyControl===true)choice="denied";',
    'if(choice==="granted"){set("granted");load()}',
    'w.__siteConsent={pending:!choice,choose:function(ok){',
    'd.cookie="site_consent="+(ok?"granted":"denied")+";path=/;max-age=15552000;samesite=lax"+(w.location.protocol==="https:"?";secure":"");',
    'if(ok){set("granted");load()}',
    '}};',
  ].join('')}})(window,document);`;
}

/**
 * Asks, once, and remembers for 180 days.
 *
 * Rendered hidden and shown by script, so a page without JavaScript never
 * shows a banner whose buttons could not work. The first-party page counter
 * (marketing/analytics.ts) is not gated by any of this: it sets no cookie and
 * identifies nobody, which is why this site had no banner until now.
 */
function consentBanner(): string {
  return `<div id="siteConsent" class="site-consent" role="dialog" aria-label="Cookies" hidden>
<p>We'd like to use analytics cookies to see which pages are useful. No advertising, and nothing until you say yes.</p>
<div class="site-consent-btns"><button type="button" data-consent="no">Decline</button><button type="button" data-consent="yes" class="site-consent-yes">Accept</button></div>
</div>
<style>.site-consent{position:fixed;left:16px;right:16px;bottom:16px;z-index:300;max-width:620px;margin:0 auto;display:flex;gap:18px;align-items:center;flex-wrap:wrap;justify-content:space-between;padding:16px 18px;border:1px solid var(--line-2,rgba(14,15,18,.14));border-radius:14px;background:var(--paper,#faf9f6);color:var(--ink,#0e0f12);box-shadow:0 18px 50px rgba(14,15,18,.18);font:400 14px/1.5 var(--sans,system-ui)}
.site-consent p{margin:0;flex:1 1 280px;color:var(--body,#5d6170)}
.site-consent-btns{display:flex;gap:8px}
.site-consent button{padding:9px 16px;border-radius:999px;border:1px solid var(--line-2,rgba(14,15,18,.14));background:transparent;color:inherit;cursor:pointer;font-weight:500}
.site-consent button.site-consent-yes{border-color:transparent;background:var(--ink,#0e0f12);color:#fff}</style>
<script>(function(){var b=document.getElementById("siteConsent"),c=window.__siteConsent;if(!b||!c||!c.pending)return;b.hidden=false;b.addEventListener("click",function(e){var t=e.target,a=t&&t.getAttribute&&t.getAttribute("data-consent");if(!a)return;c.choose(a==="yes");b.hidden=true})})();</script>`;
}

// --- Content-Security-Policy ----------------------------------------------

/*
  The site sends a CSP, so Google's hosts have to be allowed before a tag can
  load. They are added only while tracking is on: with everything off the
  header is byte-identical to the one this app sent before these settings
  existed, which is also what the tests assert.

  `'self'` is the no-op: helmet joins each directive's array with spaces, and
  repeating a source that is already there changes nothing. Returning an empty
  string instead would leave a stray separator in the header.
*/
const GOOGLE_TAGS = 'https://www.googletagmanager.com';

export function trackingScriptSrc(): string {
  const s = trackingSnapshot();
  const hosts = [
    ...(s.ga4Enabled || s.gtmEnabled ? [GOOGLE_TAGS] : []),
    ...s.extraDomains.filter((d) => DOMAIN_PATTERN.test(d)).map((d) => `https://${d}`),
  ];
  return hosts.length ? hosts.join(' ') : "'self'";
}

export function trackingConnectSrc(): string {
  const s = trackingSnapshot();
  const hosts = [
    ...(s.ga4Enabled || s.gtmEnabled
      ? [GOOGLE_TAGS, 'https://www.google-analytics.com', 'https://*.google-analytics.com', 'https://*.analytics.google.com']
      : []),
    ...s.extraDomains.filter((d) => DOMAIN_PATTERN.test(d)).map((d) => `https://${d}`),
  ];
  return hosts.length ? hosts.join(' ') : "'self'";
}

/** Tag Manager's no-script fallback, and anything a container frames. */
export function trackingFrameSrc(): string {
  return trackingSnapshot().gtmEnabled ? GOOGLE_TAGS : "'self'";
}
