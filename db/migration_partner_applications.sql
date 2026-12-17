CREATE TABLE IF NOT EXISTS partner_applications (
 id uuid PRIMARY KEY,
 owner_id uuid NOT NULL REFERENCES owner_accounts(id) ON DELETE CASCADE,
 shop_id text NOT NULL REFERENCES shops(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 terms_version text NOT NULL,
 payload text,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 reason text,
 reviewed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_application ON partner_applications(owner_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS applications_by_date ON partner_applications(created_at DESC);
