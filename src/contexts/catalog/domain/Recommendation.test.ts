import {interpret,responseScores,weights} from './Recommendation';
const ask=(search:string)=>interpret({category:'',region:'',shopId:'',interests:[],sort:'recommend',limit:24,search});
test('rank weights sum to one',()=>expect(Object.values(weights).reduce((a,b)=>a+b,0)).toBeCloseTo(1));
test('parse location, start price and local time',()=>{
 expect(ask('강남에서 오후 6시 반 네일 5만원 이하 찾아줘').query).toMatchObject({search:'',category:'네일',region:'강남구',wantedMinute:1110,maxPrice:50000,requireSlot:true});
 expect(ask('오늘 빈자리 보여줘').query.requireSlot).toBe(true);
 expect(ask('내일 네일').unsupported).toBeTruthy();
 expect(ask('25:00 추천').unsupported).toBeTruthy();
 expect(ask('하늘네일').query.search).toBe('하늘네일');
});
test('sparse clicks shrink toward mean',()=>{
 const scores=responseScores([{shopId:'1',count:1},{shopId:'2',count:1000},{shopId:'3',count:1000}],[{shopId:'1',count:1},{shopId:'2',count:500}]);
 expect(scores['1']).toBeLessThan(scores['2']);
 expect(scores['3']).toBeLessThan(.5);
 expect(responseScores([],[])).toEqual({});
});

test('업종별 클릭률 차이를 기록이 적은 샵에도 반영한다',()=>{
 const categories=new Map([['1','네일'],['2','헤어'],['3','네일'],['4','헤어'],['5','헤어']]);
 const scores=responseScores([{shopId:'1',count:10000},{shopId:'2',count:10000},{shopId:'5',count:1000}],
  [{shopId:'1',count:193},{shopId:'2',count:50},{shopId:'5',count:60}],categories);
 expect(scores['3']).toBeGreaterThan(.55); // 노출이 없어도 업종 평균을 따른다
 expect(scores['4']).toBeLessThan(.45);
 expect(scores['5']).toBeGreaterThan(scores['3']); // 반응이 좋은 샵은 업종과 관계없이 올라간다
 expect(responseScores([],[],categories)).toEqual({});
});

import {rankPhotos} from '../infrastructure/PgPortfolioRepository';
test('ranking honors owner trust, time, budget, location, diversity and cursor',()=>{
 const now='2026-01-02T10:00:00Z';
 const photos=['1','2','1','3'].map((shop,i)=>({shop,id:shop+':'+i,at:'2026-01-01',name:null,price:null,category:'네일'}));
 const shops=new Map(['1','2','3'].map(id=>[id,{id,name:'샵',gu:'강남구',is_partner:id==='1',lat:37,lng:id==='3'?128:127,min_price:30000,review_count:50,rating:4.6}]));
 const slots=['1','2'].map(shop=>({shop,time:'18:00',date:now,confidence:shop==='1'?1:.7,direct:shop==='1',price:shop==='1'?35000:null,discount:0,name:null}));
 const q=ask('오늘 오후 6시 네일 추천').query;
 const rows=rankPhotos(photos,shops,slots,{},q,now);
 expect(rows.map(r=>r.id)).toEqual(['1:0','2:1','1:2']);
 expect(rankPhotos(photos,shops,slots,{},q,now,rows[0])).toEqual(rows.slice(1));
 expect(rankPhotos(photos,shops,slots,{},{...q,maxPrice:31000},now).map(r=>r.id)).toEqual(['2:1']);
 expect(rankPhotos(photos,shops,slots,{},{...q,collection:'vacancy'},now)).toHaveLength(2);
 slots[0].time='14:00';
 expect(rankPhotos(photos,shops,slots,{},q,now)[0].id).toBe('2:1');
 expect(rankPhotos(photos,shops,[],{},{...q,requireSlot:false,anchorShop:'3'},now)[0].id).toBe('3:3');
});
