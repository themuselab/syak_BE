import type { Pool, PoolClient } from 'pg';
import { PUBLIC_SHOP_SQL } from '../../../shared/catalog-exclusions';
import { IOwnerShopRepository, OwnerShop } from '../ports/IOwnerShopRepository';

type Db = Pick<Pool, 'query'>;
export type LinkedVia = 'code' | 'grant' | 'application';
export interface OwnerContext { id: string; shop_id: string | null }

const PUBLIC_PARTNERS = `(SELECT id FROM shops WHERE is_partner AND ${PUBLIC_SHOP_SQL})`;
/** 이 계정에서 쓸 매장 하나: 요청한 매장, 없으면 마지막으로 본 매장, 그것도 없으면 먼저 연동한 매장 */
const currentShop = (requested: string, publicOnly: boolean) => `LEFT JOIN LATERAL (
  SELECT l.shop_id FROM owner_shops l ${publicOnly ? `JOIN ${PUBLIC_PARTNERS} p ON p.id = l.shop_id` : ''}
   WHERE l.owner_id = o.id AND l.unlinked_at IS NULL AND (${requested}::text IS NULL OR l.shop_id = ${requested})
   ORDER BY (l.shop_id IS NOT DISTINCT FROM o.shop_id) DESC, l.linked_at, l.shop_id LIMIT 1) s ON true`;

/** 사장님 웹에 로그인한 계정 */
export async function findOwnerContext(db: Db, ownerId: string, shopId: string | null = null): Promise<OwnerContext | undefined> {
  const { rows } = await db.query(
    `SELECT o.id, s.shop_id FROM owner_accounts o ${currentShop('$2', false)}
      WHERE o.id = $1 AND o.consumer_id IS NULL`,
    [ownerId, shopId],
  );
  return rows[0];
}

/**
 * 소비자 회원(앱·웹)이 쓰는 사장님 계정.
 * 운영팀이 회원에게 직접 연결한 계정(consumer_id)이나, 같은 소셜 계정으로 사장님 웹에 가입한 계정을 찾는다.
 * 소셜 ID는 제공사가 확인해 준 값이고 앱·웹·사장님 웹이 같은 제공사 앱을 쓰므로 같은 사람으로 본다.
 * 공개 중인 파트너샵이 연결된 계정을 먼저 고른다.
 */
export async function findMemberOwner(db: Db, userId: string, shopId: string | null = null): Promise<OwnerContext | undefined> {
  const { rows } = await db.query(
    `SELECT o.id, s.shop_id FROM owner_accounts o
       JOIN users u ON u.id = $1 AND u.status IS DISTINCT FROM 'banned'
       ${currentShop('$2', true)}
      WHERE o.consumer_id = u.id OR o.id IN (
        SELECT os.owner_id FROM owner_social_accounts os
          JOIN user_social_accounts us ON us.social_provider = os.social_provider AND us.social_id = os.social_id
         WHERE us.user_id = u.id)
      ORDER BY (s.shop_id IS NOT NULL) DESC, (o.consumer_id IS NOT NULL), o.created_at, o.id LIMIT 1`,
    [userId, shopId],
  );
  return rows[0];
}

/**
 * 매장을 계정에 연동하고 그 매장으로 전환한다. 트랜잭션 안에서 부른다.
 * 연결된 샵은 파트너샵이 되고, partner_synced_at을 비워 매시간 동기화가 상세를 새로 받게 한다.
 */
export async function linkShop(
  client: Pick<PoolClient, 'query'>, ownerId: string, shopId: string, via: LinkedVia,
): Promise<'linked' | 'already_mine' | 'taken' | 'no_shop'> {
  // 동시에 두 계정이 연동하지 못하게 샵 행을 잠근 뒤 확인한다.
  const { rows: shops } = await client.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [shopId]);
  if (!shops.length) return 'no_shop';
  const { rows: [active] } = await client.query(
    'SELECT owner_id FROM owner_shops WHERE shop_id = $1 AND unlinked_at IS NULL', [shopId],
  );
  if (active) return active.owner_id === ownerId ? 'already_mine' : 'taken';
  await client.query('UPDATE owner_accounts SET shop_id = NULL WHERE shop_id = $1 AND id <> $2', [shopId, ownerId]);
  await client.query('INSERT INTO owner_shops (owner_id, shop_id, linked_via) VALUES ($1, $2, $3)', [ownerId, shopId, via]);
  await client.query('UPDATE owner_accounts SET shop_id = $2 WHERE id = $1', [ownerId, shopId]);
  await client.query(
    'UPDATE shops SET is_partner = true, partner_synced_at = NULL WHERE id = $1 AND is_partner IS DISTINCT FROM true', [shopId],
  );
  return 'linked';
}

/** 매장 연동을 풀고 그 매장의 열린 빈자리만 마감한다. shopId가 없으면 모든 매장. 푼 매장 수를 돌려준다. */
export async function unlinkShops(pool: Pool, ownerId: string, shopId: string | null = null): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM owner_accounts WHERE id = $1 FOR UPDATE', [ownerId]);
    const { rows } = await client.query(
      `UPDATE owner_shops SET unlinked_at = now()
        WHERE owner_id = $1 AND unlinked_at IS NULL AND ($2::text IS NULL OR shop_id = $2) RETURNING shop_id`,
      [ownerId, shopId],
    );
    if (rows.length) {
      await client.query(
        `UPDATE slots SET status = 'expired'
          WHERE owner_id = $1 AND shop_id = ANY($2::text[]) AND source = 'owner' AND status IN ('waiting','notified')`,
        [ownerId, rows.map(row => row.shop_id)],
      );
      // 보고 있던 매장이 풀렸으면 남은 매장으로 옮긴다.
      await client.query(
        `UPDATE owner_accounts o SET shop_id = (
            SELECT l.shop_id FROM owner_shops l WHERE l.owner_id = o.id AND l.unlinked_at IS NULL
             ORDER BY (l.shop_id = o.shop_id) DESC, l.linked_at, l.shop_id LIMIT 1)
          WHERE o.id = $1`,
        [ownerId],
      );
    }
    await client.query('COMMIT');
    return rows.length;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export class PgOwnerShopRepository implements IOwnerShopRepository {
  constructor(private readonly pool: Db) {}

  async list(ownerId: string, publicOnly: boolean): Promise<OwnerShop[]> {
    const { rows } = await this.pool.query(
      `SELECT l.shop_id AS "shopId", COALESCE(s.name, '이름 없는 매장') AS name,
              COALESCE(s.detail->>'roadAddress', s.gu) AS address, s.representative_image AS "imageUrl"
         FROM owner_shops l ${publicOnly ? `JOIN ${PUBLIC_PARTNERS} p ON p.id = l.shop_id` : ''}
         LEFT JOIN shops s ON s.id = l.shop_id
        WHERE l.owner_id = $1 AND l.unlinked_at IS NULL ORDER BY l.linked_at, l.shop_id`,
      [ownerId],
    );
    return rows;
  }

  async select(ownerId: string, shopId: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      `UPDATE owner_accounts o SET shop_id = l.shop_id FROM owner_shops l
        WHERE o.id = $1 AND l.owner_id = o.id AND l.shop_id = $2 AND l.unlinked_at IS NULL RETURNING o.id`,
      [ownerId, shopId],
    );
    return rows.length > 0;
  }
}
