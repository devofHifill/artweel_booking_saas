# Blog — built-in, with an editor, and reusable across FDG platforms

**Status:** plan written 2026-12-08; all seven **[DECIDE]** defaults accepted
by Suren the same day. **Phase 1 built 2026-12-08** on branch
`feat/blog-phase-1` and committed; **Phase 2** committed on the same branch;
**Phase 3 built 2026-12-08** (not yet committed). Nothing deployed — see the
"as built" sections at the end.

## Goal

1. A blog at `bookaihub.com/blog`, in the same look as the landing page, that
   the SEO team publishes to themselves from the platform admin panel.
2. Built so the next FDG platform gets the same blog in hours, not weeks:
   BookAIHub is the **reference implementation**, and an `fdg-blog` Claude
   skill carries the code and an integration checklist (option C, decided
   2026-12-08: no shared npm package, no central blog service).

## What exists today (and what the blog reuses)

| Piece | Where | Reused how |
|---|---|---|
| Public site rendering | `server/src/modules/marketing/` — server-rendered HTML strings, `renderDocumentPage` shares the landing header, footer, CSS | Blog pages render inside the same shell via a `layout()` hook |
| Guides | `content.ts` `GUIDES` — 3 articles written in code, at `/guides/...` | Left as they are. Optional later: move them into the blog with 301s |
| SEO helpers | `render.ts` — `escapeHtml`, JSON-LD (`Article`, `FAQPage`), `renderSitemap`, `renderRobots` | Sitemap becomes async and gains blog entries; robots unchanged |
| Page-view counter | `marketing.route.ts` `recordView` — cookieless daily aggregates | Blog paths recorded the same way; no consent banner needed |
| Image storage | `server/src/lib/media/storage.ts` — `MediaStorage` interface, disk on the VPS, `sharp` → WebP, served at `/public/_media/...`, volume backed up by `deploy.sh` | Blog images stored under a `blog/` prefix |
| Platform admin | `requirePlatformAdmin` (DB-checked grant, 404 for outsiders), `client/src/admin/AdminApp.tsx` | Blog editor is a new section of the admin app |
| Markdown | client has `marked` (`client/src/lib/markdown.ts`) | Not used for posts — see editor below |

**Gap found:** platform admin is all-or-nothing. There is no way to let an SEO
writer in without handing them every studio, billing and support session. The
blog needs its own, narrower permission (Phase 2).

## Architecture — the portable part and the wiring part

The module is split so that everything platform-specific sits in ONE file per
side. Porting = copy the portable folders, rewrite the wiring file.

```
server/src/modules/blog/
  core/                 PORTABLE — imports nothing from this app
    types.ts            Post, Author, Category, Tag, BlogConfig, BlogStore (interface)
    sanitize.ts         allowlist HTML sanitiser (sanitize-html), run on save AND render
    slug.ts             slugify, reserved slugs, uniqueness helper
    seo.ts              <title>/meta/canonical/OG/Twitter tags, JSON-LD
                        (BlogPosting, BreadcrumbList, FAQPage), reading time
    render.ts           index, post, category, tag, author pages → HTML body,
                        wrapped by config.layout()
    feed.ts             RSS 2.0
    sitemap.ts          blog sitemap entries with <lastmod>
    public.router.ts    createBlogPublicRouter(config)  — Express
    admin.router.ts     createBlogAdminRouter(config)   — Express, zod-validated
    contract.test.ts    tests EVERY BlogStore adapter must pass
  adapters/
    prisma.ts           BlogStore on Postgres/Prisma (BookAIHub)
    (mongoose.ts)       BlogStore on MongoDB — for FDG-scaffold platforms, Phase 5
  blog.wiring.ts        BOOKAIHUB-SPECIFIC: layout = siteHeader/siteFooter,
                        auth = requireBlogAccess, storage = mediaStorage,
                        baseUrl = PUBLIC_URL, brand, CTA blocks, recordView
  VERSION               e.g. 1.0.0 — which fdg-blog release this copy is

client/src/blog-admin/  PORTABLE — needs only an API base URL and fetch()
  PostList.tsx  PostEditor.tsx  SeoPanel.tsx  MediaPicker.tsx
  AuthorsCategories.tsx  api.ts  blog-admin.css (uses CSS variables only)
client/src/admin/…      WIRING — one route + one sidebar entry in AdminApp
```

`BlogConfig` (the contract a host platform fills in):

```ts
{
  baseUrl, basePath: '/blog', siteName, locale,
  layout(head: string, body: string, ctx): string,   // header/footer/CSS
  store: BlogStore,                                   // adapter
  media: { put(buf, name): Promise<{url, width, height}>, ... },
  requireAccess(role: 'writer' | 'editor'): RequestHandler,
  ctaBlocks: Record<string, () => string>,            // e.g. "start-trial"
  onView?(path, referrer, source): void,              // analytics hook
  publisher: { name, logoUrl },                       // JSON-LD
}
```

## Data model (Prisma, Postgres)

- **BlogPost** — `slug` (unique), `title`, `excerpt`, `contentHtml` (sanitised),
  `status` (`DRAFT` | `PUBLISHED` | `ARCHIVED`), `publishedAt`
  (a future date = scheduled — no cron job needed: public queries filter
  `publishedAt <= now()`), `updatedAt`, `authorId`, `categoryId`,
  `coverImage` + `coverAlt`, `ogImage`, `seoTitle`, `metaDescription`,
  `canonicalUrl`, `noindex`, `faqs` (json), `readingMinutes`.
- **BlogTag** + join table, **BlogCategory** (`slug`, `name`, `description`).
- **BlogAuthor** — `name`, `slug`, `bio`, `avatar`, optional `userId`
  (an author page is an E-E-A-T signal; the author need not have a login).
- **BlogRedirect** — `fromSlug → postId`. Changing a published post's slug
  writes one automatically; the old URL answers 301.
- **BlogRevision** — last 20 saves per post (title, html, who, when), so a bad
  edit can be rolled back.
- **BlogAccess** — `userId`, `role` (`WRITER` | `EDITOR`), granted/revoked
  like `PlatformAdmin` (set `revokedAt`, never delete). Platform admins are
  implicitly EDITOR.

## Public URLs

| URL | Page |
|---|---|
| `/blog` | index, newest first, paginated `?page=2` (rel=prev/next, canonical per page) |
| `/blog/<slug>` | post |
| `/blog/category/<slug>` | category listing |
| `/blog/tag/<slug>` | tag listing (`noindex` by default — thin pages) |
| `/blog/author/<slug>` | author page |
| `/blog/feed.xml` | RSS |

Each post page: breadcrumb, H1, author + date + reading time, cover image
(`srcset`, width/height set — no layout shift), table of contents from H2s,
body, FAQ block, CTA block, related posts (same category, then tags), JSON-LD.
Drafts, archived and scheduled posts → the site's normal 404. Unknown slugs
checked against `BlogRedirect` first.

## Editor (admin panel → Blog)

- **Post list:** filter by status/category/author, search, "scheduled" badge.
- **Rich-text editor: TipTap** (open source, ProseMirror). Toolbar: H2–H4,
  bold, italic, link, lists, quote, image (with required alt text), table,
  divider, and two custom blocks — **CTA** (pick from `ctaBlocks`) and
  **FAQ** (feeds FAQPage JSON-LD). Paste from Google Docs cleaned up on paste.
  HTML is what gets stored; the server sanitises it again regardless.
- **SEO panel:** SEO title and meta description with character counters and a
  Google-result preview, slug (locked after publish; changing it asks and
  creates the redirect), canonical, noindex, OG image, focus keyword
  *(advisory only: shows whether it appears in title/H1/first paragraph/slug)*.
- **Publish:** Save draft (autosave every 20 s), Preview (the real
  server-rendered page via a signed short-lived preview link), Publish now,
  Schedule, Unpublish. WRITERs can save and preview; only EDITORs publish.
- **Revisions:** list and restore.
- **Authors & categories:** small CRUD screens.
- **Access:** platform admins grant/revoke WRITER/EDITOR on the admin Users screen.

## Security

- Sanitise with an allowlist on save AND on render (defence if the DB is ever
  written another way). Links get `rel="noopener"`; external links optionally
  `nofollow` per link.
- Embeds: **[DECIDE]** YouTube only, or none. Anything else is stripped.
- Admin routes behind `authenticate` + `requireBlogAccess`, 404 for outsiders
  (same oracle-free pattern as `requirePlatformAdmin`). Rate-limited.
- Image uploads reuse the media pipeline (EXIF stripped, size cap, WebP).
- Every publish/unpublish/delete/access change goes to the platform audit log.

## Phases

| # | Phase | Contents | Est. |
|---|---|---|---|
| 0 | Decisions | The **[DECIDE]** list below | — |
| 1 | Core + public pages | Migration, Prisma adapter, `core/*`, public router, layout wiring, 2 sample posts in `db:demo`, sitemap/RSS/JSON-LD, "Blog" link in header + footer. Tests: sanitiser, slug, SEO tags, 404 for draft/scheduled, redirects, contract tests | 3 days |
| 2 | Admin API + access | `BlogAccess` model + middleware, CRUD, publish/schedule, revisions, image upload, preview links, audit log. Tests: permissions (writer can't publish, outsider gets 404), validation | 2 days |
| 3 | Editor UI | TipTap editor, SEO panel, list, authors/categories, access on Users screen. **Walked in the browser before committing** | 3–4 days |
| 4 | SEO polish + checks | Lighthouse ≥ 95 SEO/perf on a post, Rich Results test on staging, OG preview, staging noindex confirmed | 1 day |
| 5 | Package as `fdg-blog` skill | `~/.claude/skills/fdg-blog/`: `SKILL.md` (when to use, integration checklist, the `BlogConfig` contract), copy of `core/`, adapters (Prisma + **Mongoose** with the contract tests passing on both), `blog-admin/`, `VERSION` + `CHANGELOG`. **Proof:** scaffold a throwaway app with `fdg-saas-scaffold` in `scratch/` and integrate the blog from the skill alone; time it, fix whatever the checklist missed | 1–2 days |
| 6 | Release | Staging deploy (migration + code), SEO team tries it, then live via `deploy/deploy.sh` | ½ day |

Total ≈ 2 weeks of work. Each phase is its own PR.

**Keeping copies in step later:** each platform's `blog/VERSION` says which
release it carries; the skill's `CHANGELOG` lists what changed. A fix made in
one platform is copied into the skill first, then out to the others.

## [DECIDE] before starting

1. **Who writes?** Default: SEO team members get WRITER or EDITOR blog-only
   logins; only EDITOR publishes. Need a review step beyond that? (Default: no.)
2. **Embeds:** YouTube only (default) or none.
3. **Existing posts to import?** If the SEO team has posts elsewhere, from
   where, and must URLs be kept? (Adds an import script + redirects.)
4. **Guides:** leave the three `/guides/...` pages as they are (default) or
   move them into the blog with 301s so everything is editable.
5. **Design reference:** follow the landing page's document style (default),
   or a blog the team likes.
6. **Mongoose adapter now (Phase 5, default) or when the first Mongo platform
   needs it.** Now makes the skill complete; later saves ~half a day.
7. **Comments:** none (default). They attract spam and add moderation work.

## Not in scope

Comments, newsletter signup, multi-language, AI writing assistance,
per-studio blogs (studios have their own `site` pages already).

## Phase 1 — as built (2026-12-08)

- **Migration** `20261208120000_blog`: posts, authors, categories, tags,
  post↔tag, redirects. Generated with `migrate diff` and trimmed to the blog
  statements only (`migrate dev` wants a reset here — see HANDOFF.md).
  `BlogAccess` and `BlogRevision` come with Phase 2.
- **Core** `server/src/modules/blog/core/`: `types.ts` (BlogStore, BlogConfig),
  `text.ts`, `sanitize.ts` (sanitize-html allowlist; CTA placeholders are
  stored as `<hr data-cta>`), `seo.ts`, `render.ts`, `style.ts` (`--blog-*`
  variables), `feed.ts` (RSS + sitemap rows), `public.router.ts`.
- **Adapter** `adapters/prisma.ts`. **Wiring** `blog.wiring.ts`.
- **Host changes:** `renderSiteShell` + `trialCtaHtml` exported from
  `marketing/landing.ts`; "Blog" in header, mobile menu and footer;
  `recordView` moved to `marketing/analytics.ts` (avoids an import cycle);
  `renderSitemap` takes extra rows; `/logo.svg` served for the publisher logo;
  CSP `frame-src` allows YouTube; router mounted before the marketing site.
- **Demo:** `prisma/blog-demo.ts` (run by `npm run db:demo`, kept out of the
  image by `.dockerignore`): 2 public posts, 1 scheduled, 1 draft, 1 redirect.
- **Tests:** `tests/blog/` — `core.test.ts` (sanitiser, slugs, body
  processing), `store-contract.ts` + `prisma-store.test.ts` (the contract every
  adapter must pass — it lives in tests/, not core/, so production code never
  imports vitest), `public.test.ts` (routes, 404s, 301s, SEO tags, feed,
  sitemap). Blog + marketing + embed: 95/95. Full suite not run.
- **Walked in the browser** at 1024px and 375px. Fixed on the way: blank
  cover boxes (now show the category), missing list bullets (the landing CSS
  resets `list-style`), prose link colour bleeding into CTA buttons, reading
  time rounding down, and `max-age=300` hiding edits — pages now send
  `Cache-Control: public, no-cache` with an ETag.

**Before deploying:** the header links to `/blog` from every page, so either
have posts ready (Phase 2's editor) or deploy Phase 1 and 2 together. An
empty blog shows "No posts here yet."

## Phase 2 — as built (2026-12-08)

- **Migration** `20261209120000_blog_access`: `blog_revisions` and
  `blog_access` (enum `BlogRole` WRITER | EDITOR). A partial unique index
  (`WHERE revoked_at IS NULL`) allows one live grant per user; revoked rows
  stay as history.
- **Core** `core/admin.router.ts` (`createBlogAdminRouter`,
  `createBlogPreviewRouter`), `core/preview.ts` (HMAC preview tokens). The
  admin store interface (`BlogAdminStore`) and `BlogAdminConfig` are in
  `types.ts`; core still imports nothing from the host.
- **API** at `/api/blog-admin`: `me`; posts list/get/create/update/delete;
  publish (optional `at` = schedule), unpublish, archive; revisions list and
  restore; preview link; authors and categories CRUD; tags; media list/upload.
  - Writers edit drafts only (403 `BLOG_WRITER_DRAFTS_ONLY`); publishing,
    authors, categories and deleting are editor-only (403 `BLOG_EDITOR_ONLY`).
    Anyone without access gets the normal 404.
  - Saves carry `baseUpdatedAt`; a stale save gets 409 `BLOG_EDIT_CONFLICT`
    instead of overwriting a colleague.
  - Renaming a post that was ever public adds a 301; a published post can't
    be deleted (409 `BLOG_POST_PUBLISHED`) — unpublish first.
  - Revisions: 20 kept per post; saves by the same person within 10 minutes
    update the latest one rather than adding another.
  - Every change goes to the platform audit log in the same transaction
    (`blog.post.*`, `blog.author.*`, `blog.category.*`).
- **Access** at `/api/platform/blog-access` (platform admins only): list,
  grant `{email, role}`, revoke. A platform admin is always an editor. The
  person needs a BookAIHub account first — a writer can sign up without
  creating a studio. Phase 3 may want an invite-by-email flow instead.
- **Preview links** `/blog/_preview/<token>`: valid 7 days, `no-store`,
  `noindex`; the secret is derived from `JWT_ACCESS_SECRET`, so rotating that
  kills open links.
- **Images** `blog.media.ts`: JPEG/PNG/WebP up to 8 MB, stored as 800 and
  1600 px WebP under a fixed blog owner id in the existing media storage;
  public pages get a `srcset` through the new `imageSrcset` hook.
- **Limit to know about:** the global `express.json` limit (100 kB) caps a
  post body at roughly 15,000 words. Raise it for `/api/blog-admin` only if
  the SEO team hits it.
- **Tests:** `tests/blog/admin.test.ts` (30: permissions, validation,
  conflicts, revisions, scheduling, redirects, preview, access, uploads).
  Blog, marketing, platform, public, media and auth suites: 551/551.
  Typecheck clean. **Checked end to end** against the dev API as the demo
  owner: upload → draft → preview (noindex) → 404 before publish → publish →
  200 → rename → 301 → stale save 409 → in the sitemap.

## Phase 3 — as built (2026-12-08)

- **Where:** the dashboard at **`/blog-editor`**, its own shell like `/admin`
  (`client/src/blog/`), branched in `App.tsx` before the studio checks so
  writers with no studio get in. Lazy-loaded: TipTap is a separate ~520 kB
  chunk, so studio owners don't download it (main bundle stays ~744 kB).
- **Screens:** post list (status tabs, search, category/author filters);
  editor; authors; categories (editors only). **Blog team** page in the
  platform admin (`/admin/blog-team`) to grant/revoke Writer/Editor.
- **Editor** (TipTap 3): H2–H4, bold/italic/underline, links (with a
  nofollow option), lists, quote, divider, images (alt text required at
  insert; "Alt text" button to edit), YouTube (any YouTube URL → the
  youtube-nocookie embed), tables (row/column tools), CTA blocks (picked from
  the host's `ctaBlocks`). Stored HTML parses back losslessly (CTA `<hr
  data-cta>`, bare YouTube `<iframe>`).
- **Side panel:** publishing (publish now / schedule / unpublish / archive /
  delete, editor-only), address (locked once public; changing it asks first
  and says a 301 will be added), excerpt, author, category, tags, cover image;
  **Search & sharing** (Google-style preview, SEO title and meta description
  with length counters, focus-keyword checklist kept in the browser only,
  social image, canonical, noindex); **FAQ**; revision history with restore.
- **Saving:** drafts autosave every 20 s; a live post never autosaves (the
  button says "Update live post"); Ctrl/Cmd+S; leave-page warning; a stale
  save shows the conflict and offers to load the other person's version.
- **Writers:** read-only view of anything not a draft; no publishing controls.
  Signed out at `/blog-editor`, the sign-in offers **"Create a writer
  account"** (no studio created). Signed in without a grant: "No blog access
  yet — ask the BookAIHub team to add this email". This is instead of an
  invite-by-email flow, which is still possible later.
- **Server changes:** `/me` now returns `siteName` (for the search preview).
  **Fix:** a revision restore always adds a new revision — before, a restore
  within 10 minutes of your own save overwrote that save's revision, losing
  the version restored away from (test added).
- **Found on the way (pre-existing):** the dashboard asked for
  `/api/organizations/null/shell/summary` for anyone with no studio (platform
  operators too) and the server answered 500. The client now skips it; the
  server should still answer 404 rather than 500 for a non-uuid org id.
- **Walked in the browser** at 1366, 1440 and 375 px as the demo owner
  (editor) and as a test writer: create, type, toolbar, link, CTA, table,
  image upload, cover, tags, SEO, FAQ, save, preview (noindex bar),
  publish (public 200), rename (old address 301), revisions restore,
  categories add/delete, authors, Blog team grant, writer view, writer sign-up,
  no-access screen. Fixed on the way: toolbar buttons remounting on every
  keystroke, a focus loop between dialogs and the editor that hung the tab,
  trailing empty paragraphs being saved, the post title clipping on phones,
  tabs growing a scroll control, the sidebar email invisible on the dark
  sidebar.
- **Tests:** blog 72/72; client typecheck and build clean. There are still no
  client tests (see HANDOFF.md); the walk-through above is the check.

## Phase 4 — as built (2026-12-08)

- **Lighthouse, locally:** SEO 100, accessibility 95–96, best practices
  96–100 on a post, the index and an archive. **Performance could not be
  measured here:** every trace fails with `NO_NAVSTART` (Lighthouse 12 and 13,
  Chrome and Edge, any page, the landing included), which is this machine and
  not the page. Measured instead with PerformanceObserver in the browser on the
  test post: LCP 520 ms (the cover), CLS 0.0005, TTFB 39 ms. **Re-run
  Lighthouse/PageSpeed on staging** once Phase 6 puts the blog there.
- **Text compression was off everywhere, live included.** Neither Traefik box
  gzips, so bookaihub.com `/` went out as 224 KB and a blog post as 182 KB (the
  site shell's inline CSS is 115 KB of it). Fixed in the app: the
  `compression` middleware in `app.ts`, so it travels with the code and needs
  no change on either box. Now a post is 44 KB on the wire and the landing
  52 KB; HTML, JSON, RSS and sitemaps are gzipped, images are left alone.
- **Contrast:** the site's `--muted` (#7d818c) is 3.45–3.90:1 on the blog's
  backgrounds, under the 4.5:1 minimum. The blog now uses #676b77 (4.71 on
  #f3f1ec, 5.05 on #faf9f6, 5.32 on white) through `--blog-muted`. The landing
  footer still uses the old value; the landing is final, so changing `--muted`
  site-wide is a separate decision.
- **YouTube embeds** render as a lite facade (thumbnail from i.ytimg.com, play
  button, `watch?v=` link without JavaScript); one small inline script swaps in
  the iframe on click. That saves roughly 1 MB of player per video on load.
  Fixed on the way: every embed, Phase 1's too, failed with YouTube error 153,
  because helmet's `Referrer-Policy: no-referrer` hid the origin YouTube now
  requires. The iframe sets `referrerpolicy="strict-origin-when-cross-origin"`.
- **Share images:** a post's og:image is now a 1200×630 JPEG cropped from the
  cover or OG image (`/blog/_og/<id>.jpg`, made by sharp on first request,
  kept in a small in-memory cache, `immutable`), with `og:image:width/height`;
  the raw 1600 px webp was not reliably shown by every network. Pages without an
  image of their own (index, categories, authors, tags, image-less posts) fall
  back to a branded default, `server/src/modules/blog/assets/blog-og.jpg`,
  through the new `defaultSocialImage` config. Both are hooks on `BlogConfig`
  (`socialImage`, `defaultSocialImage`), so the core stays portable.
- **Structured data** checked by hand on a post, the index, a category and an
  author: BlogPosting, BreadcrumbList, FAQPage, Blog and ProfilePage are well
  formed. Google shows FAQ rich results only for well-known government and
  health sites now, so FAQPage helps other engines and AI answers, not Google's
  snippet. The Rich Results test itself still needs a public URL: staging.
- **Staging noindex confirmed** from outside: `artweel.fillforge.cloud` answers
  `X-Robots-Tag: noindex, nofollow` on every path (from the `artweel-noindex`
  Traefik middleware); bookaihub.com does not.
- **Still open from Phase 3:** the server answers 500, not 404, for
  `/api/organizations/null/...`.
- **Tests:** blog 75/75; server typecheck clean.

## Phase 5 — as built (2026-12-08)

The skill lives at `~/.claude/skills/fdg-blog/` (SKILL.md, VERSION 1.0.0,
CHANGELOG.md, `scripts/sync.py`). BookAIHub carries `server/src/modules/blog/VERSION`.

- **Mongoose adapter** (`server/blog/adapters/mongoose.ts` in the skill, not in
  this repo, which has no Mongo): both stores, ObjectId ids. Two differences
  from Prisma that come from MongoDB, both documented in the file: ids are
  24-hex strings, and with no transactions on a standalone mongod the audit
  hook runs right after each write instead of inside it.
- **A second contract, for the write side.** `store-contract.ts` only covered
  what readers see. `tests/blog/admin-store-contract.ts` covers the editor's
  store: create with relations, malformed and unknown ids, stale saves,
  rename redirects and renaming back, revision folding and restores,
  scheduling, search and paging, delete cascades, author/category counts
  and deletes. It builds its data through the store itself, so an adapter
  brings only a reset. Prisma runs it in `prisma-admin-store.test.ts`;
  Mongoose passes both contracts (19 tests) against a real mongod. Planting
  two bugs in the adapter (no cascade on delete, no un-linking of a deleted
  author) made the contract fail, as it should.
- **The editor is portable now.** It had about 15 imports from the
  dashboard's UI kit. They all go through one file,
  `client/src/blog/host.tsx`; the other blog files import nothing else from
  the app. `WriterSignUp.tsx` stays BookAIHub's own. Walked in the browser
  after the change: list, sidebar, editor, Authors.
- **Proof on a scaffolded app** (`scratch/blog-proof`, from
  fdg-saas-scaffold: Express + Mongoose, plain ESM JavaScript, Vite + Tailwind).
  Integrated from the skill: core, Mongoose adapter, `media-disk.ts`, a
  wiring file, the editor plus a self-contained `host.tsx`/`host.css`. Walked
  end to end: sign in, create a category, write a post with a heading,
  excerpt, tag and uploaded cover, autosave, publish; the post, category,
  tag, feed and sitemap all serve it from Mongo; a writer can draft but gets
  403 on publish; an outsider gets 404. What the proof found, all fixed and
  written into SKILL.md's traps:
  - the core CSS assumed the host sets `box-sizing: border-box` (BookAIHub's
    landing does, the scaffold doesn't): every blog page scrolled sideways.
    `core/style.ts` now sets it for `.blog`, here too;
  - `--blog-accent-ink` reads as "text on the accent" and was set to white,
    hiding the category labels; the tokens are now documented in style.ts;
  - ESM runs imports before the host's `dotenv.config()`, so the wiring
    read secrets as `undefined`; the wiring loads `dotenv/config` itself;
  - Vite proxies match by prefix: `/blog` swallowed `/blog-editor`;
  - Tailwind's reset flattened the editor's buttons and fields; the kit's
    CSS sits at attribute weight, above the reset and below `blog.css`;
  - the core is TypeScript, so a JS host runs through `tsx`.
- **Keeping copies in step:** `sync.py check|pull|push --layout
  prisma-feature|scaffold` moves only portable files (never wiring) and
  `check` exits 1 on drift. Both copies are in step at 1.0.0.
- Not timed: the integration ran alongside other work in one session, so
  there is no honest "minutes to integrate" figure.

## Phase 6 — as built (2026-12-08)

- **Straight to live, not via staging.** Staging (artweel.fillforge.cloud) was
  found still on PR #23 (`1f2631b`, September): 72 merged PRs and 8
  migrations behind `main`, because releases since have gone straight to
  live. Catching it up would have been a large deploy of its own, so the blog
  went to live directly, by decision. Staging still needs that catch-up
  before it can be the rehearsal the plan assumed.
- **One PR, five commits:** #95 (`feat/blog-phase-1`), one commit per phase,
  merged as `8d6dbd2`. No CI on the repository; the checks were blog tests
  84/84, server and client typecheck, client build. The full suite was
  stopped after 90 minutes on a slow local database (wslrelay holding
  127.0.0.1:15432) and was not completed on this branch.
- **Deployed** with `deploy/deploy.sh` on the live box, detached
  (`setsid nohup`, log `/root/deploy-blog-20261208-131031.log`). Backups
  first: `db-20261208-131031.sql.gz` (196 KB) and
  `media-20261208-131031.tar.gz` (76 KB). Live went from `7beeebe` (#94) to
  `8d6dbd2`, so the blog was the only change. Migrations
  `20261208120000_blog` and `20261209120000_blog_access` applied; health
  check passed.
- **Checked on live:** `/blog` 200 with canonical and the default share
  image, "Blog" in the header, `/blog` in the sitemap, `feed.xml` and
  `/blog/_og/default.jpg` 200, an unknown post 404. Gzip on: `/` 52 KB (was
  224 KB), `/blog` 41 KB. `app.bookaihub.com/blog-editor` loads and
  `/api/blog-admin/me` answers 404 without a login. The blog has no posts
  yet; the demo posts only ever existed locally.

**Still to do**

- Grant the SEO team access on Admin → Blog team (WRITER or EDITOR). They
  sign up at `app.bookaihub.com/blog-editor`; no studio is needed.
- Once the first post is live: Google's Rich Results test and a
  Lighthouse/PageSpeed run on it (performance couldn't be measured locally),
  and submit the sitemap in Search Console.
- Catch staging up to `main` (72 PRs, 10 migrations) before relying on it.
- The server answers 500, not 404, for `/api/organizations/null/...`
  (from Phase 3).
- The landing footer's `--muted` text is under 4.5:1 contrast; the blog
  fixed its own, a site-wide change is a separate decision (Phase 4).
