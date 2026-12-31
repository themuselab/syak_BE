import type { PortfolioQuery } from './Portfolio';

export const weights = {
  reliability: .30, proximity: .20, time: .15, response: .15, quality: .10, completeness: .10,
} as const;

type Count = {shopId: string; count: number};
/**
 * 샵별 사진 클릭률을 0~1 점수로 바꾼다(전체 평균이면 0.5).
 * 노출이 적은 샵은 같은 업종의 평균으로 당긴다. 업종마다 클릭률이 몇 배씩 달라서, 전체 평균으로 당기면
 * 기록이 적은 대부분의 샵이 업종과 관계없이 같은 점수가 된다.
 */
export function responseScores(exposures: Count[], clicks: Count[], categories: Map<string,string> = new Map()): Record<string,number> {
  const byShop = new Map(clicks.map(x => [x.shopId,x.count]));
  const samples = exposures.filter(x => /^\d+$/.test(x.shopId) && x.count > 0)
    .map(x => ({id:x.shopId,n:x.count,k:Math.min(x.count,byShop.get(x.shopId) || 0)}));
  const total = samples.reduce((a,x)=>a+x.n,0);
  const mean = samples.reduce((a,x)=>a+x.k,0) / (total || 1);
  if (!mean) return {};
  const groups = new Map<string,{n:number;k:number}>();
  for (const {id,n,k} of samples) {
    const category = categories.get(id);
    if (!category) continue;
    const group = groups.get(category) ?? {n:0,k:0};
    group.n+=n;group.k+=k;groups.set(category,group);
  }
  // 업종 평균에는 1,000회, 샵에는 50회 노출만큼의 기본값을 둔다.
  const expected = (id: string) => {
    const group = groups.get(categories.get(id) ?? '');
    return group ? (group.k+1000*mean)/(group.n+1000) : mean;
  };
  const score = (ctr: number) => Number((ctr/(ctr+mean)).toFixed(5));
  return Object.fromEntries([
    ...[...categories.keys()].map(id => [id,score(expected(id))]),
    ...samples.map(({id,n,k}) => [id,score((k+50*expected(id))/(n+50))]),
  ]);
}

const districts: Record<string,string> = {
  강남:'강남구',홍대:'마포구',합정:'마포구',성수:'성동구',건대:'광진구',잠실:'송파구',
  서초:'서초구',신림:'관악구',용산:'용산구',분당:'성남시',판교:'성남시',수원:'수원시',부천:'부천시',
  일산:'고양시',해운대:'해운대구',서면:'부산진구',
};

// Translate supported Korean requests into the same filters used by the feed.
export function interpret(q:PortfolioQuery) {
  const input=q.search.trim();
  if(!input || q.shopId || !/추천|찾아|보여|이하|미만|빈자리|핫딜|오늘|내일|예약\s*가능|\d+시|\d+:\d\d/.test(input)) return {query:q};
  if(/내일|모레|다음 주|주말|월요일|화요일|수요일|목요일|금요일|토요일|일요일/.test(input))
    return {query:q,unsupported:'현재는 오늘 남은 시간만 찾을 수 있어요.'};
  const query={...q};
  let rest=input;
  const cost=rest.match(/(\d[\d,]*(?:\.\d+)?)\s*(만|천)?\s*원?\s*(이하|미만|까지|이내)/);
  if(cost){
    const amount=Number(cost[1].replace(/,/g,''))*(cost[2]==='만'?10000:cost[2]==='천'?1000:1);
    if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000)return {query:q,unsupported:'가격을 확인해 주세요.'};
    query.maxPrice=amount-(cost[3]==='미만'?1:0);
    rest=rest.replace(cost[0],' ');
  }
  const time=rest.match(/(오전|오후|저녁|밤|아침)?\s*(\d{1,2})(?:시\s*(?:(\d{1,2})분|(반))?|:(\d{2}))/);
  if(time){
    let hour=Number(time[2]);
    const minute=Number(time[3]||time[5]||(time[4]?30:0));
    if(hour>23 || minute>59 || (time[1] && (hour<1||hour>12)))return {query:q,unsupported:'시간을 확인해 주세요.'};
    if(time[1])hour=hour%12+(/오후|저녁|밤/.test(time[1])?12:0);
    query.wantedMinute=hour*60+minute;
    rest=rest.replace(time[0],' ');
  }else if(/오전|오후|저녁|아침/.test(rest)){
    query.wantedMinute=/오전|아침/.test(rest)?600:/저녁/.test(rest)?1140:900;
    rest=rest.replace(/오전|오후|저녁|아침/,' ');
  }
  query.requireSlot=query.wantedMinute!==undefined || /오늘|빈자리|예약\s*가능/.test(input);
  if(/핫딜|할인/.test(input))query.collection='deal';
  const category=rest.match(/반영구|네일|헤어|미용실/);
  if(category){query.category=category[0]==='미용실'?'헤어':category[0];rest=rest.replace(category[0],' ');}
  const place=rest.match(/(?:^|\s)([가-힣]{1,6}(?:구|시|군))(?=에서|에|\s|$)/);
  if(place){query.region=place[1];rest=rest.replace(place[0],' ');}
  else for(const [name,gu] of Object.entries(districts)){
    if(rest.includes(name)){query.region=gu;rest=rest.replace(name,' ');break;}
  }
  rest=rest.replace(/오늘|추천(?:해)?(?:\s*(?:줘|주세요))?|찾아\s*(?:줘|주세요)|보여\s*(?:줘|주세요)|예약\s*가능한?|빈자리|핫딜|할인|근처|디자인|주세요|해주세요|샵|매장/g,' ')
    .split(/\s+/).filter(x=>!['에','에서','로','근방','주변','위주로','내','취향','맞는','으로','쯤','대','있는','가능한','중','만','좀','해줘','해','줘','을','를'].includes(x)).join(' ').trim();
  query.search=rest;
  const m=query.wantedMinute;
  const summary=[query.region,query.category,query.collection==='deal'?'핫딜':'',
    query.requireSlot?'오늘 빈자리':'',m===undefined?'':String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')+' 전후',
    query.maxPrice===undefined?'':'시작가 '+query.maxPrice.toLocaleString('ko-KR')+'원 이하',rest].filter(Boolean).join(' · ');
  return {query,summary:summary||'최근 관심사에 맞춘 추천'};
}
