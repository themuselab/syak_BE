import type { Pool } from 'pg';

/**
 * 계정 하나에 매장 여러 곳을 연동하는 표(해제 이력 포함)와 공개 뷰. db/migration_owner_shops.sql 과 같은 내용이므로 함께 고친다.
 * owner_accounts.shop_id는 "마지막으로 본 매장"이다. 이전 버전으로 되돌려도 그 매장은 계속 쓸 수 있다.
 * 표가 없던 때 연결된 계정은 legacy로 옮긴다. shops 행은 동기화가 다시 만들 수 있어 외래 키를 두지 않는다.
 */
export const OWNER_SHOPS_MIGRATION_SQL = `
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
`;

/** 전부 성공하거나 전부 취소한다. 잠금을 오래 기다려 다른 요청을 막지 않도록 5초에서 끊고 다시 시도한다. */
export async function ensureOwnerShops(pool: Pool, attempts = 3): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(OWNER_SHOPS_MIGRATION_SQL);
      await client.query('COMMIT');
      return;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (attempt >= attempts) throw err;
    } finally {
      client.release();
    }
  }
}
