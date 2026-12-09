-- An author gets a real location, and an author page keeps its old addresses
-- working after a rename.
--
-- Why this exists: the editor labelled the author's URL slug "Address", so the
-- field meant for a web address collected a postal one. Renaming those slugs to
-- something sensible breaks whatever already links to them, hence the redirect
-- table alongside the new column.

ALTER TABLE "blog_authors" ADD COLUMN "location" TEXT NOT NULL DEFAULT '';

CREATE TABLE "blog_author_redirects" (
    "id" UUID NOT NULL,
    "from_slug" TEXT NOT NULL,
    "author_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_author_redirects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "blog_author_redirects_from_slug_key" ON "blog_author_redirects"("from_slug");

ALTER TABLE "blog_author_redirects" ADD CONSTRAINT "blog_author_redirects_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "blog_authors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
