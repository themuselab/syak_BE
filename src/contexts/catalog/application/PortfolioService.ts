import { interpret } from '../domain/Recommendation';
import { countDeals, DealCounts } from '../domain/Region';
import { isShopPhoto } from '../domain/ShopPhotos';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { Errors } from '../../../shared/errors/AppError';
import { ICacheService } from '../../../shared/cache/ICacheService';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';
import { PORTFOLIO_CATEGORIES, PortfolioCard, PortfolioPosition, PortfolioQuery, PortfolioRow } from '../domain/Portfolio';

type Cursor = { v: 1; asOf: string; scope: string; interests: string[]; anchorShop?: string; after: PortfolioPosition };
export class PortfolioService {
  private readonly pending = new Map<string, Promise<PortfolioRow[]>>();
  constructor(private readonly repository: IPortfolioRepository, private readonly secret: string,
    private readonly bucket: string, private readonly signImage: (key: string) => Promise<string>, private readonly cache?: ICacheService,
    private readonly thumbnails?: { get(key: string): Promise<Buffer> }, private readonly imageCdn = '') {}
  private scope(q: PortfolioQuery, userId?: string): string {
    return createHash('sha256').update(JSON.stringify([q.category,q.region,q.search,q.shopId,q.sort,q.collection??'all',userId??''])).digest('hex');
  }
  private encode(cursor: Cursor): string {
    const body=Buffer.from(JSON.stringify(cursor)).toString('base64url');
    return `${body}.${createHmac('sha256',this.secret).update(body).digest('base64url')}`;
  }
  private decode(value: string, scope: string): Cursor {
    try {
      if(value.length>4096) throw new Error();
      const [body,signature,...extra]=value.split('.');
      const expected=createHmac('sha256',this.secret).update(body).digest();
      const actual=Buffer.from(signature,'base64url');
      if(extra.length||actual.length!==expected.length||!timingSafeEqual(actual,expected)) throw new Error();
      const cursor=JSON.parse(Buffer.from(body,'base64url').toString()) as Cursor;
      if(cursor.v!==1||cursor.scope!==scope||Date.now()-Date.parse(cursor.asOf)>3600000||!Number.isFinite(Date.parse(cursor.asOf))) throw new Error();
      return cursor;
    } catch { throw Errors.validation({field:'cursor',message:'목록을 새로고침해 주세요'}); }
  }
  private card(row: PortfolioRow): PortfolioCard {
    return {id:row.id,shopId:row.shopId,shopName:row.shopName,region:row.region,category:row.category,
      imageUrl:`/api/v1/portfolios/${row.id}/image`,sourceUrl:row.sourceUrl,archivedAt:row.archivedAt,
      thumbnailUrl:this.thumbnails?`${this.imageCdn}/api/v1/portfolios/${row.id}/thumbnail/480${row.imageRevision?'/'+row.imageRevision:''}`:undefined,
      shopImageUrl:isShopPhoto(row.shopImageUrl)?row.shopImageUrl:null,shopMinPrice:row.shopMinPrice,isPartner:row.isPartner,matchTime:row.matchTime,offer:row.offer,treatmentName:row.treatmentName??null,treatmentPrice:row.treatmentPrice??null,tags:[]};
  }
  async list(q: PortfolioQuery, cursor?: string, userId?: string) {
    if(!this.secret) throw Errors.internal();
    const scope=this.scope(q,userId);
    const previous=cursor?this.decode(cursor,scope):undefined;
    const asOf=previous?.asOf??new Date(Math.floor(Date.now()/120000)*120000).toISOString();
    const intent=interpret(q);
    if(intent.unsupported) return {items:[],nextCursor:null,asOf,answer:intent.unsupported};
    q=intent.query;
    const history=previous || !userId || q.sort==='latest' ? [] : await this.repository.interests(userId);
    const interests=previous?.interests??(history.length?history:q.interests);
    if(previous && (q.anchorShop || previous.anchorShop))q={...q,anchorShop:previous.anchorShop};
    const query={...q,interests:interests.filter(x=>(PORTFOLIO_CATEGORIES as readonly string[]).includes(x)).slice(0,3)};
    const cacheKey='portfolio:personal-v1:page:'+createHash('sha256').update(JSON.stringify([query,asOf,previous?.after])).digest('hex');
    // Slot availability and deal eligibility must be checked for every request.
    const pageCache=(!q.collection||q.collection==='all')&&!q.requireSlot&&!q.search&&q.maxPrice==null&&!q.anchorShop?this.cache:undefined;
    const cached=await pageCache?.get<PortfolioRow[]>(cacheKey);
    let rows = cached;
    if (!rows) {
      let pending = this.pending.get(cacheKey);
      if (!pending) {
        pending = this.repository.list(query,asOf,previous?.after);
        this.pending.set(cacheKey,pending);
      }
      try { rows = await pending; if (pageCache) await pageCache.set(cacheKey,rows,120); }
      finally { if(this.pending.get(cacheKey) === pending) this.pending.delete(cacheKey); }
    }
    const page=rows.slice(0,q.limit);
    const last=page[page.length-1];
    const nextCursor=rows.length>q.limit&&last?this.encode({v:1,scope,asOf,interests:query.interests,anchorShop:q.anchorShop,
      after:{round:last.round,affinity:last.affinity,archivedAt:last.archivedAt,id:last.id}}):null;
    // Cached ranking is short-lived, but suppression/review and shop metadata are always live.
    const current=cached?new Map((await this.repository.findMany(page.map(row=>row.id))).map(row=>[row.id,row])):null;
    return {items:page.flatMap(row=>{const value=current?current.get(row.id):row;return value?[this.card(value)]:[];}),nextCursor,asOf,answer:intent.summary};
  }
  private counting?: Promise<DealCounts>;
  /** 지역별 할인 중인 샵 수. 공개 집계라 사용자 구분 없이 1분 캐시한다. */
  async dealCounts(): Promise<DealCounts> {
    const key='portfolio:deal-counts:v1';
    const cached=await this.cache?.get<DealCounts>(key);
    if(cached)return cached;
    this.counting??=(async()=>{
      const counts=countDeals(await this.repository.dealShops());
      await this.cache?.set(key,counts,60);
      return counts;
    })().finally(()=>{this.counting=undefined;});
    return this.counting;
  }
  async detail(id: string) { const row=await this.repository.find(id); if(!row)throw Errors.notFound(); return this.card(row); }
  async image(id: string) {
    return this.signImage(await this.imageKey(id));
  }
  async thumbnail(id: string, revision?: string) {
    const key = await this.imageKey(id,revision);
    if (!this.thumbnails) throw Errors.notFound();
    return this.thumbnails.get(key);
  }
  private async imageKey(id: string, revision?: string) {
    const row=await this.repository.find(id);
    if(!row||!this.bucket||row.s3Bucket!==this.bucket) throw Errors.notFound();
    if(revision && revision!==row.imageRevision) throw Errors.notFound();
    const original=/^catalog-portfolios\/instagram\/([0-9]+)\/([a-f0-9]{64})\.jpg$/.exec(row.s3Key);
    const redacted=/^catalog-portfolios\/redacted\/([0-9]+)\/([a-f0-9]{64})\/([a-f0-9]{64})\.jpg$/.exec(row.s3Key);
    const validOriginal=original && original[1]===row.shopId && !row.imageRevision;
    const validRedacted=redacted && redacted[1]===row.shopId && redacted[3]===row.imageRevision && redacted[2]===row.id.split(':')[2];
    const ownerId=row.id.split(':')[1];
    const validOwner=/^owner_[a-f0-9-]{36}$/.test(ownerId) && !row.imageRevision && row.s3Key===`catalog-portfolios/owner/${row.shopId}/${ownerId.slice(6)}/${row.id.split(':')[2]}.jpg`;
    if(!validOriginal&&!validRedacted&&!validOwner) throw Errors.notFound();
    return row.s3Key;
  }
}
