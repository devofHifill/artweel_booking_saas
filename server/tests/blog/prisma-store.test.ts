import { afterAll, beforeAll } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { prismaBlogStore } from '../../src/modules/blog/adapters/prisma';
import { resetDb } from '../helpers/fixtures';
import { runBlogStoreContract, type ContractFixture } from './store-contract';

/** The Prisma adapter against the shared store contract. */

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

export async function seedPrismaBlog(fixture: ContractFixture) {
  const ids = new Map<string, string>();
  for (const a of fixture.authors) {
    ids.set(`author:${a.key}`, (await prisma.blogAuthor.create({ data: { slug: a.slug, name: a.name } })).id);
  }
  for (const c of fixture.categories) {
    ids.set(`category:${c.key}`, (await prisma.blogCategory.create({ data: { slug: c.slug, name: c.name } })).id);
  }
  for (const t of fixture.tags) {
    ids.set(`tag:${t.key}`, (await prisma.blogTag.create({ data: { slug: t.slug, name: t.name } })).id);
  }
  for (const p of fixture.posts) {
    const post = await prisma.blogPost.create({
      data: {
        slug: p.slug,
        title: p.title,
        status: p.status,
        publishedAt: p.publishedAt,
        noindex: p.noindex ?? false,
        contentHtml: `<p>${p.title} body</p>`,
        authorId: p.author ? ids.get(`author:${p.author}`) : null,
        categoryId: p.category ? ids.get(`category:${p.category}`) : null,
        tags: { create: (p.tags ?? []).map((t) => ({ tagId: ids.get(`tag:${t}`)! })) },
      },
    });
    for (const fromSlug of p.oldSlugs ?? []) {
      await prisma.blogRedirect.create({ data: { fromSlug, postId: post.id } });
    }
  }
}

runBlogStoreContract('prisma', () => prismaBlogStore(prisma), seedPrismaBlog, resetDb);
