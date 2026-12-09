# Site pages — an editor for bookaihub.com's 22 public pages

**Status:** plan only, written 2026-12-09. Nothing built. This answers §3 of
`BookAIHub_Blog_CMS_Requirements.pdf` (8 December), the last high-priority
item left after §4, §5, §6, §7 and §8 shipped. Decisions that are Suren's,
not mine, are marked **[DECIDE]**.

## What they asked for

> Scope: every live public page on bookaihub.com, not only the blog or newly
> created pages. Existing pages must be brought into the editor so their SEO
> and content can be changed without a developer.
>
> Pages screen showing title, URL, group, status (Live, Draft, Scheduled,
> Archived), index setting and last modified.

Their table lists 23 URLs. 22 of them are real pages; `/demo` is not one (see
below). The list is otherwise accurate — I checked it against the code.

## What is actually there

Every public page is a TypeScript constant compiled into the server image.
Changing one sentence on `/pricing` is a code edit, a review and a deploy.

| Group | Pages | Where | Shape |
|---|---|---|---|
| Home + 10 trade pages | 11 | `marketing/verticals.ts` (1,661 lines) | `Vertical` |
| Pricing, 3 guides, 3 comparisons | 7 | `marketing/content.ts` (507) | `Page` |
| Terms, privacy, refund policy | 3 | `marketing/legal.ts` (231) | `Page` |
| Support | 1 | `marketing/support.ts` (82) | `Page` + contact data |

Rendering: `marketing/landing.ts` (1,723 lines) holds five document shells and
about thirty section builders. `landing-css.ts` (1,404) and `landing-js.ts`
(448) are design and behaviour, not content.

**The finding that decides the shape of this work: the 22 pages are not one
kind of thing.**

- **The 10 document pages and support** are prose. A `Page` is
  `{slug, title, description, h1, intro, sections[{heading, body[]}], faqs[],
  cta, article?}` and they all render through one template,
  `renderDocumentPage`. This is a content model already; it just lives in a
  `.ts` file instead of a table.
- **The 11 landing pages are a configured design, not prose.** A `Vertical`
  carries about forty fields, and most of them are *structure*: a capacity
  gauge (`label, used, total`), a four-day dashboard preview (`week[]` of
  events with a `kind` that maps to CSS classes), a booking-page card with
  three `[label, note]` slot tuples, one comparison row, a three-step travel
  flow, a hero badge, a nav label, a footer blurb. They are drawn by bespoke
  renderers — `bento`, `capacityRacks`, `phoneSlots`, `tour`,
  `comparisonRows`, `tradeGrid`, `calculator`, `planFinder`, `marquee`.
  "Manage this page" here means a forty-field form, not a rich-text box, and
  a rich-text box would destroy the page.
- **Some of what is on those pages is not the page's at all.**
  `SHIPPING_FEATURES` (8) and `JUST_SHIPPED` (4) are shared blocks rendered on
  all eleven. Plan names and prices come from `plan_settings` and are
  **already editable** in Admin → Plans. Contact details (phone, email, hours)
  come from `legal.ts` and appear on `/support` and the legal pages.

**Not pages, and they should stay off the list:** `/demo` is a 301 to a
directory of static prototypes served by `express.static` (`app.ts`, marked
TEMPORARY); `/contact` is a 301 to `/support`; the studio booking pages
(`/public/:slug`) belong to studios; the dashboard is a separate app.

`SitePage` in the schema is **not** a precedent to reuse: it is a per-studio
website-builder page, tenant-scoped, with nav ordering. Different thing,
different table.

## What this must not break

1. **The signup funnel.** Every call to action points at `/app?signup=1`, and
   `organizations.signup_landing` records which page produced each signup. An
   editor who deletes a CTA removes the only conversion path on that page.
2. **Attribution and traffic history.** `recordView` keys on the path, and so
   does the owner-facing traffic summary. Renaming a slug splits a page's
   history in two and needs a 301, as renaming a blog post already does.
3. **The structured data.** `SoftwareApplication` with an `Offer` per plan is
   generated from `PLANS` on the home, pricing and trade pages; prices must
   stay authoritative in `plan_settings` and must not become a second thing to
   type. §7's custom JSON-LD panel then attaches per page.
4. **Everything §4/§6/§7 already built** — the sitemap, its exclusions, the
   llms.txt draft generated from the live pages, per-page meta.
5. **Page speed.** The pages are constants today: no query, CSS inlined, one
   request. Anything database-backed has to use the snapshot-cache pattern
   (`PLANS`, `marketing/tracking.ts`) or every page view becomes several
   queries and the site gets slower to make it editable.
6. **The rule at the top of `content.ts`** — nothing on the public site may
   claim a feature that does not ship. That rule currently survives because a
   human reviews a diff. An editor removes the review. The plan below keeps
   publishing to EDITORs and keeps revisions, but it is worth saying out loud
   that this is the real cost of a CMS.

## The plan: four phases, in value order

Each one is shippable on its own and useful on its own. **Phase 1 gives the
SEO desk most of what they are actually asking for**, for a fraction of the
work, because the rest of their brief (§4, §6, §7) is already done and what is
missing is simply that those screens stop at the blog.

### Phase 1 — SEO and the Pages screen, for all 22 pages

- A `site_page_seo` row per slug, overriding what `htmlHead` emits: SEO title,
  meta description, canonical, noindex, nofollow, OG image, social title and
  description, and the custom JSON-LD panel from §7. **No row means the
  compiled value**, the same rule as robots.txt and the tracking settings, so
  nothing changes until somebody saves and "revert" is a delete.
- One place to change: all 22 pages render through three shells
  (`renderLanding`, `renderDocumentPage`, `renderSupportPage`) and all three
  build their head with `htmlHead`. The blog's shell and the 404 have heads of
  their own and are not touched.
- The **Pages screen** §3 asks for — title, URL, group, index setting, last
  modified — listing all 22 from the code's own tables, with the SEO panel
  behind each. Status is "Live" for all of them in this phase, honestly
  labelled, because a hardcoded page cannot be a draft.
- Lands under **Content → Pages** in the editor's sidebar, through the
  `extras` slot the blog gained in §6.
- Rough size: a day. No content model, no migration of copy, fully reversible.

### Phase 2 — editable body for the 11 prose pages

- A `site_doc_page` table holding the `Page` shape as rows: h1, intro,
  `sections[]`, `faqs[]`, cta, plus status and timestamps.
- **Seeded from the constants**, which then stay as the fallback for any page
  nobody has edited. A fresh database renders today's site exactly.
- **Structured sections, not a rich-text blob** — the document template builds
  the table of contents and the heading anchors from `sections[]`, and the
  prose CSS assumes `<h2>` + `<p>`. A TipTap blob would mean rewriting
  `renderDocumentPage` and losing the TOC. [DECIDE] if the desk insists on
  rich text, that is a different and larger job.
- Reuse from the blog, which has all of this working: revisions with restore,
  a signed preview link, the slug-rename 301 (`BlogRedirect`'s shape), the
  "writer drafts, editor publishes" split.
- [DECIDE] **the legal pages.** Terms, privacy and the refund policy carry
  legal weight and are referenced by the booking flow. My recommendation is
  that they are visible in the editor but editable by a platform admin only,
  like the custom code boxes in §5.
- [DECIDE] **scheduling.** The brief lists a Scheduled status. The blog has
  it. A marketing page rarely needs it; I would leave it out until asked.
- Rough size: three to four days, most of it the editor UI and the import.

### Phase 3 — the 11 landing pages

- A generated form per field group — capacity, the week preview, the booking
  card, the comparison row, the travel flow, the hero — with **no free HTML**
  anywhere. Shared blocks (`SHIPPING_FEATURES`, `JUST_SHIPPED`) edited once.
- Preview before publish is not optional here. These are the highest-traffic
  pages on the site and the only ones that convert.
- Stays in code: layout, CSS, the commission calculator, the plan grid and
  finder, icons, the marquee, the hero decoration, the trade switcher.
- Rough size: a week, and the riskiest week of the four.
- [DECIDE] **whether to do it at all.** Ten of these pages are the same
  argument in ten trades' nouns, and they change when the product changes —
  which is a deploy anyway. A quarterly developer edit may genuinely be the
  right answer. I would wait until somebody names a change they wanted to make
  and could not.

### Phase 4 — pages that do not exist yet, and the loose ends

- Create a page from a template, slug rules and reserved paths, 301 on rename,
  and [DECIDE] what Archived means: 410 (gone, drop it from the index) or 301
  to the nearest live page. Both are defensible; 301 is kinder to inbound
  links, 410 is honest.
- Contact details — phone, email, hours — as one editable block, since they
  appear on `/support` and in the legal pages and must never disagree.
- Decide the fate of the `/demo` static mount, which is marked TEMPORARY in
  `app.ts` and is the only entry on their list that is not a page.

## Risks

- **A CMS over hand-tuned design pages is where good sites get worse.** The
  landing pages are the product's best argument and they are tuned. Phase 3
  hands that to a form. Phases 1 and 2 do not, which is why they are first.
- **Every one of these pages is indexed and ranking.** A bad save is revenue,
  not a typo. Mitigations: an unedited page still renders from code; every
  save keeps the previous version; preview links; publishing stays with
  EDITORs; and the Pages screen shows what has been overridden.
- **Two sources of truth while a phase is half-done.** The fallback rule keeps
  that honest, but the constants cannot be deleted until a page is edited, and
  somebody will eventually edit the constant and wonder why nothing changed.
  The Pages screen should say plainly, per page, whether it is coming from the
  database or from the code.

## What I would recommend

Phase 1 now. Phase 2 next if the desk wants the guides and comparison pages in
their hands. Then stop and see whether anyone asks for Phase 3 — in my
experience most "we need a CMS for the marketing site" requests are really
requests for the meta, the schema and a couple of paragraphs, and all of that
is Phases 1 and 2.

**None of this is portable.** Unlike the blog, these pages are BookAIHub's own
shape; `fdg-blog` should not carry any of it.

## Questions for the SEO team, before Phase 2

1. Which pages have you actually wanted to change and could not? Naming three
   would settle Phase 3 on its own.
2. Is "content" the guides and comparison prose, or the landing pages too?
3. Do you need Draft and Scheduled for marketing pages, or is Live enough?
4. Who should be allowed to edit the terms, privacy and refund pages?
