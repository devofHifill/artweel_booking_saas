-- Hand-written JSON-LD per post (BookAIHub Blog CMS requirements, §7).
--
-- Both columns default to "no custom schema", so every existing post renders
-- byte-identical structured data until somebody writes some.

CREATE TYPE "BlogSchemaMode" AS ENUM ('EXTEND', 'REPLACE');

ALTER TABLE "blog_posts" ADD COLUMN "schema_json" TEXT NOT NULL DEFAULT '';
ALTER TABLE "blog_posts" ADD COLUMN "schema_mode" "BlogSchemaMode" NOT NULL DEFAULT 'EXTEND';
