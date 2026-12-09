-- The SEO panel's remaining fields (BookAIHub Blog CMS requirements, §4):
-- separate Open Graph / X card text, a follow-nofollow setting of its own,
-- and a focus keyword that belongs to the post rather than to one writer's
-- browser.
--
-- All four default to empty or false, so every existing post keeps exactly the
-- tags it renders today.

ALTER TABLE "blog_posts" ADD COLUMN "social_title" TEXT NOT NULL DEFAULT '';
ALTER TABLE "blog_posts" ADD COLUMN "social_description" TEXT NOT NULL DEFAULT '';
ALTER TABLE "blog_posts" ADD COLUMN "nofollow" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "blog_posts" ADD COLUMN "focus_keyword" TEXT NOT NULL DEFAULT '';
