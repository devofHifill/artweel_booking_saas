import { beforeEach, describe, expect, it } from 'vitest';
import type { BlogPostStatus, BlogStore } from '../../src/modules/blog/core/types';

/**
 * What every BlogStore must do, whatever database is behind it.
 *
 * Portable with the core: a new adapter (Mongoose, another Prisma schema)
 * proves itself by running this with its own `seed`. The seed receives a
 * database-neutral fixture and writes it however the adapter stores things.
 */

export interface ContractFixture {
  authors: { key: string; slug: string; name: string }[];
  categories: { key: string; slug: string; name: string }[];
  tags: { key: string; slug: string; name: string }[];
  posts: {
    key: string;
    slug: string;
    title: string;
    status: BlogPostStatus;
    publishedAt: Date | null;
    author?: string;
    category?: string;
    tags?: string[];
    noindex?: boolean;
    oldSlugs?: string[];
  }[];
}

export const NOW = new Date('2026-06-15T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 24 * 3600 * 1000);

export const FIXTURE: ContractFixture = {
  authors: [
    { key: 'maya', slug: 'maya', name: 'Maya' },
    { key: 'idle', slug: 'idle', name: 'Never published' },
  ],
  categories: [
    { key: 'pricing', slug: 'pricing', name: 'Pricing' },
    { key: 'ops', slug: 'ops', name: 'Operations' },
    { key: 'empty', slug: 'empty', name: 'Empty' },
  ],
  tags: [
    { key: 'kiln', slug: 'kiln', name: 'Kiln' },
    { key: 'wheel', slug: 'wheel', name: 'Wheel' },
  ],
  posts: [
    { key: 'a', slug: 'oldest', title: 'Oldest', status: 'PUBLISHED', publishedAt: day(-30), author: 'maya', category: 'pricing', tags: ['kiln'], oldSlugs: ['first-name'] },
    { key: 'b', slug: 'middle', title: 'Middle', status: 'PUBLISHED', publishedAt: day(-10), author: 'maya', category: 'ops', tags: ['kiln', 'wheel'] },
    { key: 'c', slug: 'newest', title: 'Newest', status: 'PUBLISHED', publishedAt: day(-1), category: 'pricing' },
    { key: 'd', slug: 'hidden', title: 'Noindex', status: 'PUBLISHED', publishedAt: day(-2), noindex: true },
    { key: 's', slug: 'scheduled', title: 'Scheduled', status: 'PUBLISHED', publishedAt: day(3), author: 'idle', category: 'empty', oldSlugs: ['sched-old'] },
    { key: 'x', slug: 'draft', title: 'Draft', status: 'DRAFT', publishedAt: null, category: 'empty' },
    { key: 'y', slug: 'archived', title: 'Archived', status: 'ARCHIVED', publishedAt: day(-40), category: 'empty' },
  ],
};

export function runBlogStoreContract(
  name: string,
  make: () => BlogStore,
  seed: (fixture: ContractFixture) => Promise<void>,
  reset: () => Promise<void>,
) {
  describe(`BlogStore contract: ${name}`, () => {
    let store: BlogStore;

    beforeEach(async () => {
      await reset();
      await seed(FIXTURE);
      store = make();
    });

    it('lists only published posts whose time has come, newest first', async () => {
      const { items, total } = await store.listPublished({ page: 1, perPage: 10 }, NOW);
      expect(items.map((p) => p.slug)).toEqual(['newest', 'hidden', 'middle', 'oldest']);
      expect(total).toBe(4);
    });

    it('a scheduled post appears once its time comes', async () => {
      const later = new Date(NOW.getTime() + 4 * 24 * 3600 * 1000);
      const { items } = await store.listPublished({ page: 1, perPage: 10 }, later);
      expect(items[0]!.slug).toBe('scheduled');
      expect(await store.getPublishedBySlug('scheduled', NOW)).toBeNull();
      expect(await store.getPublishedBySlug('scheduled', later)).not.toBeNull();
    });

    it('pages', async () => {
      const p2 = await store.listPublished({ page: 2, perPage: 3 }, NOW);
      expect(p2.items.map((p) => p.slug)).toEqual(['oldest']);
      expect(p2.total).toBe(4);
    });

    it('filters by category, tag and author', async () => {
      const cat = await store.getCategoryBySlug('pricing');
      const tag = await store.getTagBySlug('wheel');
      const author = await store.getAuthorBySlug('maya');
      expect((await store.listPublished({ page: 1, perPage: 10, categoryId: cat!.id }, NOW)).items.map((p) => p.slug)).toEqual(['newest', 'oldest']);
      expect((await store.listPublished({ page: 1, perPage: 10, tagId: tag!.id }, NOW)).items.map((p) => p.slug)).toEqual(['middle']);
      expect((await store.listPublished({ page: 1, perPage: 10, authorId: author!.id }, NOW)).items.map((p) => p.slug)).toEqual(['middle', 'oldest']);
    });

    it('never returns drafts or archived posts by slug', async () => {
      expect(await store.getPublishedBySlug('draft', NOW)).toBeNull();
      expect(await store.getPublishedBySlug('archived', NOW)).toBeNull();
      expect(await store.getPublishedBySlug('nope', NOW)).toBeNull();
    });

    it('returns a full post with its relations', async () => {
      const post = await store.getPublishedBySlug('middle', NOW);
      expect(post).toMatchObject({ slug: 'middle', title: 'Middle', noindex: false, faqs: [] });
      expect(post!.author?.slug).toBe('maya');
      expect(post!.category?.slug).toBe('ops');
      expect(post!.tags.map((t) => t.slug).sort()).toEqual(['kiln', 'wheel']);
    });

    it('resolves an old slug to the current one', async () => {
      expect(await store.findRedirect('first-name')).toBe('oldest');
      expect(await store.findRedirect('never-existed')).toBeNull();
    });

    it('related prefers the same category, then shared tags, never itself or hidden posts', async () => {
      const oldest = (await store.getPublishedBySlug('oldest', NOW))!;
      const related = await store.related(oldest, 3, NOW);
      expect(related.map((p) => p.slug)).toEqual(['newest', 'middle', 'hidden']);
      expect(related.find((p) => p.slug === 'scheduled')).toBeUndefined();
    });

    it('lists only categories with something public in them', async () => {
      const cats = await store.listActiveCategories(NOW);
      expect(cats.map((c) => c.slug)).toEqual(['ops', 'pricing']);
    });

    it('sitemap leaves out noindex, scheduled and unpublished posts and empty archives', async () => {
      const map = await store.sitemap(NOW);
      expect(map.posts.map((p) => p.slug).sort()).toEqual(['middle', 'newest', 'oldest']);
      expect(map.categories.map((c) => c.slug).sort()).toEqual(['ops', 'pricing']);
      expect(map.authors.map((a) => a.slug)).toEqual(['maya']);
    });
  });
}
