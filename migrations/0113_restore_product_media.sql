-- 0113_restore_product_media.sql
--
-- Restore the dish-photo links that 0112 destroyed on D1.
--
-- 0112 (multi-tenancy) rebuilds every table with the SQLite pattern
-- "copy to X__tenant_new, DROP TABLE X, recreate X, copy back". It opens
-- with `PRAGMA foreign_keys = OFF;` to keep the DROPs from cascading, but
-- that pragma is a no-op inside a transaction, and D1 runs each migration
-- in one. (defer_foreign_keys does not help either: it defers constraint
-- CHECKS, not ON DELETE CASCADE actions.) So on D1 every `DROP TABLE`
-- does an implicit DELETE that cascades into the child rows — product_media
-- among them (product_id REFERENCES products(id) ON DELETE CASCADE). The
-- image bytes live in media_files, which is a parent and survives; only the
-- product -> image links in product_media were lost, which is why the live
-- menu went imageless.
--
-- The seeded photos carry their product id inside the media_files id
-- ("dish-<productId>-<10 hex>.jpg"), so the links rebuild straight from the
-- surviving media_files with no lookup table. This mirrors seedPhotos() in
-- server/database.mjs: one 'seed-<fileId>' row per dish that still has no
-- media, url '/media/<fileId>'. It is idempotent (INSERT OR IGNORE on the
-- primary key, plus the NOT EXISTS guard), so it is a no-op once the links
-- are back, and it also re-links a fresh D1, which hits the same 0112 wipe.
--
-- Scope: this restores only the seeded dish photos (ids beginning "dish-").
-- Any photo the owner uploaded by hand had a non-"dish-" media id and its
-- link is not reconstructable from code; those bytes survive in media_files
-- but must be re-attached in the back office.

INSERT OR IGNORE INTO product_media (id, tenant_id, product_id, type, url, poster_url, sort_order, created_at)
SELECT
  'seed-' || mf.id,
  't_default',
  substr(mf.id, 6, length(mf.id) - 20),
  'image',
  '/media/' || mf.id,
  NULL,
  0,
  '2026-11-30T00:00:00.000Z'
FROM media_files mf
WHERE mf.id LIKE 'dish-%'
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = substr(mf.id, 6, length(mf.id) - 20))
  AND NOT EXISTS (SELECT 1 FROM product_media pm WHERE pm.product_id = substr(mf.id, 6, length(mf.id) - 20));
