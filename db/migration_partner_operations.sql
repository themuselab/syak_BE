BEGIN;
ALTER TABLE owner_accounts ADD COLUMN IF NOT EXISTS consumer_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE;
CREATE TABLE IF NOT EXISTS partner_services (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES owner_accounts ON DELETE CASCADE,
 shop_id text NOT NULL REFERENCES shops(id), name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
 price int NOT NULL CHECK(price BETWEEN 1 AND 100000000), UNIQUE(owner_id,shop_id,name)
);
ALTER TABLE slots ADD COLUMN IF NOT EXISTS service_price int CHECK(service_price BETWEEN 1 AND 100000000);
ALTER TABLE slots ADD COLUMN IF NOT EXISTS discount_pct int NOT NULL DEFAULT 0 CHECK(discount_pct BETWEEN 0 AND 99);
CREATE TABLE IF NOT EXISTS partner_photos (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES owner_accounts ON DELETE CASCADE,
 shop_id text NOT NULL REFERENCES shops(id), service_id uuid REFERENCES partner_services ON DELETE SET NULL,
 digest text NOT NULL, bucket text NOT NULL, object_key text NOT NULL UNIQUE, category text NOT NULL,
 status text DEFAULT 'pending' NOT NULL CHECK(status IN ('pending','approved','rejected','deleted')),
 reason text, created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz,
 UNIQUE(owner_id,shop_id,digest)
);
CREATE INDEX IF NOT EXISTS partner_photos_queue ON partner_photos(status,created_at);
CREATE TABLE IF NOT EXISTS partner_hidden_photos (
 shop_id text NOT NULL REFERENCES shops(id), photo_id text NOT NULL, PRIMARY KEY(shop_id,photo_id)
);
CREATE INDEX IF NOT EXISTS owner_live_slots ON slots(shop_id,date,start_time) WHERE source='owner' AND status IN ('waiting','notified');
CREATE OR REPLACE VIEW partner_public_photos AS
 SELECT p.*,s.name AS treatment_name,s.price AS treatment_price
 FROM partner_photos p JOIN owner_accounts o ON o.id=p.owner_id AND o.shop_id=p.shop_id
 JOIN shops sh ON sh.id=p.shop_id AND sh.is_partner=true
 LEFT JOIN partner_services s ON s.id=p.service_id AND s.owner_id=o.id
 WHERE p.status='approved';
CREATE OR REPLACE VIEW partner_live_slots AS
 SELECT sl.* FROM slots sl JOIN owner_accounts o ON o.id=sl.owner_id AND o.shop_id=sl.shop_id
 JOIN shops s ON s.id=sl.shop_id AND s.is_partner=true
 WHERE sl.source='owner' AND sl.status IN ('waiting','notified')
 AND sl.date=(now() AT TIME ZONE 'Asia/Seoul')::date AND sl.start_time>(now() AT TIME ZONE 'Asia/Seoul')::time;
COMMIT;
