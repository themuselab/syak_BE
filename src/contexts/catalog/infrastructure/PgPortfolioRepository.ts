import { Pool } from 'pg';
import { PUBLIC_SHOP_SQL } from '../../../shared/catalog-exclusions';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';
import { PortfolioPosition, PortfolioQuery, PortfolioRow } from '../domain/Portfolio';

// Keep eligibility live: neither the feed nor image redirects may serve suppressed/rejected work.
const ELIGIBLE = `FROM catalog_portfolio_images i
  JOIN catalog_portfolio_candidates c USING(shop_id,post_code,slide,sha256)
  JOIN catalog_portfolio_work_types w USING(shop_id,post_code,slide,sha256)
  LEFT JOIN catalog_portfolio_redactions r ON r.shop_id=i.shop_id AND r.source_sha256=i.sha256
  JOIN (SELECT * FROM shops WHERE ${PUBLIC_SHOP_SQL}) s ON s.id=i.shop_id
  WHERE c.review_status='selected' AND w.work_type IN ('네일','헤어')
    AND s.category IS DISTINCT FROM '메이크업'
    AND i.shop_id NOT IN (SELECT shop_id FROM shop_suppressions WHERE shop_id IS NOT NULL)`;
const ID = `(i.shop_id||':'||i.post_code||':'||i.sha256)`;
const FIELDS = `${ID} AS id, i.shop_id AS "shopId", s.name AS "shopName", COALESCE(s.gu,'') AS region,
  s.representative_image AS "shopImageUrl", w.work_type AS category, s.min_price AS "shopMinPrice", COALESCE(s.is_partner,false) AS "isPartner",
  COALESCE(r.s3_bucket,i.s3_bucket) AS "s3Bucket", COALESCE(r.s3_key,i.s3_key) AS "s3Key",
  r.output_sha256 AS "imageRevision", i.instagram_post_url AS "sourceUrl",
  to_char(i.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "archivedAt"`;

export class PgPortfolioRepository implements IPortfolioRepository {
  constructor(private readonly db: Pool) {}
  async interests(userId: string): Promise<string[]> {
    const { rows } = await this.db.query(`SELECT category FROM (
      SELECT s.category, sum(h.weight) AS score FROM (
        SELECT shop_id, 3 AS weight FROM favorites WHERE user_id=$1
        UNION ALL SELECT shop_id, 1 FROM shop_view_events
          WHERE user_id=$1 AND viewed_at>now()-interval '30 days'
      ) h JOIN shops s ON s.id=h.shop_id GROUP BY s.category
    ) ranked WHERE category IN ('네일','헤어') ORDER BY score DESC LIMIT 3`, [userId]);
    return rows.map(row => row.category);
  }
  async list(q: PortfolioQuery, asOf: string, after?: PortfolioPosition): Promise<PortfolioRow[]> {
    // A timestamp-seeded shuffle keeps one cursor traversal stable without ORDER BY random() page duplicates.
    const { rows } = await this.db.query<PortfolioRow>(`WITH eligible AS (
      SELECT i.shop_id, i.post_code, i.slide, i.sha256, i.archived_at AS "archivedAt", ${ID} AS id,
        0 * cardinality($7::text[]) AS affinity,
        CASE WHEN $6='recommend' THEN row_number() OVER(ORDER BY md5(${ID}||$1::text),${ID}) ELSE 1 END::int AS round
      ${ELIGIBLE} AND i.archived_at<=$1::timestamptz
        AND ($2='' OR w.work_type=$2) AND ($3='' OR s.gu=$3)
        AND ($4='' OR s.name ILIKE '%'||$4||'%' OR s.gu ILIKE '%'||$4||'%' OR w.work_type ILIKE '%'||$4||'%')
        AND ($5='' OR i.shop_id=$5)
        AND ($13='all' OR ($13='deal' AND s.has_event=true) OR ($13='vacancy' AND EXISTS (
          SELECT 1 FROM slots sl WHERE sl.shop_id=i.shop_id
            AND sl.date=(now() AT TIME ZONE 'Asia/Seoul')::date
            AND sl.start_time>(now() AT TIME ZONE 'Asia/Seoul')::time
            AND sl.source IN ('scraper','owner') AND (sl.status IS NULL OR sl.status NOT IN ('reserved','expired'))
            AND catalog_slot_is_fresh(sl.shop_id,sl.source,sl.verified_at)
        )))
    ) , picked AS (SELECT * FROM eligible WHERE $8::int IS NULL OR
      (round,-affinity,-extract(epoch from "archivedAt"::timestamptz),id) >
      ($8::int,-$9::int,-extract(epoch from $10::timestamptz),$11::text)
    ORDER BY round,affinity DESC,"archivedAt" DESC,id LIMIT $12)
    SELECT ${FIELDS}, p.round, p.affinity FROM picked p
      JOIN catalog_portfolio_images i USING(shop_id,post_code,slide,sha256)
      JOIN shops s ON s.id=i.shop_id
      JOIN catalog_portfolio_work_types w USING(shop_id,post_code,slide,sha256)
      LEFT JOIN catalog_portfolio_redactions r ON r.shop_id=i.shop_id AND r.source_sha256=i.sha256
    ORDER BY p.round,p.affinity DESC,p."archivedAt" DESC,p.id`,
    [asOf,q.category,q.region,q.search,q.shopId,q.sort,q.interests,after?.round??null,after?.affinity??null,after?.archivedAt??null,after?.id??null,q.limit+1,q.collection??'all']);
    return rows;
  }
  async find(id: string): Promise<PortfolioRow | null> {
    const [shopId,postCode,sha256]=id.split(':');
    const { rows } = await this.db.query<PortfolioRow>(`SELECT ${FIELDS},1 AS round,0 AS affinity ${ELIGIBLE} AND i.shop_id=$1 AND i.post_code=$2 AND i.sha256=$3 LIMIT 1`, [shopId,postCode,sha256]);
    return rows[0] ?? null;
  }
  async findMany(ids: string[]): Promise<PortfolioRow[]> {
    if(!ids.length)return [];
    const keys=ids.map(id=>id.split(':'));
    const {rows}=await this.db.query<PortfolioRow>(`SELECT ${FIELDS},1 AS round,0 AS affinity ${ELIGIBLE}
      AND (i.shop_id,i.post_code,i.sha256) IN (SELECT * FROM unnest($1::text[],$2::text[],$3::text[]))`,
      [keys.map(k=>k[0]),keys.map(k=>k[1]),keys.map(k=>k[2])]);
    return rows;
  }
}
