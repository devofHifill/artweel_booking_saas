-- robots.txt, llms.txt and the sitemap's exclusion list, editable from the
-- dashboard instead of needing a deploy (BookAIHub Blog CMS requirements, §6).
--
-- No rows are inserted. A file with no row serves its built-in default, so
-- this migration changes nothing that anyone can observe until somebody saves.

CREATE TYPE "SiteFileKey" AS ENUM ('ROBOTS', 'LLMS', 'SITEMAP_EXCLUSIONS');

CREATE TABLE "site_files" (
    "key" "SiteFileKey" NOT NULL,
    "content" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by_email" TEXT NOT NULL,

    CONSTRAINT "site_files_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "site_file_revisions" (
    "id" UUID NOT NULL,
    "key" "SiteFileKey" NOT NULL,
    "content" TEXT NOT NULL,
    "saved_by_email" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_file_revisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "site_file_revisions_key_created_at_idx" ON "site_file_revisions"("key", "created_at");

ALTER TABLE "site_file_revisions" ADD CONSTRAINT "site_file_revisions_key_fkey" FOREIGN KEY ("key") REFERENCES "site_files"("key") ON DELETE CASCADE ON UPDATE CASCADE;
