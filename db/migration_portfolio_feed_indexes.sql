-- Run each statement outside a transaction before enabling CONSUMER_V2.
-- Additive indexes only; ingestion continues and no source records are rewritten.
CREATE INDEX CONCURRENTLY IF NOT EXISTS portfolio_images_shop_latest_idx
  ON catalog_portfolio_images (shop_id, archived_at DESC, post_code, sha256);
CREATE INDEX CONCURRENTLY IF NOT EXISTS portfolio_candidates_selected_idx
  ON catalog_portfolio_candidates (shop_id, post_code, slide, sha256)
  WHERE review_status='selected';
CREATE INDEX CONCURRENTLY IF NOT EXISTS portfolio_work_types_lookup_idx
  ON catalog_portfolio_work_types (shop_id, post_code, slide, sha256) INCLUDE (work_type);
