import { weights as w, responseScores } from '../domain/Recommendation';
import { inRegion, regionSql } from '../domain/Region';
import { Pool } from 'pg';
import { PUBLIC_SHOP_SQL } from '../../../shared/catalog-exclusions';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';
import { PortfolioPosition, PortfolioQuery, PortfolioRow } from '../domain/Portfolio';

// Keep eligibility live: neither the feed nor image redirects may serve suppressed/rejected work.
const IMAGES = `(
 SELECT i.shop_id,i.post_code,i.slide,i.sha256,i.archived_at,i.s3_bucket,i.s3_key,i.instagram_post_url,w.work_type,NULL::text treatment_name,NULL::int treatment_price
 FROM catalog_portfolio_images i
 JOIN catalog_portfolio_candidates c USING(shop_id,post_code,slide,sha256)
 JOIN catalog_portfolio_work_types w USING(shop_id,post_code,slide,sha256)
 WHERE c.review_status='selected' AND w.work_type IN ('네일','헤어','반영구')
 UNION ALL
 SELECT shop_id,'owner_'||id,0,digest,created_at,bucket,object_key,'',category,treatment_name,treatment_price
 FROM partner_public_photos
)`;
const ELIGIBLE = `FROM ${IMAGES} i
 LEFT JOIN catalog_portfolio_redactions r ON r.shop_id=i.shop_id AND r.source_sha256=i.sha256 AND i.instagram_post_url<>''
 JOIN (SELECT * FROM shops WHERE ${PUBLIC_SHOP_SQL}) s ON s.id=i.shop_id
 WHERE s.category IS DISTINCT FROM '메이크업'
 AND NOT EXISTS(SELECT 1 FROM partner_hidden_photos h WHERE h.shop_id=i.shop_id AND h.photo_id=(i.shop_id||':'||i.post_code||':'||i.sha256))
 AND i.shop_id NOT IN (SELECT shop_id FROM shop_suppressions WHERE shop_id IS NOT NULL)`;
const ID = `(i.shop_id||':'||i.post_code||':'||i.sha256)`;
const FIELDS = `${ID} AS id, i.shop_id AS "shopId", s.name AS "shopName", COALESCE(s.gu,'') AS region,
  s.representative_image AS "shopImageUrl", i.work_type AS category, s.min_price AS "shopMinPrice", COALESCE(s.is_partner,false) AS "isPartner",
  COALESCE(r.s3_bucket,i.s3_bucket) AS "s3Bucket", COALESCE(r.s3_key,i.s3_key) AS "s3Key",
  r.output_sha256 AS "imageRevision", i.instagram_post_url AS "sourceUrl",
  i.treatment_name AS "treatmentName", i.treatment_price AS "treatmentPrice",
  (SELECT json_build_object('name',sl.service_items[1],'price',sl.service_price,'discount',sl.discount_pct,'time',to_char(sl.start_time,'HH24:MI'),'date',sl.date::text)
    FROM partner_live_slots sl WHERE sl.shop_id=i.shop_id ORDER BY sl.discount_pct DESC,sl.start_time,sl.id LIMIT 1) AS offer,
  to_char(i.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "archivedAt"`;

type Photo={id:string;shop:string;category:string;at:string;name:string|null;price:number|null};
type Shop={id:string;name:string;gu:string;lat:number;lng:number;is_partner:boolean;min_price:number;review_count:number;rating:number};
type Slot={shop:string;time:string;date:string;confidence:number;direct:boolean;price:number|null;discount:number;name:string|null};
type Ranked={id:string;round:number;affinity:number;archivedAt:string;slot?:Slot};
const minutes=(s:string)=>Number(s.slice(0,2))*60+Number(s.slice(3,5));
const compare=(a:PortfolioPosition,b:PortfolioPosition)=>a.round-b.round||b.affinity-a.affinity||
  (a.archivedAt>b.archivedAt?-1:a.archivedAt<b.archivedAt?1:a.id<b.id?-1:a.id>b.id?1:0);
const valid=(s?:Shop)=>s && s.lat>=33 && s.lat<=39 && s.lng>=124 && s.lng<=132;
function center(shops:Map<string,Shop>,q:PortfolioQuery){
  if(!q.region)return shops.get(q.anchorShop||'');
  let lat=0,lng=0,n=0;
  for(const s of shops.values())if(inRegion(s.gu,q.region)&&valid(s)){lat+=Number(s.lat);lng+=Number(s.lng);n++;}
  return n?{lat:lat/n,lng:lng/n}:undefined;
}
function slotPrice(s?:Slot){return s?.price?Math.round(s.price*(100-s.discount)/100):null;}
export function rankPhotos(photos:Photo[],shops:Map<string,Shop>,slots:Slot[],rates:Record<string,number>,q:PortfolioQuery,asOf:string,after?:PortfolioPosition){
  const rank=q.sort==='recommend'&&!q.shopId;
  const required=q.requireSlot||q.collection==='vacancy'||q.collection==='deal';
  const origin=center(shops,q);
  const best=new Map<string,{value:number;slot:Slot}>();
  for(const slot of slots){
    if(q.collection==='deal'&&(!slot.discount||!slot.price))continue;
    if(q.collection&&q.collection!=='all'&&!slot.direct)continue;
    const shop=shops.get(slot.shop);
    if(!shop || (slot.direct&&!shop.is_partner))continue;
    const price=slotPrice(slot)??shop.min_price;
    if(q.maxPrice!=null&&slot.price&&price>q.maxPrice)continue;
    const fit=q.wantedMinute==null ? .5:Math.max(0,1-Math.abs(minutes(slot.time)-q.wantedMinute)/180);
    const value=w.reliability*Number(slot.confidence)+w.time*fit;
    const prev=best.get(slot.shop);
    if(!prev||value>prev.value||(value===prev.value&&slot.time<prev.slot.time))best.set(slot.shop,{value,slot});
  }
  const scores=new Map<string,number>();
  const rows:Ranked[]=[];
  const search=q.search.toLowerCase();
  const cutoff=new Date(asOf).toISOString().replace('Z','000Z');
  for(const p of photos){
    if(p.at>cutoff||(q.category&&p.category!==q.category)||(q.shopId&&q.shopId!==p.shop))continue;
    const s=shops.get(p.shop);
    if(!s||!inRegion(s.gu,q.region))continue;
    if(search&&![s.name,s.gu,p.category,p.name].some(v=>v?.toLowerCase().includes(search)))continue;
    const b=best.get(p.shop);
    if(required&&!b)continue;
    const price=slotPrice(b?.slot)??p.price??s.min_price;
    if(q.maxPrice!=null&&(!price||price>q.maxPrice))continue;
    let score=scores.get(p.shop);
    if(score===undefined){
      const distance=origin&&valid(s)&&origin.lat>=33&&origin.lng>=124?Math.hypot((s.lat-origin.lat)*111,(s.lng-origin.lng)*89):null;
      const n=Math.max(0,s.review_count||0);
      const rating=(Math.min(5,Number(s.rating)||4.5)*n+4.5*30)/(n+30)/5;
      const quality=(rating+Math.min(1,Math.log1p(n)/Math.log(501)))/2;
      score=(b?.value??0)+w.proximity*(distance===null ? .5:1/(1+distance/5))+w.response*(rates[p.shop]??.5)+w.quality*quality;
      scores.set(p.shop,score);
    }
    const bonus=!required&&!q.category?([.24,.10,.04][q.interests.indexOf(p.category)]||0):0;
    const affinity=rank?Math.round(100000*(score+bonus+w.completeness*(price>0?1:.5))):0;
    rows.push({id:p.id,archivedAt:p.at,round:1,affinity,slot:b?.slot});
  }
  if(rank){
    const groups=new Map<string,Ranked[]>();
    for(const r of rows){
      const shop=r.id.slice(0,r.id.indexOf(':'));
      const group=groups.get(shop);
      if(group)group.push(r);else groups.set(shop,[r]);
    }
    const page:Ranked[]=[];
    let max=0;
    for(const group of groups.values()){group.sort(compare);max=Math.max(max,group.length);}
    for(let i=(after?.round??1)-1;i<max&&page.length<=q.limit;i++){
      const batch:Ranked[]=[];
      for(const group of groups.values()){
        const row=group[i];
        if(!row)continue;
        row.round=i+1;
        if(!after||compare(row,after)>0)batch.push(row);
      }
      page.push(...batch.sort(compare).slice(0,q.limit+1-page.length));
    }
    return page;
  }
  rows.sort(compare);
  return rows.filter(r=>!after||compare(r,after)>0).slice(0,q.limit+1);
}
export class PgPortfolioRepository implements IPortfolioRepository {
  private response:Record<string,number> = {};
  private nextUpdate = 0;
  constructor(private readonly db: Pool, private readonly counts?: (event:string,days:number,limit:number)=>Promise<{shopId:string;count:number}[]>) {
    if(counts)void this.catalog().catch(()=>{});
  }

  private clickRates(photos: Photo[]) {
    const fetchCounts=this.counts;
    if(fetchCounts && Date.now()>=this.nextUpdate){
      this.nextUpdate=Date.now()+3600000;
      // No GA round trip on the feed request; keep the last good snapshot on failure.
      void Promise.all(['impression','card_click'].map(key=>fetchCounts(key,29,25000)))
        .then(([seen,clicked])=>{this.response=responseScores(seen,clicked,new Map(photos.map(p=>[p.shop,p.category])));})
        .catch(()=>{this.nextUpdate=Date.now()+900000;});
    }
    return this.response;
  }
  async interests(userId: string): Promise<string[]> {
    const { rows } = await this.db.query(`SELECT category FROM (
      SELECT s.category, sum(h.weight) AS score FROM (
        SELECT shop_id, 3 AS weight FROM favorites WHERE user_id=$1
        UNION ALL SELECT shop_id, 1 FROM shop_view_events
          WHERE user_id=$1 AND viewed_at>now()-interval '30 days'
      ) h JOIN shops s ON s.id=h.shop_id GROUP BY s.category
    ) ranked WHERE category IN ('네일','헤어','반영구') ORDER BY score DESC,category LIMIT 3`, [userId]);
    return rows.map(row => row.category);
  }
  private ratings=new Map<string,number>();
  private nextRating=0;
  private async refreshRatings(ids:string[]){
    const fresh=new Map<string,number>();
    for(let i=0;i<ids.length;i+=200){
      const {rows}=await this.db.query(`SELECT id,detail->>'rating' AS rating FROM shops WHERE id=ANY($1::text[])`,[ids.slice(i,i+200)]);
      for(const s of rows)if(Number(s.rating)>0&&Number(s.rating)<=5)fresh.set(s.id,Number(s.rating));
    }
    this.ratings=fresh;
  }
  private snapshot?: {photos:Photo[];shops:Map<string,Shop>;expires:number};
  private updating?: Promise<NonNullable<typeof this.snapshot>>;
  private async catalog(){
    if(this.snapshot&&Date.now()<this.snapshot.expires)return this.snapshot;
    if(!this.updating)this.updating=(async()=>{
      const {rows:photos}=await this.db.query<Photo>(`SELECT ${ID} AS id,i.shop_id AS shop,i.work_type AS category,
        to_char(i.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
        i.treatment_name AS name,i.treatment_price AS price FROM ${IMAGES} i`);
      const {rows}=await this.db.query<Shop>(`SELECT id,name,gu,lat,lng,min_price,review_count,is_partner,
        NULL AS rating FROM shops WHERE id=ANY($1::text[])`,[[...new Set(photos.map(p=>p.shop))]]);
      for(const row of rows)row.rating=this.ratings.get(row.id)??4.5;
      if(this.counts && Date.now()>=this.nextRating){
        this.nextRating=Date.now()+86400000;
        void this.refreshRatings(rows.map(r=>r.id)).catch(()=>{this.nextRating=Date.now()+3600000;});
      }
      return this.snapshot={photos,shops:new Map(rows.map(s=>[s.id,s])),expires:Date.now()+120000};
    })().finally(()=>{this.updating=undefined;});
    if(this.snapshot){void this.updating.catch(()=>{});return this.snapshot;}
    return this.updating;
  }
  async list(q: PortfolioQuery, asOf: string, after?: PortfolioPosition):Promise<PortfolioRow[]>{
    if(q.shopId && !q.requireSlot && !q.maxPrice && (!q.collection || q.collection==='all')){
      const region=regionSql(q.region);
      const {rows}=await this.db.query<PortfolioRow>(`SELECT ${FIELDS},1 AS round,0 AS affinity ${ELIGIBLE}
        AND i.shop_id=$1 AND i.archived_at<=$2 AND ($3='' OR i.work_type=$3) AND ($4='' OR s.gu=ANY($9::text[]) OR s.gu LIKE $10::text)
        AND ($5='' OR s.name ILIKE '%'||$5||'%' OR i.work_type ILIKE '%'||$5||'%')
        AND ($6::timestamptz IS NULL OR i.archived_at<$6 OR (i.archived_at=$6 AND ${ID}>$7))
        ORDER BY i.archived_at DESC,${ID} LIMIT $8`,[q.shopId,asOf,q.category,q.region,q.search,after?.archivedAt??null,after?.id??'',q.limit+1,region.labels,region.prefix]);
      return rows;
    }
    const {photos,shops}=await this.catalog();
    const {rows:slots}=await this.db.query<Slot>(`SELECT shop_id AS shop,to_char(start_time,'HH24:MI') AS time,date::text,
      1 AS confidence,true AS direct,service_price AS price,discount_pct AS discount,service_items[1] AS name
      FROM partner_live_slots
      UNION ALL
      SELECT shop_id,to_char(start_time,'HH24:MI'),date::text,
        CASE WHEN verified_at>=now()-interval '6 hours' THEN 0.7 WHEN verified_at>=now()-interval '12 hours' THEN 0.45 ELSE 0.2 END,
        false,NULL,0,NULL FROM slots WHERE source='scraper' AND status='waiting'
        AND date=(now() AT TIME ZONE 'Asia/Seoul')::date AND start_time>(now() AT TIME ZONE 'Asia/Seoul')::time
        AND verified_at>=now()-interval '24 hours' AND catalog_slot_is_fresh(shop_id,source,verified_at)`);
    const picked=rankPhotos(photos,shops,slots,this.clickRates(photos),q,asOf,after);
    // Always resolve current publication, redaction and suppression state before returning a card.
    const current=new Map((await this.findMany(picked.map(p=>p.id))).map(row=>[row.id,row]));
    return picked.flatMap(({id,round,affinity,slot})=>{
      const row=current.get(id);
      if(!row)return [];
      if(slot?.direct&&!row.offer)return [];
      if(q.maxPrice!=null){
        const price=slotPrice(slot)??row.treatmentPrice??row.shopMinPrice;
        if(!price||price>q.maxPrice)return [];
      }
      const offer=slot?.direct?{name:slot.name,price:slot.price,discount:slot.discount,time:slot.time,date:slot.date}:null;
      return [{...row,round,affinity,offer,matchTime:q.requireSlot&&slot&&!slot.direct?slot.time:null}];
    });
  }
  /** Same eligibility as the feed's deal collection: a live owner discount with a price and a public photo. */
  async dealShops(): Promise<{region:string|null;count:number}[]> {
    const {rows}=await this.db.query<{region:string|null;count:number}>(`SELECT s.gu AS region,count(DISTINCT i.shop_id)::int AS count ${ELIGIBLE}
      AND i.shop_id IN (SELECT shop_id FROM partner_live_slots WHERE discount_pct>0 AND service_price>0)
      GROUP BY s.gu`);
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
    const {rows}=await this.db.query<PortfolioRow>(`SELECT live.* FROM unnest($1::text[],$2::text[],$3::text[]) k(shop,post,hash)
      CROSS JOIN LATERAL (SELECT ${FIELDS},1 AS round,0 AS affinity ${ELIGIBLE}
      AND i.shop_id=k.shop AND i.post_code=k.post AND i.sha256=k.hash LIMIT 1) live`,
      [keys.map(k=>k[0]),keys.map(k=>k[1]),keys.map(k=>k[2])]);
    return rows;
  }
}
