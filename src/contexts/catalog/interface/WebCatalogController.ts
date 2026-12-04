import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { cleanShopImages, isShopPhoto } from '../domain/ShopPhotos';
import { PUBLIC_SHOP_SQL, isExcludedShop } from '../../../shared/catalog-exclusions';

function cleanRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map(row => ({ ...row,
    ...('representative_image' in row && !isShopPhoto(row.representative_image) ? { representative_image: null } : {}),
    ...(row.detail && typeof row.detail === 'object' ? { detail: cleanShopImages(row.detail as Record<string, unknown>) } : {}),
  }));
}

// New partner rows may contain only enriched fields in detail, rather than a
// complete old read-model snapshot. Build required fields from canonical columns.
function completeDetail(row: Record<string, unknown>): Record<string, unknown> {
  const raw = (row.detail && typeof row.detail === 'object' ? row.detail : {}) as Record<string, unknown>;
  const images = (raw.images ?? {}) as Record<string, unknown>;
  return { ...row, detail: {
    roadAddress: null, instagram: null, phone: null, menus: [], reviews: [], reservationRoutes: [],
    ...raw,
    id: row.id, name: row.name, category: row.category, categories: row.categories ?? [], gu: row.gu,
    coord: { lat: row.lat, lng: row.lng },
    representativeImage: row.representative_image ?? null,
    reviewCount: Number(row.review_count ?? 0), reviewTotal: Number(raw.reviewTotal ?? row.review_count ?? 0),
    priceTier: row.price_tier ?? '미정', minPrice: row.min_price ?? null,
    firstVisitDeal: !!row.first_visit_deal, reservable: !!row.reservable,
    images: { representative: row.representative_image ?? null, gallery: [], menu: [], review: [], ...images },
  } };
}

/**
 * 소비자 웹 전용 raw 카탈로그 API (RDS). 웹이 Supabase REST를 직접 호출하던 것을
 * 백엔드 경유로 바꾸기 위해, 웹이 기대하는 raw 컬럼 형태를 그대로 반환한다.
 * (웹의 매핑 코드는 변경 없이 fetch 대상만 교체)
 */
const SUMMARY_COLS =
  `id, name, category, categories, gu, lat, lng, representative_image, review_count, price_tier, min_price, first_visit_deal, has_event, reservable, services, event_desc, event_price, is_partner, pilot_coupon, (today_open AND EXISTS(SELECT 1 FROM slots fresh_slot WHERE fresh_slot.shop_id=shops.id AND catalog_slot_is_fresh(fresh_slot.shop_id,fresh_slot.source,fresh_slot.verified_at) AND (fresh_slot.status IS NULL OR fresh_slot.status NOT IN ('reserved','expired')))) AS today_open`;
const PIN_COLS = `id, name, category, gu, lat, lng, event_desc, event_price, is_partner, (today_open AND EXISTS(SELECT 1 FROM slots fresh_slot WHERE fresh_slot.shop_id=shops.id AND catalog_slot_is_fresh(fresh_slot.shop_id,fresh_slot.source,fresh_slot.verified_at) AND (fresh_slot.status IS NULL OR fresh_slot.status NOT IN ('reserved','expired')))) AS today_open`;
const DETAIL_COLS = `detail, services, event_desc, event_price, biz_id, biz_type, is_partner, pilot_coupon, pilot_hours, (today_open AND EXISTS(SELECT 1 FROM slots fresh_slot WHERE fresh_slot.shop_id=shops.id AND catalog_slot_is_fresh(fresh_slot.shop_id,fresh_slot.source,fresh_slot.verified_at) AND (fresh_slot.status IS NULL OR fresh_slot.status NOT IN ('reserved','expired')))) AS today_open`;

const num = (v: unknown, d: number) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

export class WebCatalogController {
  constructor(private readonly rds: Pool) {}

  // ── 샵 ────────────────────────────────────────────────────────
  inBounds = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { swLat, swLng, neLat, neLng } = req.query;
      const limit = Math.min(num(req.query.limit, 600), 2000);
      const { rows } = await this.rds.query(
        `SELECT ${SUMMARY_COLS} FROM shops
         WHERE ${PUBLIC_SHOP_SQL} AND lat BETWEEN $1 AND $2 AND lng BETWEEN $3 AND $4
         ORDER BY review_count DESC NULLS LAST LIMIT $5`,
        [num(swLat, -90), num(neLat, 90), num(swLng, -180), num(neLng, 180), limit],
      );
      res.json(cleanRows(rows));
    } catch (err) { next(err); }
  };

  pins = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { swLat, swLng, neLat, neLng } = req.query;
      const limit = Math.min(num(req.query.limit, 5000), 8000);
      const { rows } = await this.rds.query(
        `SELECT ${PIN_COLS} FROM shops
         WHERE ${PUBLIC_SHOP_SQL} AND lat BETWEEN $1 AND $2 AND lng BETWEEN $3 AND $4
         ORDER BY review_count DESC NULLS LAST LIMIT $5`,
        [num(swLat, -90), num(neLat, 90), num(swLng, -180), num(neLng, 180), limit],
      );
      res.json(cleanRows(rows));
    } catch (err) { next(err); }
  };

  byGus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const gus = String(req.query.gus ?? '').split(',').map(s => s.trim()).filter(Boolean);
      const limit = Math.min(num(req.query.limit, 600), 2000);
      if (!gus.length) { res.json([]); return; }
      const { rows } = await this.rds.query(
        `SELECT ${SUMMARY_COLS} FROM shops WHERE ${PUBLIC_SHOP_SQL} AND gu = ANY($1::text[])
         ORDER BY review_count DESC NULLS LAST LIMIT $2`,
        [gus, limit],
      );
      res.json(cleanRows(rows));
    } catch (err) { next(err); }
  };

  partners = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const limit = Math.min(num(req.query.limit, 200), 1000);
      const { rows } = await this.rds.query(
        `SELECT ${SUMMARY_COLS} FROM shops WHERE ${PUBLIC_SHOP_SQL} AND is_partner = true
         ORDER BY review_count DESC NULLS LAST LIMIT $1`, [limit],
      );
      res.json(cleanRows(rows));
    } catch (err) { next(err); }
  };

  search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = String(req.query.q ?? '').trim();
      if (!q) { res.json([]); return; }
      const { rows } = await this.rds.query(
        `SELECT ${SUMMARY_COLS} FROM shops WHERE ${PUBLIC_SHOP_SQL} AND name ILIKE $1
         ORDER BY review_count DESC NULLS LAST LIMIT 30`, [`%${q}%`],
      );
      res.json(cleanRows(rows));
    } catch (err) { next(err); }
  };

  detail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { rows } = await this.rds.query(
        `SELECT ${SUMMARY_COLS}, ${DETAIL_COLS} FROM shops WHERE ${PUBLIC_SHOP_SQL} AND id = $1`, [req.params.shopId],
      );
      res.json(cleanRows(rows.map(completeDetail))); // 웹은 배열에서 [0]을 취함
    } catch (err) { next(err); }
  };

  // ── 슬롯 (RDS, scraper/owner 통합) ────────────────────────────
  shopSlots = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const shopId = String(req.query.shopId ?? '');
      const date = String(req.query.date ?? '');
      if (!shopId || isExcludedShop(shopId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { res.json([]); return; }
      const { rows } = await this.rds.query(
        `SELECT to_char(start_time,'HH24:MI:SS') AS start_time FROM slots
         WHERE shop_id = $1 AND date = $2::date AND source IN ('scraper','owner')
           AND (status IS NULL OR status NOT IN ('reserved','expired'))
         ORDER BY start_time`,
        [shopId, date],
      );
      res.json(rows);
    } catch (err) { next(err); }
  };

  // ── 취소석 알림 신청 (leads, RDS) ────────────────────────────
  registerLead = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { phone, district, category } = req.body ?? {};
      if (!phone || typeof phone !== 'string') {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: '전화번호가 필요합니다' });
        return;
      }
      await this.rds.query(
        `INSERT INTO leads (phone, district, category, kind) VALUES ($1, $2, $3, 'missed_seat_alert')`,
        [phone.trim(), district ?? null, category ?? null],
      );
      res.status(201).json({ ok: true });
    } catch (err) { next(err); }
  };

  shopsOpenAt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const date = String(req.query.date ?? '');
      let hour = String(req.query.hour ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !hour) { res.json([]); return; }
      if (hour.length === 5) hour = `${hour}:00`;
      const h = Number(hour.slice(0, 2));
      const to = `${String((h + 1) % 24).padStart(2, '0')}:00:00`;
      const { rows } = await this.rds.query(
        `SELECT DISTINCT shop_id FROM slots
         WHERE date = $1::date AND start_time >= $2::time AND start_time < $3::time
           AND source IN ('scraper','owner') AND catalog_slot_is_fresh(shop_id,source,verified_at) AND (status IS NULL OR status NOT IN ('reserved','expired'))`,
        [date, hour, to],
      );
      res.json(rows.filter(row => !isExcludedShop(String(row.shop_id))));
    } catch (err) { next(err); }
  };
}
