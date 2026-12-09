import type { PrismaClient } from '@prisma/client';
import { sanitizePostHtml } from '../src/modules/blog/core/sanitize';
import { readingMinutes } from '../src/modules/blog/core/text';

/**
 * Demo blog content for local development (called from demo.ts).
 *
 * Never ships: listed in .dockerignore beside demo.ts. Like demo.ts it is
 * destructive and idempotent — it deletes the posts, authors and categories
 * whose slugs it owns, then writes them again. Anything else in the blog
 * tables is left alone.
 *
 * Covers every public state: published with FAQs, a table, a CTA and a
 * contents list; a short published post; a SCHEDULED post (published, date
 * in the future); a DRAFT; and a renamed slug that must answer 301.
 */

const DAY = 24 * 3600 * 1000;

const POSTS = [
  {
    slug: 'price-pottery-class-kiln-pays',
    category: 'pricing',
    tags: ['pricing', 'pottery'],
    daysAgo: 12,
    title: 'How to price a pottery class so the kiln pays for itself',
    excerpt:
      'Most studios price by looking at the studio down the road. Start from your seats, your firing costs and your hours instead, and the number gets easier to defend.',
    metaDescription:
      'A worked method for pricing pottery classes from seats, clay, firing and instructor time, with a table you can copy and the mistakes that quietly cost studios money.',
    html: `
<p>Most studios set prices by looking at the studio down the road. That tells you what the market will bear, but not whether the class pays for the wheel, the clay and the kiln it uses. Here is a method that starts from your own numbers.</p>
<h2>Start from the seat, not the class</h2>
<p>A class is a bundle of seats. If you run eight wheels, your class can never sell more than eight places, however popular it is. Work out what each seat has to earn, then multiply.</p>
<ul><li><strong>Clay and glaze</strong> per student, per session.</li><li><strong>Firing</strong>: kiln electricity divided by the pieces in a typical load.</li><li><strong>Instructor time</strong>, including setup and clean-down.</li><li><strong>Overheads</strong>: rent and insurance spread across the hours you teach.</li></ul>
<h2>A worked example</h2>
<p>An evening wheel class for eight people, three hours, two pieces fired per student:</p>
<table><thead><tr><th>Cost</th><th>Per class</th><th>Per seat</th></tr></thead><tbody>
<tr><td>Clay and glaze</td><td>$48</td><td>$6</td></tr>
<tr><td>Firing (two loads shared)</td><td>$36</td><td>$4.50</td></tr>
<tr><td>Instructor (4 hours)</td><td>$140</td><td>$17.50</td></tr>
<tr><td>Overheads (3 hours)</td><td>$120</td><td>$15</td></tr>
<tr><td><strong>Total</strong></td><td><strong>$344</strong></td><td><strong>$43</strong></td></tr>
</tbody></table>
<p>At $43 a seat the class breaks even when it is full. Few classes are always full, so price for the occupancy you actually get: at 75% full, the same class needs about $57 a seat.</p>
<div data-cta="start-trial"></div>
<h2>Charge for the firing separately — or don't</h2>
<p>Some studios add a firing fee per piece. It is fair, but it surprises people at the end of a good evening. If you include firing in the class price, say so on the booking page: “two pieces fired and glazed” sells better than a lower number with an asterisk.</p>
<h2>Mistakes that quietly cost money</h2>
<ol><li>Pricing a private lesson at the class rate per person. A one-to-one lesson uses a whole instructor.</li><li>Forgetting the empty seats. Price for realistic occupancy, not a full room.</li><li>Refunding late cancellations in full. A clear cancellation policy protects the seat you could not resell.</li></ol>
<p>Revisit the numbers twice a year, when clay or electricity prices move, rather than when a competitor changes theirs.</p>
`,
    faqs: [
      { q: 'Should beginners pay less than experienced students?', a: 'Usually no. A beginner uses as much clay, wheel time and kiln space as anyone else, and often more of the instructor’s attention.' },
      { q: 'How often should I review my class prices?', a: 'Twice a year, or whenever clay, glaze or electricity costs move noticeably.' },
    ],
  },
  {
    slug: 'reminders-that-cut-no-shows',
    category: 'operations',
    tags: ['no-shows', 'reminders'],
    daysAgo: 4,
    title: 'Reminder messages that actually cut no-shows',
    excerpt:
      'Two reminders at the right moments do more than five at the wrong ones. What to send, when to send it, and what to put in it.',
    metaDescription:
      'When to send booking reminders, what to say in them, and how a clear reschedule link turns a no-show into a moved booking.',
    html: `
<p>An empty seat you could have resold costs you twice: the fee you did not collect and the customer you turned away. Reminders are the cheapest fix, if they arrive at the right time.</p>
<h2>Send two, not five</h2>
<p>One reminder a day or two before, while there is still time to rearrange, and one on the morning of the session. More than that reads as noise and gets ignored.</p>
<h2>Make moving easier than missing</h2>
<p>Most no-shows are people who could not come and did not want an awkward conversation. A one-tap <a href="https://example.com/reschedule">reschedule link</a> in the reminder turns many of them into moved bookings instead.</p>
<blockquote>The best reminder answers the question the customer has not asked yet: where do I park?</blockquote>
<h2>Say what to bring</h2>
<p>Old clothes, short nails, hair tied back. Practical details make the session feel real and the booking harder to forget.</p>
`,
    faqs: [],
  },
  {
    slug: 'spring-class-calendar',
    category: 'operations',
    tags: ['scheduling'],
    daysAgo: -7, // scheduled: public in a week
    title: 'Planning your spring class calendar',
    excerpt: 'Scheduled post — must not appear anywhere until its date.',
    metaDescription: '',
    html: '<p>Scheduled content.</p>',
    faqs: [],
  },
  {
    slug: 'draft-glaze-safety',
    category: 'pottery',
    tags: ['pottery'],
    daysAgo: null, // draft
    title: 'Glaze safety for small studios (draft)',
    excerpt: 'Draft — must never be public.',
    metaDescription: '',
    html: '<p>Draft content.</p>',
    faqs: [],
  },
] as const;

const CATEGORIES = [
  { slug: 'pricing', name: 'Pricing', description: 'Setting prices that cover your costs and fill your classes.' },
  { slug: 'operations', name: 'Operations', description: 'Scheduling, reminders and the day-to-day of running sessions.' },
  { slug: 'pottery', name: 'Pottery studios', description: 'Writing for ceramics studios: wheels, kilns and firing.' },
];

const TAGS: Record<string, string> = {
  pricing: 'Pricing',
  pottery: 'Pottery',
  'no-shows': 'No-shows',
  reminders: 'Reminders',
  scheduling: 'Scheduling',
};

const AUTHOR = {
  slug: 'maya-ortiz',
  name: 'Maya Ortiz',
  role: 'Studio operations writer',
  location: 'Asheville, North Carolina',
  bio: 'Demo author. Writes about pricing and scheduling for small class-based businesses.',
};

export async function buildBlogDemo(prisma: PrismaClient) {
  const now = Date.now();

  await prisma.blogPost.deleteMany({ where: { slug: { in: POSTS.map((p) => p.slug) } } });
  await prisma.blogCategory.deleteMany({ where: { slug: { in: CATEGORIES.map((c) => c.slug) } } });
  await prisma.blogTag.deleteMany({ where: { slug: { in: Object.keys(TAGS) } } });
  await prisma.blogAuthor.deleteMany({ where: { slug: AUTHOR.slug } });

  const author = await prisma.blogAuthor.create({ data: AUTHOR });
  const categories = new Map<string, string>();
  for (const c of CATEGORIES) {
    categories.set(c.slug, (await prisma.blogCategory.create({ data: c })).id);
  }
  const tags = new Map<string, string>();
  for (const [slug, name] of Object.entries(TAGS)) {
    tags.set(slug, (await prisma.blogTag.create({ data: { slug, name } })).id);
  }

  for (const p of POSTS) {
    const contentHtml = sanitizePostHtml(p.html);
    const post = await prisma.blogPost.create({
      data: {
        slug: p.slug,
        title: p.title,
        excerpt: p.excerpt,
        metaDescription: p.metaDescription,
        contentHtml,
        readingMinutes: readingMinutes(contentHtml),
        status: p.daysAgo === null ? 'DRAFT' : 'PUBLISHED',
        publishedAt: p.daysAgo === null ? null : new Date(now - p.daysAgo * DAY),
        authorId: author.id,
        categoryId: categories.get(p.category)!,
        faqs: p.faqs as unknown as object,
        tags: { create: p.tags.map((t) => ({ tagId: tags.get(t)! })) },
      },
    });
    if (p.slug === 'price-pottery-class-kiln-pays') {
      await prisma.blogRedirect.create({ data: { fromSlug: 'pricing-pottery-classes', postId: post.id } });
    }
  }

  return { posts: POSTS.length, published: POSTS.filter((p) => p.daysAgo !== null && p.daysAgo > 0).length };
}
