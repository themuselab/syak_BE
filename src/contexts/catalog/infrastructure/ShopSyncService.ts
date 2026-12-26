import { Pool } from 'pg';
import { PUBLIC_SHOP_SQL, isExcludedShop } from '../../../shared/catalog-exclusions';
import { isNonSalonSourceCategory } from '../../../shared/catalog-source-category';

/**
 * 스크래퍼용 내부 샵 오퍼레이션 (RDS). Supabase 이전에 따라 스크래퍼가
 * 백엔드 internal 엔드포인트로 타깃 로드/메타/요약/today_open을 처리.
 */
/** 이름 있는 메뉴만. 숫자가 아닌 가격("상담" 등)은 null + priceText로 남긴다. */
function cleanMenus(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(m => typeof m?.name === 'string' && m.name.trim())
    .slice(0, 200)
    .map(m => ({
      name: m.name,
      price: Number.isSafeInteger(m.price) && m.price >= 0 ? m.price : null,
      recommend: m.recommend === true,
      ...(typeof m.priceText === 'string' && m.priceText ? { priceText: m.priceText.slice(0, 80) } : {}),
    }));
}

export class ShopSyncService {
  constructor(private readonly rds: Pool) {}

  async sourceBackoff(status?: number, retryAfterSeconds?: number, source = 'place'): Promise<Record<string, unknown>> {
    if (status !== undefined) {
      await this.rds.query("SELECT public.catalog_report_source_limit($1,$2,$3)", [source,status,retryAfterSeconds ?? null]);
    }
    const { rows } = await this.rds.query(`SELECT CASE WHEN isfinite(until_at) THEN until_at END AS "untilAt",
      manual_hold AS "manualHold",reason, updated_at AS "updatedAt" FROM public.catalog_source_backoff WHERE source=$1`, [source]);
    if (!rows.length) throw new Error('Missing Naver source backoff state');
    return rows[0];
  }

  async catalogAudit(batch: string, version?: string): Promise<Record<string, unknown>> {
    // Before the first completion there is no publication table in an existing deployment.
    const table = await this.rds.query("SELECT to_regclass('public.catalog_audit_publications') AS name");
    if (!table.rows[0]?.name) return { state: 'pending' };
    if (version) {
      const snapshot = await this.rds.query(
        'SELECT version,manifest FROM catalog_audit_publications WHERE batch_id=$1 AND version=$2', [batch,version]);
      return snapshot.rows[0] ? {state: 'complete', ...snapshot.rows[0]} : {state: 'unknown-version'};
    }
    const latest = await this.rds.query(
      'SELECT version FROM catalog_audit_publications WHERE batch_id=$1 ORDER BY published_at DESC,version DESC LIMIT 1', [batch]);
    return latest.rows[0] ? {state: 'complete', version: latest.rows[0].version} : {state: 'pending'};
  }

  /** 스크래핑 대상 (biz_id 있는 샵) */
  async getTargets(legacy = false): Promise<Record<string, unknown>[]> {
    // Retired shards must never compete with the nationwide scheduler.
    if (legacy) return [];
    const { rows } = await this.rds.query(
      `SELECT id, biz_id, item_id, biz_type, item_ids, items
       FROM shops WHERE ${PUBLIC_SHOP_SQL} AND biz_id IS NOT NULL
       AND is_partner IS NOT TRUE ORDER BY id`,
    );
    return rows;
  }

  /** 빈자리 알림용 고빈도 타깃: "누군가 즐겨찾기한 샵"만.
   *  전체(getTargets, 6.4만)를 다 돌면 한 바퀴가 너무 길어 빈자리 알림이 늦는다.
   *  알림이 실제로 나가는 대상은 즐겨찾기한 샵이므로, 그 교집합만 1~2분 주기로 돌린다.
   *  반환 컬럼은 getTargets와 동일 → 스크래퍼의 기존 샵 처리 로직을 그대로 쓸 수 있다. */
  async getFavoriteTargets(): Promise<Record<string, unknown>[]> {
    const { rows } = await this.rds.query(
      `SELECT s.id, s.biz_id, s.item_id, s.biz_type, s.item_ids, s.items
         FROM shops s
        WHERE s.${PUBLIC_SHOP_SQL} AND s.biz_id IS NOT NULL
          AND s.is_partner IS NOT TRUE
          AND EXISTS (SELECT 1 FROM favorites f WHERE f.shop_id = s.id)
        ORDER BY s.id`,
    );
    return rows;
  }

  /** 프로그래매틱 SEO 데이터: 카테고리×지역별 상위 N개 샵 (review_count desc).
   *  콘텐츠 심화용으로 주소(road)·실제 메뉴(menus 상위3, 노이즈 제외)도 반환.
   *  seo_generate.py가 이걸로 api SEO 데이터셋을 만든다(Supabase 이전). */
  async getSeoShops(categories: string[], topN: number): Promise<Record<string, unknown>[]> {
    if (!categories.length) return [];
    const n = Math.min(Math.max(topN, 1), 100);
    const { rows } = await this.rds.query(
      `WITH ranked AS (
         SELECT id, category, gu, name, min_price, price_tier, has_event, first_visit_deal,
                today_open, review_count,
                detail->>'roadAddress' AS road, detail->'menus' AS menus,
                COALESCE(detail->'images'->'gallery'->>0, representative_image) AS photo,
                ROW_NUMBER() OVER (PARTITION BY category, gu
                                   ORDER BY review_count DESC NULLS LAST) AS rn
         FROM shops
         WHERE ${PUBLIC_SHOP_SQL} AND category = ANY($1::text[]) AND gu IS NOT NULL AND name IS NOT NULL
       )
       SELECT id, category, gu, name, min_price, price_tier, has_event, first_visit_deal,
              today_open, review_count, road, menus, photo
       FROM ranked WHERE rn <= $2
       ORDER BY category, gu, review_count DESC NULLS LAST`,
      [categories, n],
    );
    // 대표 시술 추출: (1)노이즈/애드온 제외 (2)recommend=true(샵 지정 대표) 우선,
    // 없으면 가격하한(₩12,000) 이상 실시술. → 랩핑·지정료·비리뷰 등 싸구려 옵션 배제.
    const NOISE = /제거|오프|off|리무브|리페어|음료|추가|옵션|보강|보수|파라핀|영양제|드릴|디자인추가|보호|글루|케어추가|기장|증모|붙임|별도|정리|리터치|낱개|한개|개당|포인트|스톤|파츠|보충|큐티클|자샵|타샵|샴푸|랩핑|지정|회원가|비리뷰|오버레이|추가금|보증|EA|1ea|열손가락/i;
    return rows.map(r => {
      const menus = Array.isArray(r.menus) ? r.menus : [];
      const clean = menus.filter((m: Record<string, unknown>) => {
        const p = Number(m?.price);
        const nm = String(m?.name ?? '');
        return p >= 5000 && p <= 2000000 && nm && !NOISE.test(nm);
      });
      const recs = clean.filter((m: Record<string, unknown>) => m?.recommend === true && Number(m.price) >= 10000);
      const floor = clean.filter((m: Record<string, unknown>) => Number(m.price) >= 12000);
      const pick = (recs.length ? recs : (floor.length ? floor : clean))
        .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a.price) - Number(b.price));
      const real = pick.slice(0, 3).map((m: Record<string, unknown>) => ({ n: String(m.name), p: Number(m.price) }));
      return {
        id: r.id, category: r.category, gu: r.gu, name: r.name, min_price: r.min_price,
        price_tier: r.price_tier, has_event: r.has_event, first_visit_deal: r.first_visit_deal,
        today_open: r.today_open, review_count: r.review_count,
        road: r.road ?? null, menus: real,
        photo: r.photo ?? null, // SEO 페이지 사진 캐러셀·og:image (첫 갤러리 사진, 없으면 대표 이미지)
      };
    });
  }

  /** 알림용 샵 메타 (name/lat/lng) */
  async getMeta(ids: string[]): Promise<Record<string, unknown>[]> {
    if (!ids.length) return [];
    const { rows } = await this.rds.query(
      `SELECT id, name, lat, lng FROM shops WHERE id = ANY($1::text[])`, [ids],
    );
    return rows;
  }

  /** slot_summary 업서트 (샵별 JSON) */
  async updateSummaries(rows: { id: string; slot_summary: unknown }[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      const values: string[] = [];
      const params: unknown[] = [];
      batch.forEach((r, j) => {
        values.push(`($${j * 2 + 1}, $${j * 2 + 2}::jsonb)`);
        params.push(r.id, JSON.stringify(r.slot_summary ?? []));
      });
      // id → slot_summary 매핑 UPDATE (존재하는 샵만)
      const result = await this.rds.query(
        `UPDATE shops s SET slot_summary = v.ss
         FROM (VALUES ${values.join(',')}) AS v(id, ss)
         WHERE s.id = v.id AND s.is_partner IS NOT TRUE`,
        params,
      );
      n += result.rowCount ?? 0;
    }
    return n;
  }

  // ── 가격 동기화(price_sync) ──────────────────────────────────
  /** 가격 갱신 대상: detail 있는 샵, price_synced_at 오래된 순 */
  /**
   * price_sync 대상. 네이버 플레이스는 IP당 요청 한도가 있어 하루 갱신량이 정해져 있다(2026-10-28)
   * → 손님 눈에 띄는 샵(파트너·즐겨찾기·빈자리 있음)은 하루 지나면 먼저, 나머지는 2주에 한 번꼴로.
   * reviewsSyncedAt: 리뷰는 7일에 한 번만 받는다(샵당 요청 2→1장).
   * ids: 정정 요청처럼 특정 샵만 바로 갱신할 때(순서·주기 무시).
   */
  async getPriceTargets(limit: number, ids: string[] = []): Promise<Record<string, unknown>[]> {
    const { rows } = await this.rds.query(
      `SELECT id, category, detail->>'reviewsSyncedAt' AS reviews_synced_at
         FROM shops s
        WHERE s.id ~ '^[0-9]+$'
          AND NOT EXISTS (SELECT 1 FROM shop_suppressions x WHERE x.shop_id=s.id)
          AND NOT (is_partner IS TRUE AND detail->'_partnerRefresh'->>'details' IS NOT NULL)
          AND ($2::text[] IS NULL OR s.id = ANY($2::text[]))
        ORDER BY
          CASE
            WHEN (is_partner OR today_open OR jsonb_array_length(COALESCE(slot_summary, '[]'::jsonb)) > 0
                  OR EXISTS (SELECT 1 FROM favorites f WHERE f.shop_id = s.id))
                 AND (price_synced_at IS NULL OR price_synced_at < now() - interval '1 day') THEN 0
            WHEN price_synced_at IS NULL THEN 1
            WHEN price_synced_at < now() - interval '14 days' THEN 2
            ELSE 3
          END,
          price_synced_at ASC NULLS FIRST
        LIMIT $1`, [Math.min(Math.max(limit, 1), 2000), ids.length ? ids : null],
    );
    return rows;
  }

  /** min_price/price_tier/price_synced_at 일괄 갱신 */
  async updatePrices(rows: { id: string; min_price: number | null; price_tier: string; price_synced_at?: string }[]): Promise<number> {
    let n = 0;
    for (const r of rows) {
      await this.rds.query(
        `UPDATE shops SET min_price=$2, price_tier=$3, price_synced_at=COALESCE($4, now()) WHERE id=$1 AND NOT (is_partner IS TRUE AND detail->'_partnerRefresh'->>'details' IS NOT NULL)`,
        [r.id, r.min_price ?? null, r.price_tier, r.price_synced_at ?? null],
      );
      n++;
    }
    return n;
  }

  /** 할인/이벤트 일괄 갱신(enrich_events.py). event_desc null = 이벤트 끝남(정리) */
  async updateEvents(rows: { id: string; event_desc: string | null; event_price: string | null }[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      const vals: string[] = [];
      const params: unknown[] = [];
      batch.forEach((r, j) => {
        vals.push(`($${j * 3 + 1}, $${j * 3 + 2}, $${j * 3 + 3})`);
        params.push(String(r.id), r.event_desc ?? null, r.event_price ?? null);
      });
      const { rowCount } = await this.rds.query(
        `UPDATE shops s SET event_desc = v.d, event_price = v.p
         FROM (VALUES ${vals.join(',')}) AS v(id, d, p)
         WHERE s.id = v.id AND NOT (s.is_partner IS TRUE AND s.detail->'_partnerRefresh'->>'events' IS NOT NULL)`,
        params,
      );
      n += rowCount ?? 0;
    }
    return n;
  }

  /** 상세 보강(price_sync.py): 메뉴·리뷰 수·영업시간·평점·최근 리뷰를 detail JSON에 합친다.
   *  보낸 키만 덮어쓴다(없는 키는 기존 값 보존) — 수집 실패한 항목이 지워지지 않게. */
  async updateDetails(rows: { id: string; businessHours?: unknown; rating?: number | null; reviews?: unknown; reviewsChecked?: boolean; menus?: unknown; reviewCount?: unknown; sourceCategory?: string; sourceCategoryCodeList?: unknown }[]): Promise<number> {
    let n = 0;
    for (const r of rows) {
      const patch: Record<string, unknown> = {};
      if (typeof r.sourceCategory === 'string' && r.sourceCategory.trim()) {
        patch.sourceCategory = r.sourceCategory;
        patch.sourceCategoryCheckedAt = new Date().toISOString();
        if (Array.isArray(r.sourceCategoryCodeList)) {
          patch.sourceCategoryCodeList = r.sourceCategoryCodeList.filter(c => typeof c === 'string');
        }
      }
      // 리뷰 페이지를 이번에 확인했으면(리뷰가 없어도) 시각을 남겨 7일간 다시 안 받게 한다
      if (r.reviewsChecked) patch.reviewsSyncedAt = new Date().toISOString();
      if (Array.isArray(r.businessHours)) patch.businessHours = r.businessHours;
      if (typeof r.rating === 'number' && r.rating > 0) patch.rating = r.rating;
      if (Array.isArray(r.reviews) && r.reviews.length) patch.reviews = r.reviews;
      const menus = cleanMenus(r.menus);
      if (menus.length) patch.menus = menus;
      const reviewCount = Number.isSafeInteger(r.reviewCount) && (r.reviewCount as number) >= 0 ? r.reviewCount : null;
      if (!Object.keys(patch).length && reviewCount === null) continue;
      const { rowCount } = await this.rds.query(
        `UPDATE shops SET detail = COALESCE(detail, '{}'::jsonb) || $2::jsonb, review_count = COALESCE($3, review_count) WHERE id = $1 AND NOT (is_partner IS TRUE AND detail->'_partnerRefresh'->>'details' IS NOT NULL)`,
        [String(r.id), JSON.stringify(patch), reviewCount],
      );
      n += rowCount ?? 0;
    }
    return n;
  }

  // ── 파트너 동기화(sync_partners) ─────────────────────────────
  /** is_partner=true 이면서 아직 sync 안 된 샵 */
  async getPartnerUnsynced(limit: number): Promise<Record<string, unknown>[]> {
    const { rows } = await this.rds.query(
      `SELECT id, name, gu, category, categories FROM shops
       WHERE is_partner = true AND partner_synced_at IS NULL LIMIT $1`, [Math.min(Math.max(limit, 1), 200)],
    );
    return rows;
  }

  /** 파트너 상세 enrich upsert (Playwright가 수집한 필드) */
  async enrichShop(r: Record<string, unknown>): Promise<void> {
    if (isExcludedShop(String(r.id), typeof r.name === 'string' ? r.name : undefined)) return;
    const detail = r.detail && typeof r.detail === 'object' ? r.detail as Record<string, unknown> : {};
    if (isNonSalonSourceCategory(detail.sourceCategory ?? r.sourceCategory ?? r.category_detail)) return;
    const gu = (r.gu as string) ?? (Array.isArray(r.gus) ? (r.gus as string[])[0] : null);
    const category = (r.category as string) ?? (Array.isArray(r.categories) ? (r.categories as string[])[0] : null);
    const categories = Array.isArray(r.categories) ? r.categories : (category ? [category] : []);
    await this.rds.query(
      `INSERT INTO shops (id, name, gu, category, categories, lat, lng, representative_image, review_count,
         price_tier, min_price, first_visit_deal, has_event, reservable, biz_id, item_id, detail,
         is_partner, partner_synced_at, updated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,true,now(),now())
       ON CONFLICT (id) DO UPDATE SET
         name=COALESCE(EXCLUDED.name,shops.name), gu=COALESCE(EXCLUDED.gu,shops.gu),
         category=COALESCE(EXCLUDED.category,shops.category), categories=EXCLUDED.categories,
         lat=COALESCE(EXCLUDED.lat,shops.lat), lng=COALESCE(EXCLUDED.lng,shops.lng),
         representative_image=COALESCE(EXCLUDED.representative_image,shops.representative_image),
         review_count=EXCLUDED.review_count, price_tier=EXCLUDED.price_tier, min_price=EXCLUDED.min_price,
         first_visit_deal=EXCLUDED.first_visit_deal, has_event=EXCLUDED.has_event, reservable=EXCLUDED.reservable,
         biz_id=COALESCE(EXCLUDED.biz_id,shops.biz_id), item_id=COALESCE(EXCLUDED.item_id,shops.item_id),
         detail=EXCLUDED.detail, is_partner=true, partner_synced_at=now(), updated_at=now()`,
      [r.id, r.name ?? null, gu, category, JSON.stringify(categories),
       r.lat ?? null, r.lng ?? null, r.representative_image ?? null,
       (r.review_count as number) ?? 0, r.price_tier ?? '미정', r.min_price ?? null,
       (r.first_visit_deal as boolean) ?? false, (r.has_event as boolean) ?? false, (r.reservable as boolean) ?? false,
       r.biz_id ?? null, r.item_id ?? null, JSON.stringify(r.detail ?? {})],
    );
  }

  /** 지난 슬롯 정리(비용관리): 소비자에 안 보이는 과거 scraper 슬롯 삭제.
   *  owner 슬롯은 사장님 히스토리라 보존. 반환: 삭제 행 수. */
  async purgePastSlots(date: string): Promise<number> {
    const { rowCount } = await this.rds.query(
      `DELETE FROM slots WHERE source = 'scraper' AND date < $1::date`, [date],
    );
    return rowCount ?? 0;
  }

  /** RDS 슬롯 기준으로 today_open 재계산(전 샵). date/after 이후 열린 샵만 true */
  async reconcileTodayOpen(date: string, after: string): Promise<{ open: number; changed: number; purged: number }> {
    const purged = await this.purgePastSlots(date); // 매 실행마다 과거 scraper 슬롯 정리
    const at = /^\d{2}:\d{2}(:\d{2})?$/.test(after) ? (after.length === 5 ? `${after}:00` : after) : '00:00:00';
    const { rows } = await this.rds.query(
      `WITH open AS (
         SELECT DISTINCT shop_id FROM slots
         WHERE date = $1::date AND start_time >= $2::time
           AND source IN ('scraper','owner') AND catalog_slot_is_fresh(shop_id,source,verified_at) AND (status IS NULL OR status NOT IN ('reserved','expired'))
       ),
       upd AS (
         UPDATE shops s
         SET today_open = (s.id IN (SELECT shop_id FROM open))
         WHERE s.today_open IS DISTINCT FROM (s.id IN (SELECT shop_id FROM open))
         RETURNING 1
       )
       SELECT (SELECT count(*) FROM open)::int AS open, (SELECT count(*) FROM upd)::int AS changed`,
      [date, at],
    );
    return { open: rows[0].open, changed: rows[0].changed, purged };
  }
}
