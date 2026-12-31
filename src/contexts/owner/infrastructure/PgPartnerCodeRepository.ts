import { Pool, PoolClient } from 'pg';
import {
  IPartnerCodeRepository, RedeemPolicy, RedeemResult, ShopLinkState,
} from '../ports/IPartnerCodeRepository';

export class PgPartnerCodeRepository implements IPartnerCodeRepository {
  constructor(private readonly pool: Pool) {}

  async exists(code: string): Promise<boolean> {
    const { rows } = await this.pool.query('SELECT 1 FROM partner_codes WHERE code = $1', [code]);
    return rows.length > 0;
  }

  async findShop(shopId: string): Promise<ShopLinkState | null> {
    const { rows } = await this.pool.query(
      `SELECT s.id, s.name, coalesce(s.detail->>'roadAddress', s.gu) AS address, s.category,
              s.representative_image, s.is_partner,
              EXISTS (SELECT 1 FROM owner_accounts o WHERE o.shop_id = s.id) AS linked
         FROM shops s WHERE s.id = $1`,
      [shopId],
    );
    if (!rows[0]) return null;
    return {
      shopId:    rows[0].id,
      name:      rows[0].name,
      address:   rows[0].address ?? null,
      category:  rows[0].category ?? null,
      imageUrl:  rows[0].representative_image ?? null,
      isPartner: rows[0].is_partner === true,
      linked:    rows[0].linked,
    };
  }

  async replaceForShop(code: string, shopId: string, expiresAt: Date, email: string | null): Promise<void> {
    await this.transaction(async (client) => {
      // 같은 샵에 동시에 발급해도 유효한 코드가 하나만 남도록 샵 행을 잠근다.
      await client.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [shopId]);
      await client.query(
        'UPDATE partner_codes SET expires_at = now() WHERE shop_id = $1 AND NOT used AND expires_at > now()',
        [shopId],
      );
      await client.query(
        'INSERT INTO partner_codes (code, shop_id, expires_at, email) VALUES ($1, $2, $3, $4)',
        [code, shopId, expiresAt, email],
      );
    });
  }

  async recordMail(code: string, status: 'sent' | 'failed'): Promise<void> {
    await this.pool.query('UPDATE partner_codes SET mail_status = $2 WHERE code = $1', [code, status]);
  }

  async redeem(ownerId: string, code: string, policy: RedeemPolicy): Promise<RedeemResult> {
    return this.transaction(async (client): Promise<RedeemResult> => {
      // 계정 행을 잠가 동시에 여러 코드를 넣어 횟수 제한을 넘는 것을 막는다.
      const { rows: [owner] } = await client.query(
        `SELECT shop_id, code_fail_count, code_locked_until, code_locked_until > now() AS locked
           FROM owner_accounts WHERE id = $1 FOR UPDATE`,
        [ownerId],
      );
      if (!owner) return { ok: false, reason: 'owner_missing' };
      if (owner.locked) return { ok: false, reason: 'locked', lockedUntil: owner.code_locked_until };

      const { rows: [found] } = await client.query(
        `SELECT shop_id, used, expires_at <= now() AS expired
           FROM partner_codes WHERE code = $1 FOR UPDATE`,
        [code],
      );
      if (!found) {
        // 잠금이 끝난 뒤의 첫 실패는 1회부터 다시 센다.
        const fails = (owner.code_locked_until ? 0 : Number(owner.code_fail_count)) + 1;
        const lock = fails >= policy.maxFails;
        const { rows: [saved] } = await client.query(
          `UPDATE owner_accounts SET code_fail_count = $2,
                  code_locked_until = CASE WHEN $3::boolean THEN now() + make_interval(mins => $4::int) END
            WHERE id = $1 RETURNING code_locked_until`,
          [ownerId, fails, lock, policy.lockMinutes],
        );
        return lock
          ? { ok: false, reason: 'locked', lockedUntil: saved.code_locked_until }
          : { ok: false, reason: 'invalid', remaining: policy.maxFails - fails };
      }

      if (owner.shop_id) {
        return { ok: false, reason: owner.shop_id === found.shop_id ? 'already_mine' : 'account_linked' };
      }
      if (found.used) return { ok: false, reason: 'used' };
      if (found.expired) return { ok: false, reason: 'expired' };

      // 다른 연동과 겹치지 않게 샵 행을 잠근 뒤 확인한다. 연결된 샵은 파트너샵이 되고,
      // partner_synced_at을 비워 매시간 동기화가 상세를 새로 받게 한다.
      await client.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [found.shop_id]);
      const { rows: taken } = await client.query(
        'SELECT 1 FROM owner_accounts WHERE shop_id = $1', [found.shop_id],
      );
      if (taken.length) return { ok: false, reason: 'shop_taken' };

      await client.query(
        `UPDATE owner_accounts SET shop_id = $2, code_fail_count = 0, code_locked_until = NULL WHERE id = $1`,
        [ownerId, found.shop_id],
      );
      await client.query(
        'UPDATE partner_codes SET used = TRUE, used_by = $2, used_at = now() WHERE code = $1',
        [code, ownerId],
      );
      await client.query(
        `UPDATE shops SET is_partner = true, partner_synced_at = NULL
          WHERE id = $1 AND is_partner IS DISTINCT FROM true`,
        [found.shop_id],
      );
      return { ok: true, shopId: found.shop_id };
    }).catch((err: { code?: string }) => {
      // 입점 심사 승인 등 다른 경로가 같은 순간에 샵을 연결한 경우(샵당 계정 1개 고유 인덱스)
      if (err.code === '23505') return { ok: false, reason: 'shop_taken' } as const;
      throw err;
    });
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
