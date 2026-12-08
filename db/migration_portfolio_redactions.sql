-- Run before deploying the redaction-aware portfolio API.
-- Insert only after visual review and explicit approval of the transformed image. The source
-- catalog rows and SHA identity remain unchanged; collectors do not own this table.
CREATE TABLE IF NOT EXISTS catalog_portfolio_redactions (
  shop_id text NOT NULL CHECK (shop_id ~ '^[0-9]{1,24}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  output_sha256 text NOT NULL CHECK (output_sha256 ~ '^[a-f0-9]{64}$'),
  s3_bucket text NOT NULL,
  s3_key text NOT NULL,
  approved_by text NOT NULL CHECK (length(btrim(approved_by)) > 0),
  approved_at timestamptz NOT NULL,
  PRIMARY KEY (shop_id, source_sha256),
  CHECK (source_sha256 <> output_sha256),
  CHECK (s3_key = 'catalog-portfolios/redacted/' || shop_id || '/' || source_sha256 || '/' || output_sha256 || '.jpg')
);
COMMENT ON TABLE catalog_portfolio_redactions IS
  'Visually reviewed, explicitly approved privacy derivatives. Do not populate from automatic face detection alone.';
