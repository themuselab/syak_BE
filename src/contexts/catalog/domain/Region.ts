// shops.gu 라벨: 서울 "강남구", 광역시 "부산 중구", 도 "수원시".
// 도의 시·군은 라벨만으로 시/도를 알 수 없으므로 현재 샵이 없는 곳까지 전체 목록을 둔다.
// "고성군"은 강원·경남에 모두 있어 라벨로 구분할 수 없다. 잘못된 도에 보이지 않도록 넣지 않는다.
const DISTRICTS = {
  서울: '강남구 강동구 강북구 강서구 관악구 광진구 구로구 금천구 노원구 도봉구 동대문구 동작구 마포구 서대문구 서초구 성동구 성북구 송파구 양천구 영등포구 용산구 은평구 종로구 중구 중랑구',
  부산: '', 대구: '', 인천: '', 광주: '', 대전: '', 울산: '',
  세종: '세종시',
  경기: '수원시 성남시 고양시 일산 부천시 안양시 안산시 남양주시 용인시 광명시 하남시 구리시 과천시 의정부시 김포시 시흥시 군포시 의왕시 화성시 평택시 파주시 광주시 오산시 이천시 안성시 여주시 양평군 포천시 동두천시 양주시 가평군 연천군',
  강원: '춘천시 원주시 강릉시 동해시 태백시 속초시 삼척시 홍천군 횡성군 영월군 평창군 정선군 철원군 화천군 양구군 인제군 양양군',
  충북: '청주시 충주시 제천시 보은군 옥천군 영동군 증평군 진천군 괴산군 음성군 단양군',
  충남: '천안시 공주시 보령시 아산시 서산시 논산시 계룡시 당진시 금산군 부여군 서천군 청양군 홍성군 예산군 태안군',
  전북: '전주시 군산시 익산시 정읍시 남원시 김제시 완주군 진안군 무주군 장수군 임실군 순창군 고창군 부안군',
  전남: '목포시 여수시 순천시 나주시 광양시 담양군 곡성군 구례군 고흥군 보성군 화순군 장흥군 강진군 해남군 영암군 무안군 함평군 영광군 장성군 완도군 진도군 신안군',
  경북: '포항시 경주시 김천시 안동시 구미시 영주시 영천시 상주시 문경시 경산시 의성군 청송군 영양군 영덕군 청도군 고령군 성주군 칠곡군 예천군 봉화군 울진군 울릉군',
  경남: '창원시 진주시 통영시 사천시 김해시 밀양시 거제시 양산시 의령군 함안군 창녕군 남해군 하동군 산청군 함양군 거창군 합천군',
  제주: '제주시 서귀포시',
} as const;
export type Province = keyof typeof DISTRICTS;
const byLabel = new Map<string, Province>();
for (const [province, labels] of Object.entries(DISTRICTS))
  for (const label of labels.split(' ')) if (label) byLabel.set(label, province as Province);

const isProvince = (value: string): value is Province => Object.prototype.hasOwnProperty.call(DISTRICTS, value);

/** "부산 중구" → 부산, "수원시" → 경기. "광주시"(경기)와 "광주 북구"(광역시)는 공백으로 구분된다. */
export function provinceOf(gu: string | null | undefined): Province | undefined {
  if (!gu) return undefined;
  const prefix = gu.split(' ')[0];
  return byLabel.get(gu) ?? (isProvince(prefix) ? prefix : undefined);
}
/** region은 시/도 단축명이면 그 전체, 아니면 기존처럼 gu 완전일치다. */
export function inRegion(gu: string | null | undefined, region: string): boolean {
  return !region || (isProvince(region) ? provinceOf(gu) === region : gu === region);
}
/** inRegion과 같은 조건을 SQL로 쓰기 위한 값. `gu = ANY(labels) OR gu LIKE prefix` */
export function regionSql(region: string): { labels: string[]; prefix: string | null } {
  return isProvince(region)
    ? { labels: [region, ...DISTRICTS[region].split(' ').filter(Boolean)], prefix: `${region} %` }
    : { labels: [region], prefix: null };
}
export interface DealCounts { total: number; provinces: Record<string, number>; districts: Record<string, number> }
export function countDeals(rows: { region: string | null; count: number }[]): DealCounts {
  const result: DealCounts = { total: 0, provinces: {}, districts: {} };
  for (const { region, count } of rows) {
    result.total += count;
    if (!region) continue;
    result.districts[region] = (result.districts[region] ?? 0) + count;
    const province = provinceOf(region);
    if (province) result.provinces[province] = (result.provinces[province] ?? 0) + count;
  }
  return result;
}
