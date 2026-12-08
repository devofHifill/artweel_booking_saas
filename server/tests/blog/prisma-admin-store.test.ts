import { afterAll, beforeAll } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { prismaBlogAdminStore, prismaBlogStore } from '../../src/modules/blog/adapters/prisma';
import { resetDb } from '../helpers/fixtures';
import { runBlogAdminStoreContract } from './admin-store-contract';

/** The Prisma adapter against the shared admin-store contract. */

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

runBlogAdminStoreContract('prisma', {
  make: (audit) => ({
    admin: prismaBlogAdminStore(prisma, { audit: async (_tx, e) => audit(e) }),
    store: prismaBlogStore(prisma),
  }),
  reset: resetDb,
  missingId: '00000000-0000-4000-8000-00000000dead',
});
