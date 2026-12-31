-- 계정 하나에 매장 여러 곳 연동. 서버가 기동할 때 실행하는 ownerShopsMigration.ts 와 같은 내용이다.
CREATE TABLE IF NOT EXISTS owner_shops (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owner_accounts(id) ON DELETE CASCADE,
  shop_id     TEXT NOT NULL,
  linked_via  TEXT NOT NULL CHECK (linked_via IN ('code','grant','application','legacy')),
  linked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  unlinked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS owner_shops_active ON owner_shops(shop_id) WHERE unlinked_at IS NULL;
CREATE INDEX IF NOT EXISTS owner_shops_by_owner ON owner_shops(owner_id);
ALTER TABLE owner_accounts ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
INSERT INTO owner_shops (owner_id, shop_id, linked_via)
  SELECT id, shop_id, 'legacy' FROM owner_accounts WHERE shop_id IS NOT NULL
  ON CONFLICT (shop_id) WHERE unlinked_at IS NULL DO NOTHING;
CREATE OR REPLACE VIEW partner_public_photos AS
 SELECT p.*,s.name AS treatment_name,s.price AS treatment_price
 FROM partner_photos p JOIN owner_shops o ON o.owner_id=p.owner_id AND o.shop_id=p.shop_id AND o.unlinked_at IS NULL
 JOIN shops sh ON sh.id=p.shop_id AND sh.is_partner=true
 LEFT JOIN partner_services s ON s.id=p.service_id AND s.owner_id=p.owner_id
 WHERE p.status='approved';
CREATE OR REPLACE VIEW partner_live_slots AS
 SELECT sl.* FROM slots sl JOIN owner_shops o ON o.owner_id=sl.owner_id AND o.shop_id=sl.shop_id AND o.unlinked_at IS NULL
 JOIN shops s ON s.id=sl.shop_id AND s.is_partner=true
 WHERE sl.source='owner' AND sl.status IN ('waiting','notified')
 AND sl.date=(now() AT TIME ZONE 'Asia/Seoul')::date AND sl.start_time>(now() AT TIME ZONE 'Asia/Seoul')::time;
