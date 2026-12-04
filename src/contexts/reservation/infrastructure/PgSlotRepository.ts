import { Pool } from 'pg';
import { ISlotRepository } from '../ports/ISlotRepository';
import { Slot, SlotSearchQuery, ShopWithSlots } from '../domain/Slot';
import { ICacheService } from '../../../shared/cache/ICacheService';
import { isExcludedShop } from '../../../shared/catalog-exclusions';

/**
 * 슬롯은 RDS의 slots 테이블에서 읽는다 (Supabase egress 회피).
 * 스크래퍼 슬롯(source='scraper')과 사장님 빈자리(source='owner')를 함께 노출.
 * 샵 이름/구는 아직 Supabase(shops) — 짧은 캐시로 완화.
 */
const AVAILABLE = "status IS NULL OR status NOT IN ('reserved','expired')";
const SHOP_TTL = 90;    // 샵 슬롯
const SEARCH_TTL = 60;  // 검색 결과

export class PgSlotRepository implements ISlotRepository {
  constructor(
    private readonly rds: Pool,
    private readonly cache: ICacheService,
  ) {}

  async findByShop(shopId: string, dates: string[]): Promise<Slot[]> {
    if (isExcludedShop(shopId)) return [];
    if (!dates.length) return [];
    const key = `slots:shop:${shopId}:${[...dates].sort().join(',')}`;
    const cached = await this.cache.get<Slot[]>(key);
    if (cached) return cached;

    const { rows } = await this.rds.query(
      `SELECT date::text AS date, to_char(start_time, 'HH24:MI') AS start_time
       FROM slots
       WHERE shop_id = $1 AND date = ANY($2::date[])
         AND source IN ('scraper','owner') AND catalog_slot_is_fresh(shop_id,source,verified_at) AND (${AVAILABLE})
       ORDER BY date, start_time`,
      [shopId, dates],
    );
    const slots: Slot[] = rows.map(r => ({ shopId, date: r.date as string, startTime: r.start_time as string }));
    await this.cache.set(key, slots, SHOP_TTL);
    return slots;
  }

  async search(query: SlotSearchQuery): Promise<ShopWithSlots[]> {
    const times = [...new Set(query.times.map(t => {
      const [h, m] = t.split(':');
      return `${h.padStart(2, '0')}:${(m ?? '00').padStart(2, '0')}`;
    }))];
    const districts = query.districts?.length ? [...query.districts].sort() : null;
    const key = `slots:search:${[...query.dates].sort().join(',')}|${[...times].sort().join(',')}|${districts?.join(',') ?? ''}`;
    const cached = await this.cache.get<ShopWithSlots[]>(key);
    if (cached) return cached.filter(shop => !isExcludedShop(shop.shopId, shop.shopName));

    // 1) RDS에서 날짜+시간 매칭 슬롯 (전 샵). start_time은 TIME 비교로 인덱스 활용
    const dbTimes = times.map(t => `${t}:00`); // 'HH:MM' → 'HH:MM:00'
    const { rows: slotRows } = await this.rds.query(
      `SELECT shop_id, date::text AS date, to_char(start_time, 'HH24:MI') AS start_time
       FROM slots
       WHERE date = ANY($1::date[])
         AND start_time = ANY($2::time[])
         AND source IN ('scraper','owner') AND catalog_slot_is_fresh(shop_id,source,verified_at) AND (${AVAILABLE})`,
      [query.dates, dbTimes],
    );
    if (!slotRows.length) { await this.cache.set(key, [], SEARCH_TTL); return []; }

    // 2) 매칭 샵의 이름/구 (Supabase — 소량, 캐시됨)
    const shopIds = [...new Set(slotRows.map(r => r.shop_id as string))];
    const shopMap = await this.fetchShops(shopIds, districts);

    const grouped = new Map<string, ShopWithSlots>();
    for (const row of slotRows) {
      const sid = row.shop_id as string;
      const shop = shopMap.get(sid);
      if (!shop) continue; // 구 필터로 제외됐거나 샵 정보 없음
      if (!grouped.has(sid)) {
        grouped.set(sid, { shopId: sid, shopName: shop.name, district: shop.gu, availableSlots: [] });
      }
      grouped.get(sid)!.availableSlots.push({ date: row.date as string, time: row.start_time as string });
    }
    const result = [...grouped.values()];
    await this.cache.set(key, result, SEARCH_TTL);
    return result;
  }

  /** 샵 이름/구 조회 (RDS) — 5분 캐시 */
  private async fetchShops(shopIds: string[], districts: string[] | null): Promise<Map<string, { name: string; gu: string | null }>> {
    const key = `shops:meta:${[...shopIds].sort().join(',')}`;
    let all = await this.cache.get<{ id: string; name: string; gu: string | null }[]>(key);
    if (!all) {
      const { rows } = await this.rds.query('SELECT id, name, gu FROM shops WHERE id = ANY($1::text[])', [shopIds]);
      all = rows as { id: string; name: string; gu: string | null }[];
      await this.cache.set(key, all, 300);
    }
    const map = new Map<string, { name: string; gu: string | null }>();
    for (const s of all) {
      if (isExcludedShop(s.id, s.name)) continue;
      if (districts && !districts.includes(s.gu ?? '')) continue;
      map.set(s.id, { name: s.name, gu: s.gu });
    }
    return map;
  }

  /** 지금(date, after 이후) 열려있는 샵 id (초록핀 재계산용) */
  async openNowShopIds(date: string, after: string): Promise<string[]> {
    const at = /^\d{2}:\d{2}(:\d{2})?$/.test(after) ? (after.length === 5 ? `${after}:00` : after) : '00:00:00';
    const { rows } = await this.rds.query(
      `SELECT DISTINCT shop_id FROM slots
       WHERE date = $1::date AND start_time >= $2::time
         AND source IN ('scraper','owner') AND catalog_slot_is_fresh(shop_id,source,verified_at) AND (${AVAILABLE})`,
      [date, at],
    );
    return rows.map(r => r.shop_id as string).filter(id => !isExcludedShop(id));
  }

  /**
   * 스크래퍼 동기화: 날짜창의 scraper 슬롯을 비우고 새로 채운다.
   * 새로 생긴 슬롯 목록(날짜창 전체: 오늘~모레)을 반환 → 스크래퍼가 알림 발송에 사용.
   * 즐겨찾기·주변 알림은 백엔드 dispatch가 오늘만 쓰고, 내일·모레는 '빈자리 알림 신청'(slot_alerts)에 쓰인다.
   */
  async syncScraperWindow(
    startDate: string, endDate: string, shopIds: string[], slots: Slot[],
  ): Promise<{ inserted: number; newSlots: Slot[] }> {
    const client = await this.rds.connect();
    try {
      await client.query('BEGIN');
      // Partner slot ownership begins immediately when the shop joins.
      // Lock the same shop rows as that job to prevent an older nationwide run overwriting it.
      const { rows: eligible } = await client.query(
        `SELECT id FROM shops WHERE id=ANY($1::text[])
         AND is_partner IS NOT TRUE
         ORDER BY id FOR UPDATE`, [shopIds]);
      const allowed = new Set(eligible.map(r => String(r.id)));
      shopIds = shopIds.filter(id => allowed.has(id));
      slots = slots.filter(s => allowed.has(s.shopId));
      // 날짜창의 기존 슬롯(신규 판별용)
      const { rows: existing } = await client.query(
        `SELECT shop_id, to_char(date,'YYYY-MM-DD') AS d, to_char(start_time,'HH24:MI') AS t
         FROM slots WHERE source='scraper' AND date BETWEEN $1 AND $2 AND shop_id = ANY($3::text[])`,
        [startDate, endDate, shopIds.length ? shopIds : ['']],
      );
      const existingSet = new Set(existing.map(r => `${r.shop_id}|${r.d}|${r.t}`));
      // 그 날짜에 기존 슬롯이 있던 샵만 — 새 날짜가 창에 처음 들어올 때(자정 넘김) 전부 '신규'로 잡혀 알림이 쏟아지는 것 방지
      const existingShopDates = new Set(existing.map(r => `${r.shop_id}|${r.d}`));

      // 창 비우기 (해당 샵)
      if (shopIds.length) {
        await client.query(
          `DELETE FROM slots WHERE source='scraper' AND date BETWEEN $1 AND $2 AND shop_id = ANY($3::text[])`,
          [startDate, endDate, shopIds],
        );
      }

      // payload 중복 제거 후 벌크 삽입
      const seen = new Set<string>();
      const clean = slots.filter(s => {
        const k = `${s.shopId}|${s.date}|${s.startTime}`;
        if (seen.has(k)) return false; seen.add(k); return true;
      });
      let inserted = 0;
      for (let i = 0; i < clean.length; i += 500) {
        const batch = clean.slice(i, i + 500);
        const vals: string[] = [];
        const params: unknown[] = [];
        batch.forEach((s, j) => {
          const b = j * 3;
          vals.push(`($${b + 1}, $${b + 2}, $${b + 3}, 'scraper', 'waiting', now())`);
          params.push(s.shopId, s.date, `${s.startTime}:00`);
        });
        await client.query(
          `INSERT INTO slots (shop_id, date, start_time, source, status, verified_at) VALUES ${vals.join(',')}`,
          params,
        );
        inserted += batch.length;
      }

      // 과거 정리 (작음)
      await client.query(`DELETE FROM slots s WHERE s.source='scraper' AND s.date < $1
        AND NOT EXISTS (SELECT 1 FROM shops p WHERE p.id=s.shop_id AND p.is_partner IS TRUE)`, [startDate]);

      await client.query('COMMIT');

      // 신규 = 그 샵·날짜에 기존 슬롯이 있었고(초기적재 제외) 없던 시간대
      const newSlots = clean.filter(s =>
        existingShopDates.has(`${s.shopId}|${s.date}`) && !existingSet.has(`${s.shopId}|${s.date}|${s.startTime}`),
      );
      return { inserted, newSlots };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
