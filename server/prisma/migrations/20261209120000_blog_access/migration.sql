-- Blog Phase 2 (BLOG-PLAN.md): revisions and blog-only access for writers/editors.

CREATE TYPE "BlogRole" AS ENUM ('WRITER', 'EDITOR');

CREATE TABLE "blog_revisions" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "content_html" TEXT NOT NULL,
    "saved_by_user_id" UUID NOT NULL,
    "saved_by_email" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_revisions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "blog_access" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "BlogRole" NOT NULL,
    "granted_by_user_id" UUID,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "blog_access_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "blog_revisions_post_id_created_at_idx" ON "blog_revisions"("post_id", "created_at");

CREATE INDEX "blog_access_user_id_idx" ON "blog_access"("user_id");

ALTER TABLE "blog_revisions" ADD CONSTRAINT "blog_revisions_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "blog_access" ADD CONSTRAINT "blog_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One LIVE grant per user; revoked rows are kept as the record.
CREATE UNIQUE INDEX "blog_access_user_id_live_key" ON "blog_access"("user_id") WHERE "revoked_at" IS NULL;
