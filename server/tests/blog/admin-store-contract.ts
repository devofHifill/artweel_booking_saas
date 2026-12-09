import { beforeEach, describe, expect, it } from 'vitest';
import type { BlogActor, BlogAdminStore, BlogAuditEvent, BlogPostWrite, BlogStore } from '../../src/modules/blog/core/types';

/**
 * What every BlogAdminStore must do, whatever database is behind it.
 *
 * Portable with the core, like store-contract.ts. Everything is created
 * through the store itself, so an adapter brings only a reset, the store, its
 * public twin (to check that writes show up where readers look) and an id
 * that is well formed for its database but belongs to nothing.
 */

export interface AdminContractSetup {
  make: (audit: (e: BlogAuditEvent) => void) => { admin: BlogAdminStore; store: BlogStore };
  reset: () => Promise<void>;
  /** Well formed for this database, matches no row. */
  missingId: string;
}

const EDITOR: BlogActor = { userId: '00000000-0000-4000-8000-0000000000e1', email: 'editor@example.test', role: 'EDITOR' };
const WRITER: BlogActor = { userId: '00000000-0000-4000-8000-0000000000e2', email: 'writer@example.test', role: 'WRITER' };

/** Lets the clock move, so "newest first" is never decided by a tie. */
const tick = () => new Promise((r) => setTimeout(r, 15));

export function postWrite(over: Partial<BlogPostWrite> = {}): BlogPostWrite {
  return {
    title: 'A post',
    slug: 'a-post',
    excerpt: '',
    contentHtml: '<p>Body</p>',
    readingMinutes: 1,
    authorId: null,
    categoryId: null,
    tags: [],
    cover: null,
    ogImageUrl: null,
    seoTitle: '',
    metaDescription: '',
    socialTitle: '',
    socialDescription: '',
    canonicalUrl: null,
    noindex: false,
    nofollow: false,
    focusKeyword: '',
    schemaJson: '',
    schemaMode: 'EXTEND',
    faqs: [],
    ...over,
  };
}

export function runBlogAdminStoreContract(name: string, setup: AdminContractSetup) {
  describe(`BlogAdminStore contract: ${name}`, () => {
    let admin: BlogAdminStore;
    let store: BlogStore;
    let events: BlogAuditEvent[];

    beforeEach(async () => {
      await setup.reset();
      events = [];
      ({ admin, store } = setup.make((e) => events.push(e)));
    });

    it('creates a draft with its relations, a first revision and an audit event', async () => {
      const author = await admin.createAuthor({ slug: 'maya', name: 'Maya', role: 'Writer', location: '', bio: '', avatarUrl: null }, EDITOR);
      const cat = await admin.createCategory({ slug: 'ops', name: 'Operations', description: '' }, EDITOR);
      const post = await admin.create(
        postWrite({
          authorId: author.id,
          categoryId: cat.id,
          tags: ['Kiln', 'Wheel', 'kiln'],
          cover: { url: '/c.webp', alt: 'Cover', width: 1600, height: 900 },
          faqs: [{ q: 'Q?', a: 'A.' }],
        }),
        WRITER,
      );
      expect(post).toMatchObject({ status: 'DRAFT', publishedAt: null, slug: 'a-post', faqs: [{ q: 'Q?', a: 'A.' }] });
      expect(post.author?.slug).toBe('maya');
      expect(post.category?.slug).toBe('ops');
      expect(post.tags.map((t) => t.slug)).toEqual(['kiln', 'wheel']);
      expect(post.cover).toEqual({ url: '/c.webp', alt: 'Cover', width: 1600, height: 900 });
      expect(post.createdAt).toBeInstanceOf(Date);
      expect(await admin.get(post.id)).toMatchObject({ id: post.id, title: 'A post' });
      expect((await admin.revisions(post.id)).map((r) => r.savedByEmail)).toEqual([WRITER.email]);
      expect(events.map((e) => e.action)).toEqual(['blog.author.create', 'blog.category.create', 'blog.post.create']);
    });

    it('treats a malformed or unknown id as no row', async () => {
      for (const id of ['nope', setup.missingId]) {
        expect(await admin.get(id)).toBeNull();
        expect(await admin.revisions(id)).toEqual([]);
        expect(await admin.revision(id, id)).toBeNull();
        expect(await admin.updateAuthor(id, { slug: 'x', name: 'X', role: '', location: '', bio: '', avatarUrl: null }, EDITOR)).toBeNull();
        expect(await admin.removeAuthor(id, EDITOR)).toBe(false);
        expect(await admin.updateCategory(id, { slug: 'x', name: 'X', description: '' }, EDITOR)).toBeNull();
        expect(await admin.removeCategory(id, EDITOR)).toBe(false);
        expect((await admin.list({ page: 1, perPage: 10, categoryId: id }, new Date())).total).toBe(0);
      }
    });

    it('refuses a stale save and writes nothing', async () => {
      const post = await admin.create(postWrite(), EDITOR);
      const saved = await admin.update(post.id, postWrite({ title: 'Second' }), EDITOR, { expectedUpdatedAt: post.updatedAt });
      expect(saved).not.toBe('stale');
      const stale = await admin.update(post.id, postWrite({ title: 'Third' }), EDITOR, { expectedUpdatedAt: post.updatedAt });
      expect(stale).toBe('stale');
      expect((await admin.get(post.id))!.title).toBe('Second');
    });

    it('a rename leaves a redirect; renaming back takes the address back', async () => {
      const post = await admin.create(postWrite({ slug: 'first' }), EDITOR);
      await admin.update(post.id, postWrite({ slug: 'second' }), EDITOR, { redirectFrom: 'first' });
      expect(await store.findRedirect('first')).toBe('second');
      expect(await admin.slugTaken('first')).toBe(true);
      expect(await admin.slugTaken('first', post.id)).toBe(false);
      expect(await admin.slugTaken('second', post.id)).toBe(false);
      expect(await admin.slugTaken('second')).toBe(true);

      await admin.update(post.id, postWrite({ slug: 'first' }), EDITOR, { redirectFrom: 'second' });
      expect(await store.findRedirect('first')).toBeNull();
      expect(await store.findRedirect('second')).toBe('first');
    });

    it('folds quick saves by one person into one revision, keeps others and restores apart', async () => {
      const post = await admin.create(postWrite({ title: 'v1' }), WRITER);
      await admin.update(post.id, postWrite({ title: 'v2' }), WRITER, {});
      expect((await admin.revisions(post.id)).map((r) => r.title)).toEqual(['v2']);

      await tick();
      await admin.update(post.id, postWrite({ title: 'v3' }), EDITOR, {});
      await admin.update(post.id, postWrite({ title: 'v3' }), EDITOR, {}); // unchanged: no revision
      expect((await admin.revisions(post.id)).map((r) => r.title)).toEqual(['v3', 'v2']);

      const [, older] = await admin.revisions(post.id);
      const back = await admin.revision(post.id, older!.id);
      expect(back).toEqual({ title: 'v2', contentHtml: '<p>Body</p>' });
      await tick();
      await admin.update(post.id, postWrite({ title: back!.title }), EDITOR, { action: 'blog.post.restore_revision' });
      expect((await admin.revisions(post.id)).map((r) => r.title)).toEqual(['v2', 'v3', 'v2']);
      expect(events.at(-1)!.action).toBe('blog.post.restore_revision');
    });

    it('publishes, schedules and unpublishes, and readers see exactly the live ones', async () => {
      const now = new Date();
      const live = await admin.create(postWrite({ slug: 'live', title: 'Live' }), EDITOR);
      const later = await admin.create(postWrite({ slug: 'later', title: 'Later' }), EDITOR);
      await admin.create(postWrite({ slug: 'draft', title: 'Draft' }), EDITOR);

      const done = await admin.setStatus(live.id, 'PUBLISHED', new Date(now.getTime() - 60_000), EDITOR, 'blog.post.publish');
      expect(done.status).toBe('PUBLISHED');
      await admin.setStatus(later.id, 'PUBLISHED', new Date(now.getTime() + 86_400_000), EDITOR, 'blog.post.publish');

      expect((await store.listPublished({ page: 1, perPage: 10 }, now)).items.map((p) => p.slug)).toEqual(['live']);
      const slugs = async (status: 'LIVE' | 'SCHEDULED' | 'DRAFT' | 'PUBLISHED') =>
        (await admin.list({ page: 1, perPage: 10, status }, now)).items.map((p) => p.slug).sort();
      expect(await slugs('LIVE')).toEqual(['live']);
      expect(await slugs('SCHEDULED')).toEqual(['later']);
      expect(await slugs('PUBLISHED')).toEqual(['later', 'live']);
      expect(await slugs('DRAFT')).toEqual(['draft']);

      await admin.setStatus(live.id, 'DRAFT', null, EDITOR, 'blog.post.unpublish');
      expect((await store.listPublished({ page: 1, perPage: 10 }, now)).total).toBe(0);
      const publish = events.find((e) => e.action === 'blog.post.publish')!;
      expect(publish.metadata).toMatchObject({ before: { status: 'DRAFT', publishedAt: null }, after: { status: 'PUBLISHED' } });
    });

    it('lists newest-edited first, searches title and slug without case, pages', async () => {
      await admin.create(postWrite({ slug: 'kiln-costs', title: 'What a kiln costs' }), EDITOR);
      await tick();
      await admin.create(postWrite({ slug: 'wheel', title: 'Choosing a WHEEL' }), EDITOR);
      await tick();
      await admin.create(postWrite({ slug: 'glaze', title: 'Glaze (and other) safety' }), EDITOR);
      const all = await admin.list({ page: 1, perPage: 10 }, new Date());
      expect(all.items.map((p) => p.slug)).toEqual(['glaze', 'wheel', 'kiln-costs']);
      expect((await admin.list({ page: 1, perPage: 10, q: 'wheel' }, new Date())).items.map((p) => p.slug)).toEqual(['wheel']);
      expect((await admin.list({ page: 1, perPage: 10, q: 'KILN-' }, new Date())).items.map((p) => p.slug)).toEqual(['kiln-costs']);
      expect((await admin.list({ page: 1, perPage: 10, q: '(and' }, new Date())).total).toBe(1);
      const p2 = await admin.list({ page: 2, perPage: 2 }, new Date());
      expect(p2.items.map((p) => p.slug)).toEqual(['kiln-costs']);
      expect(p2.total).toBe(3);
    });

    it('deleting a post takes its redirects and revisions with it', async () => {
      const post = await admin.create(postWrite({ slug: 'one' }), EDITOR);
      await admin.update(post.id, postWrite({ slug: 'two' }), EDITOR, { redirectFrom: 'one' });
      await admin.remove(post.id, EDITOR);
      expect(await admin.get(post.id)).toBeNull();
      expect(await store.findRedirect('one')).toBeNull();
      expect(await admin.slugTaken('one')).toBe(false);
      expect(await admin.revisions(post.id)).toEqual([]);
      expect(events.at(-1)).toMatchObject({ action: 'blog.post.delete', targetId: post.id });
    });

    it('authors and categories: counts, slug checks, and deleting one keeps its posts', async () => {
      const a = await admin.createAuthor({ slug: 'maya', name: 'maya', role: '', location: '', bio: '', avatarUrl: null }, EDITOR);
      await admin.createAuthor({ slug: 'ben', name: 'Ben', role: '', location: '', bio: '', avatarUrl: null }, EDITOR);
      const c = await admin.createCategory({ slug: 'ops', name: 'Operations', description: '' }, EDITOR);
      const post = await admin.create(postWrite({ authorId: a.id, categoryId: c.id, tags: ['Kiln'] }), EDITOR);

      expect((await admin.listAuthors()).map((x) => [x.name, x.postCount])).toEqual([['Ben', 0], ['maya', 1]]);
      expect((await admin.listCategories()).map((x) => [x.slug, x.postCount])).toEqual([['ops', 1]]);
      expect((await admin.listTags()).map((x) => [x.slug, x.postCount])).toEqual([['kiln', 1]]);
      expect(await admin.authorSlugTaken('maya')).toBe(true);
      expect(await admin.authorSlugTaken('maya', a.id)).toBe(false);
      expect(await admin.categorySlugTaken('ops', c.id)).toBe(false);
      expect(await admin.categorySlugTaken('nope')).toBe(false);

      const renamed = await admin.updateAuthor(a.id, { slug: 'maya-o', name: 'Maya O', role: 'Editor', location: '', bio: 'Bio', avatarUrl: null }, EDITOR);
      expect(renamed).toMatchObject({ id: a.id, slug: 'maya-o', role: 'Editor' });
      expect((await admin.get(post.id))!.author?.slug).toBe('maya-o');

      expect(await admin.removeAuthor(a.id, EDITOR)).toBe(true);
      expect(await admin.removeCategory(c.id, EDITOR)).toBe(true);
      const after = (await admin.get(post.id))!;
      expect(after.author).toBeNull();
      expect(after.category).toBeNull();
      expect((await admin.list({ page: 1, perPage: 10, authorId: a.id }, new Date())).total).toBe(0);
    });

    it('stores the custom schema exactly as typed, broken or not', async () => {
      /*
        The store must not validate: a draft autosaves while it is being
        written, and half a JSON block is the normal state of the field for as
        long as somebody is typing. The admin API refuses the publish; the
        renderer ignores text that will not parse. The store just remembers.
      */
      const post = await admin.create(
        postWrite({ slug: 'schema-post', schemaJson: '{ "@type": "HowTo", ', schemaMode: 'REPLACE' }),
        EDITOR,
      );
      expect(post).toMatchObject({ schemaJson: '{ "@type": "HowTo", ', schemaMode: 'REPLACE' });
      expect(await admin.get(post.id)).toMatchObject({
        schemaJson: '{ "@type": "HowTo", ',
        schemaMode: 'REPLACE',
      });

      const fixed = await admin.update(
        post.id,
        postWrite({ slug: 'schema-post', schemaJson: '{"@type":"HowTo","name":"A"}', schemaMode: 'EXTEND' }),
        EDITOR,
        {},
      );
      expect(fixed).toMatchObject({ schemaJson: '{"@type":"HowTo","name":"A"}', schemaMode: 'EXTEND' });
    });

    it('starts a post with no custom schema', async () => {
      const post = await admin.create(postWrite({ slug: 'plain-post' }), EDITOR);

      expect(post.schemaJson).toBe('');
      expect(post.schemaMode).toBe('EXTEND');
    });

    it('stores the SEO fields, and keeps the focus keyword off the public post', async () => {
      const post = await admin.create(
        postWrite({
          slug: 'seo-fields',
          seoTitle: 'What search sees',
          metaDescription: 'The search description.',
          socialTitle: 'What a scroller sees',
          socialDescription: 'The social description.',
          nofollow: true,
          focusKeyword: 'kiln shelf',
        }),
        EDITOR,
      );
      expect(post).toMatchObject({
        seoTitle: 'What search sees',
        socialTitle: 'What a scroller sees',
        socialDescription: 'The social description.',
        nofollow: true,
        focusKeyword: 'kiln shelf',
      });

      // Reading it back gives the same values, not the defaults.
      expect(await admin.get(post.id)).toMatchObject({
        socialTitle: 'What a scroller sees',
        nofollow: true,
        focusKeyword: 'kiln shelf',
      });

      // The public read model carries what renders and nothing more: the
      // keyword is the desk's note to itself.
      await admin.setStatus(post.id, 'PUBLISHED', new Date(Date.now() - 60_000), EDITOR, 'blog.post.publish');
      const seen = await store.getPublishedBySlug('seo-fields', new Date());
      expect(seen).toMatchObject({ socialTitle: 'What a scroller sees', nofollow: true });
      expect(seen).not.toHaveProperty('focusKeyword');
    });

    it('an author keeps their location as typed, and a rename leaves a redirect', async () => {
      const write = (slug: string, location: string) => ({
        slug,
        name: 'Maya Ortiz',
        role: 'Studio operations writer',
        location,
        bio: '',
        avatarUrl: null,
      });

      const a = await admin.createAuthor(write('maya', 'Kolkata, West Bengal'), EDITOR);
      // The slug is the only field that is a URL, so the only one lower-cased.
      expect(a.location).toBe('Kolkata, West Bengal');
      expect(a.role).toBe('Studio operations writer');
      expect(await store.findAuthorRedirect('maya')).toBeNull();

      const renamed = await admin.updateAuthor(a.id, write('maya-ortiz', 'Kolkata, West Bengal'), EDITOR);
      expect(renamed!.location).toBe('Kolkata, West Bengal');
      expect(await store.findAuthorRedirect('maya')).toBe('maya-ortiz');

      // Renamed back: that address is the author's own again, not a redirect
      // pointing at itself.
      await admin.updateAuthor(a.id, write('maya', ''), EDITOR);
      expect(await store.findAuthorRedirect('maya')).toBeNull();
      expect(await store.findAuthorRedirect('maya-ortiz')).toBe('maya');

      // Clearing the location empties it rather than keeping the old value.
      expect((await admin.listAuthors()).find((x) => x.id === a.id)!.location).toBe('');
    });
  });
}
