-- The tracking and verification settings are stored as one more editable
-- "site file": a JSON object in site_files.content, keyed TRACKING, with the
-- same history, rollback and "no row means the built-in default" behaviour as
-- robots.txt. No new table, and no row is inserted here, so the site keeps
-- serving exactly the Search Console tag it served before until somebody
-- saves in the dashboard.
--
-- Safe inside a transaction on PostgreSQL 12+ as long as the new value is not
-- used in the same transaction; nothing below uses it.
ALTER TYPE "SiteFileKey" ADD VALUE 'TRACKING';
