import type { Pool } from 'pg';
import { PUBLIC_SHOP_SQL } from '../../../shared/catalog-exclusions';

/**
 * 소비자 회원(앱·웹)이 쓰는 사장님 계정.
 * 운영팀이 회원에게 직접 연결한 계정(consumer_id)이나, 같은 소셜 계정으로 사장님 웹에 가입한 계정을 찾는다.
 * 소셜 ID는 제공사가 확인해 준 값이고 앱·웹·사장님 웹이 같은 제공사 앱을 쓰므로 같은 사람으로 본다.
 * 공개 중인 파트너샵이 연결된 계정을 먼저 고른다.
 */
export async function findMemberOwner(
  db: Pick<Pool, 'query'>, userId: string,
): Promise<{ id: string; shop_id: string | null } | undefined> {
  const { rows } = await db.query(
    `SELECT o.id, s.id AS shop_id FROM owner_accounts o
       JOIN users u ON u.id = $1 AND u.status IS DISTINCT FROM 'banned'
       LEFT JOIN (SELECT id FROM shops WHERE is_partner AND ${PUBLIC_SHOP_SQL}) s ON s.id = o.shop_id
      WHERE o.consumer_id = u.id OR o.id IN (
        SELECT os.owner_id FROM owner_social_accounts os
          JOIN user_social_accounts us ON us.social_provider = os.social_provider AND us.social_id = os.social_id
         WHERE us.user_id = u.id)
      ORDER BY (s.id IS NOT NULL) DESC, (o.consumer_id IS NOT NULL), o.created_at, o.id LIMIT 1`,
    [userId],
  );
  return rows[0];
}
