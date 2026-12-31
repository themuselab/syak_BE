# 08 — 관리자 API

Syak 운영팀 전용 API입니다. **themuselab.contact@gmail.com Google 계정만** 허용합니다.

---

## 인증 방식

Google Identity Services 로그인 → 서버에서 Google 서명·audience·만료·nonce·검증된 이메일 확인 → `syak_admin` 서명 세션 쿠키 (8시간 유효).

| 환경변수 | 설명 |
|---|---|
| `ADMIN_GOOGLE_CLIENT_ID` | Google Cloud 웹 애플리케이션 OAuth 클라이언트 ID |
| `ADMIN_SESSION_SECRET` | 관리자 전용 무작위 서명 비밀키, 32자 이상. 모든 서버 인스턴스에 동일하게 설정 |

`GET /api/v1/admin/auth/google/config`는 5분 유효 nonce와 HttpOnly challenge 쿠키를 발급합니다. `POST /api/v1/admin/auth/google`에 `{credential}`을 전달합니다. 인증 쿠키는 HttpOnly/SameSite=Strict, 운영에서는 Secure입니다.

기존 `/auth/login` 비밀번호 경로 및 고정 토큰 인증은 제거했습니다. 기존 세션은 재로그인이 필요합니다. 소비자/사장님 JWT는 관리자 인증에 사용할 수 없습니다. 허용 이메일은 서버 상수로 고정되어 있습니다.

Google Cloud 승인된 JavaScript 원본에 실제 관리자 HTTPS origin과 개발용 `http://localhost:3100`을 등록합니다. GIS popup 방식으로 redirect URI/client secret은 사용하지 않습니다. API 키나 서비스 계정 키를 OAuth 클라이언트 ID 대신 사용하면 안 됩니다. 개발 환경도 실계정으로 검증하며 설정 누락 시 로그인을 차단합니다.

2026-11-13 설정: Google Cloud `syak-c2ee0`의 `SYAK Admin Web` 클라이언트. 승인 origin은 `https://admin.themuselab.kr`, `http://localhost:3100`. 테스트 사용자는 허용 계정 1개입니다. ECS task definition에 공개 client ID와 Secrets Manager `syak/backend`의 `ADMIN_SESSION_SECRET` 참조를 추가했습니다. 서명키는 기존 고정 토큰과 다르게 새로 생성했으며 소비자 JWT 비밀키와도 분리합니다. 배포 시 백엔드와 관리자 프런트를 함께 반영해야 합니다.

---

## 실시간 대시보드 (SSE)

관리자 대시보드는 **Server-Sent Events**로 실시간 상태를 수신합니다.

```
GET /api/v1/admin/events
Accept: text/event-stream
Cookie: syak_admin=<token>
```

- 연결 즉시 현재 상태 1회 push
- 이후 **15초마다** 자동 갱신
- 다음 이벤트 발생 시 **즉시** push (15초 대기 없음):
  - 소비자 신규 가입
  - 사장님 신규 가입
  - 인증코드로 샵 연동 완료
  - 관리자 파트너 코드 발급
  - 관리자 샵 연동 해제

**SSE 메시지 형식**
```
data: {"users":42,"owners":7,"partnerShops":5,"views7d":1230,"openCodes":3,"pendingInquiries":2,"ts":"2026-06-21T06:20:00.000Z"}
```

| 필드 | 설명 |
|---|---|
| `users` | 소비자 가입자 총 수 |
| `owners` | 사장님 계정 총 수 |
| `partnerShops` | 샵 연동 완료된 사장님 수 |
| `views7d` | 최근 7일 앱 샵 조회 수 |
| `openCodes` | 미사용 유효 인증코드 수 |
| `pendingInquiries` | 검토 대기 중인 도입 문의 수 (관리자 종 알림 뱃지에 사용) |
| `ts` | 집계 기준 시각 (ISO 8601) |

**클라이언트 예시**
```javascript
const es = new EventSource('/api/v1/admin/events', { withCredentials: true });
es.onmessage = (e) => {
  const data = JSON.parse(e.data);
  updateDashboard(data);
};
es.onerror = () => { /* 재연결은 브라우저가 자동 처리 */ };
```

---

## 엔드포인트 목록

| 메서드 | 경로 | 인증 | 설명 |
|---|---|---|---|
| GET | `/admin/auth/google/config` | — | Google 클라이언트 ID·nonce 발급 |
| POST | `/admin/auth/google` | — | Google 토큰 검증·관리자 로그인 |
| POST | `/admin/auth/logout` | — | 로그아웃 |
| GET | `/admin/events` | ✅ | 실시간 SSE 스트림 |
| GET | `/admin/dashboard` | ✅ | 대시보드 요약 (SSE fallback) |
| GET | `/admin/daily-report` | ✅ | 첫 진입 일일 리포트 (전날 요약 + 마케팅 AI 조언) |
| GET | `/admin/owners` | ✅ | 사장님 계정 목록 |
| DELETE | `/admin/owners/:ownerId/shop` | ✅ | 사장님 샵 연동 해제 |
| POST | `/admin/partner-codes` | ✅ | 파트너 인증코드 발급 |
| GET | `/admin/partner-codes/shop/:shopId` | ✅ | 발급 전 파트너 등록·연동 상태 확인 |
| GET | `/admin/naver-place/:placeId` | ✅ | 네이버 플레이스 조회 (프록시) |
| GET | `/admin/partner-shops` | ✅ | 파트너샵 목록 (연동 완료) |
| GET | `/admin/shops/filters` | ✅ | 필터 선택지 (카테고리 · 시/도→시군구 트리) |
| GET | `/admin/shops` | ✅ | 전체 샵 목록 (검색·필터·정렬) |
| POST | `/admin/shops` | ✅ | 샵 등록 |
| PATCH | `/admin/shops/:shopId` | ✅ | 샵 수정 |
| DELETE | `/admin/shops/:shopId` | ✅ | 샵 삭제 |
| GET | `/admin/users` | ✅ | 소비자 가입자 목록 |
| PATCH | `/admin/users/:userId/status` | ✅ | 소비자 계정 정지/해제 |
| GET | `/admin/inquiries?status=` | ✅ | 도입 문의 목록. `pending` 접수, `reviewing` 확인 중, `code_sent` 코드 발송, `linked` 연동 완료, `rejected` 반려. 기존 사장님이면 `ownerId`·`ownerName`·`ownerEmail`·`ownerShopCount` |
| PATCH | `/admin/inquiries/:inquiryId` | ✅ | 상태 변경(`pending`·`reviewing`·`rejected`). `code_sent`는 `POST /admin/partner-codes`에 `inquiryId`를 넣으면 바뀌고, `linked`는 그 매장이 연동되면 자동으로 보인다 |
| GET | `/admin/marketing/dates` | ✅ | 마케팅 스냅샷 보유 날짜 목록 |
| GET | `/admin/marketing/trend` | ✅ | 마케팅 지표 추세 (카드 클릭 그래프용) |
| GET | `/admin/marketing` | ✅ | 마케팅 스냅샷 (특정 날짜 / 없으면 최신) |
| POST | `/admin/marketing/images/generate` | ✅ | 시안 이미지 생성 (NVIDIA FLUX → Storage, 기본 5장) |
| DELETE | `/admin/marketing/images/:imageId` | ✅ | 시안 이미지 삭제 (Storage 객체 + 스냅샷 동시) |
| GET | `/admin/stats/shop-views` | ✅ | 샵별 조회 수 통계 |
| GET | `/admin/stats/reservation-clicks` | ✅ | 예약 버튼 클릭 통계 |
| GET | `/admin/stats/cancel-requests` | ✅ | 취소석 신청 건수 통계 |
| GET | `/admin/stats/partner-conversion` | ✅ | 파트너샵 전환율 |
| GET | `/admin/stats/visitors` | ✅ | 방문자 추이 (web/toss) |
| GET | `/admin/trends` | ✅ | 30일 일별 추세 (가입·코드·조회) |

> ✅ = `syak_admin` 쿠키 필요

---

## POST `/admin/auth/google`

**요청 Body**
```json
{ "credential": "Google Identity Services가 발급한 ID token" }
```

**응답 200**
```json
{ "ok": true }
```
`syak_admin` 쿠키 자동 설정 (8시간, `httpOnly`, `sameSite: strict`)

**에러**
| 코드 | 상황 |
|---|---|
| `ADMIN_UNAUTHORIZED` | 토큰 검증 실패, challenge 누락 또는 만료 |
| `ADMIN_FORBIDDEN` | 허용되지 않은 Google 이메일, 미검증 이메일 또는 nonce 불일치 |

---

## GET `/admin/dashboard`

SSE 미지원 환경이나 초기 로드용 단발성 요약. (필드는 SSE 페이로드와 동일)

**응답 200**
```json
{
  "users": 42,
  "owners": 7,
  "partnerShops": 5,
  "views7d": 1230,
  "openCodes": 3,
  "pendingInquiries": 2
}
```

---

## GET `/admin/daily-report`

관리자 **첫 진입 시 1회** 뜨는 일일 리포트 모달용. 집계 기준은 **KST 어제 00:00 ~ 오늘 00:00**.

**응답 200**
```json
{
  "date": "2026-07-09",
  "views": 110,
  "newUsers": 0,
  "newInquiries": 0,
  "pendingInquiries": 2,
  "marketing": {
    "date": "2026-07-10",
    "instagram": "\"서울에 2만원 대 네일…\" 콘텐츠가 61회 저장으로 …",
    "threads": "\"뷰티샵 원장님 인터뷰…\" 게시물이 86.1K 조회로 …",
    "followUp": "가성비 테마의 네일/페디 콘텐츠를 지속 제작하고 …"
  }
}
```

| 필드 | 설명 |
|---|---|
| `views` | 전날 웹 샵 상세 조회수 |
| `newUsers` | 전날 신규 소비자 회원 |
| `newInquiries` | 전날 신규 도입 문의 |
| `pendingInquiries` | 현재 검토 대기 문의 |
| `marketing` | 최신 마케팅 스냅샷의 AI 조언 (없으면 `null`) |

> 프론트는 `sessionStorage`로 세션당 1회, `localStorage`로 "오늘 하루 보지 않기"를 처리한다.

---

## GET `/admin/marketing/dates`

마케팅 스냅샷이 저장된 날짜 목록 (최신순, 최대 180일).

```json
{ "dates": ["2026-07-10", "2026-07-09"] }
```

---

## GET `/admin/marketing`

특정 날짜 스냅샷. `date` 생략 시 **최신** 스냅샷.

**Query:** `date=YYYY-MM-DD` (선택)

```json
{
  "date": "2026-07-10",
  "data": {
    "metaAds": [{ "label": "광고 지출", "value": "$4.15" }],
    "instagram": {
      "totals": [{ "label": "도달", "value": "32.8K" }],
      "topPosts": [{ "caption": "…", "metric": "저장 61", "sub": "도달 4.6K · 좋아요 20", "url": "https://www.instagram.com/p/…" }],
      "aiAdvice": "…", "aiFollowUp": "…"
    },
    "threads": { "totals": [], "topPosts": [], "aiAdvice": "…", "aiFollowUp": "…" },
    "images": [
      { "id": "2026-07-10-1", "url": "https://…/marketing-images/2026-07-10/1.jpg", "caption": "차 안 · 누드 젤네일", "date": "2026-07-10" }
    ]
  }
}
```

- 데이터가 없으면 `{ "date": null, "data": null }` (관리자는 샘플 표시)
- 지표는 **최근 30일 기준**. `팔로워`/`게시물`만 누적값.
- 수집·저장은 GitHub Actions가 담당 → [10-marketing-automation.md](10-marketing-automation.md)
- `images`는 발행 대기 시안 갤러리 (아래 생성/삭제 API로 관리)

---

## GET `/admin/marketing/trend`

광고 카드 클릭 시 보여줄 **날짜별 추세**. 오래된 → 최신 순.

**Query:** `days` (기본 `30`, 최대 `180`)

```json
{ "snapshots": [{ "date": "2026-07-10", "data": { "metaAds": [] } }] }
```

---

## POST `/admin/marketing/images/generate`

관리자 → 마케팅 → **"이미지 생성"** 버튼. NVIDIA FLUX로 시안을 만들어
Supabase Storage(`marketing-images` 버킷)에 올리고 **오늘 스냅샷의 `data.images` 뒤에 누적**한다.

**Body:** `{ "count": 5 }` (기본 5, 최대 10)

```json
{ "images": [{ "id": "2026-07-10-6", "url": "https://…/6.jpg", "caption": "야경 거리 · 로우키", "date": "2026-07-10" }],
  "added": 5, "failed": 0, "date": "2026-07-10" }
```

- `images`는 **누적 전체 목록**, `added`는 이번에 추가된 장수.
- 병렬 생성이라 5장 기준 **15초 내외**. 프롬프트는 `scripts/marketing/image-recipes.json` 단일 소스.
- 일부가 안전필터(`CONTENT_FILTERED`)에 걸리면 성공분만 저장하고 `failed`로 알린다. 전부 실패하면 500.
- `NVIDIA_API_KEY`(또는 `NVIDIA_API_KEY_FLUX`) 필요.

---

## DELETE `/admin/marketing/images/:imageId`

**Storage 객체와 스냅샷 `data.images` 항목을 함께 삭제**한다. 되돌릴 수 없다.

**Query:** `date=YYYY-MM-DD` (선택. 생략 시 `imageId` 앞 10자에서 유추)

```json
{ "ok": true, "id": "2026-07-10-7", "remaining": 6 }
```

- 없는 이미지는 `404`.
- Storage에서 이미 사라진 경우에도 목록에서는 제거하고 `200`.
- 공개 URL은 CDN에 캐시되어 삭제 직후에도 잠시 `200`으로 응답할 수 있다 (버킷에는 없음).

---

## GET `/admin/owners`

**응답 200**
```json
{
  "owners": [
    {
      "id": "uuid",
      "nickname": "홍길동",
      "profileImage": "https://...",
      "name": "홍길동",
      "email": "owner@example.com",
      "shops": [{ "shopId": "1004494913", "name": "젤리네일", "gu": "강남구" }],
      "shopId": "1004494913",
      "shopName": "젤리네일",
      "shopGu": "강남구",
      "createdAt": "2026-06-01T00:00:00Z",
      "lastSeenAt": "2026-12-31T00:00:00Z"
    }
  ]
}
```

> 최대 200건 반환. `?unlinked=1`이면 연동한 매장이 없는 계정만. `shopId`·`shopName`·`shopGu`는 마지막으로 본 매장이다. `email`은 계정 이메일, 없으면 코드를 받은 이메일.

## GET `/admin/owners/:ownerId`

연동·해제 이력(`shops`)과 그 매장들의 코드 이력(`codes`). 코드 값은 내려주지 않는다.

## DELETE `/admin/owners/:ownerId/shops/:shopId`

그 매장만 연동을 푼다. 그 매장의 열린 빈자리는 마감되고 다른 매장은 그대로다.

---

## DELETE `/admin/owners/:ownerId/shop`

사장님과 **모든** 샵의 연동을 해제합니다. 한 곳만 풀 때는 위 주소를 씁니다. (사장님 계정 삭제가 아님)

**응답 200** `{ "ok": true }`

> 해제 직후 SSE 연결된 관리자에게 즉시 push됩니다.

---

## POST `/admin/partner-codes`

파트너 인증코드를 발급합니다. 발급한 코드를 사장님에게 전달하면 사장님이 웹에서 입력해 샵을 연결합니다.

**요청 Body**
```json
{ "shopId": "1004494913", "email": "owner@example.com" }
```

`email`은 선택. 넣으면 AWS SES로 코드를 보내고 응답 `mail`에 `sent` 또는 `failed`를 담는다(없으면 `null`). 발송에 실패해도 코드는 유효하다.
발신 설정은 `PARTNER_MAIL_FROM`, `PARTNER_MAIL_REPLY_TO`이고 태스크 역할에 `ses:SendEmail` 권한이 필요하다.

**응답 201**
```json
{
  "code": "AB3K7P2Q",
  "expiresAt": "2026-06-28T06:00:00.000Z"
}
```

> 코드는 8자 (대문자+숫자, 혼동 문자 제외), 7일 유효, 1회용. 응답에 `shopId`, `shopName`도 포함한다.
> 새 코드를 발급하면 같은 샵의 미사용 코드는 폐기(만료)된다.

**에러**: `SHOP_NOT_FOUND`(404), `SHOP_NOT_PARTNER`(409, 파트너샵 등록 전), `SHOP_TAKEN`(409, 이미 사장님 계정에 연동된 샵)

---

## GET `/admin/partner-shops`

샵 연동이 완료된 파트너 샵 목록.

**응답 200**
```json
{
  "shops": [
    {
      "id": "1004494913",
      "name": "젤리네일",
      "gu": "강남구",
      "category": "네일",
      "todayOpen": true,
      "ownerId": "uuid",
      "ownerNickname": "홍길동"
    }
  ]
}
```

---

## GET `/admin/shops/filters`

필터 선택지. **지역 목록은 하드코딩하지 않고 DB에서 파생**한다.
- 시군구: `shops.gu` 의 distinct 값
- 시/도: 각 `gu`의 샘플 `detail.roadAddress` 앞부분을 광역자치단체 17개 어휘로 해석해 도출
- 서버 메모리 **30분 캐시**

**응답 200**
```json
{
  "categories": ["네일", "마사지", "반영구", "속눈썹", "왁싱", "태닝", "피부", "헤어"],
  "gus": ["강남구", "부산 금정구", "창원시", "..."],
  "regions": {
    "서울": ["강남구", "강동구", "..."],
    "경남": ["진주시", "창원시"]
  }
}
```

---

## GET `/admin/shops`

Supabase에 등록된 전체 샵 목록 (검색 · 필터 · 정렬 · 페이지네이션).

**Query Parameters**

| 파라미터 | 기본값 | 설명 |
|---|---|---|
| `page` | `1` | 페이지 번호 (50건 단위) |
| `q` | — | 샵명 부분 검색 (ilike) |
| `category` | — | 카테고리 정확 일치 |
| `sido` | — | 시/도. `gu` 없이 주면 해당 시/도의 시군구 전체가 대상 |
| `gu` | — | 시군구 정확 일치 (`sido`보다 우선) |
| `sort` | `name` | 정렬 컬럼 (`name`만 지원) |
| `dir` | `asc` | `asc` \| `desc` |

**응답 200**
```json
{
  "shops": [
    {
      "shopId": "1234567890",
      "name": "달빛네일",
      "gu": "강남구",
      "category": "네일",
      "todayOpen": true,
      "thumbnailUrl": "https://...",
      "isPartner": false,
      "phone": "02-1234-5678",
      "address": "서울 강남구 테헤란로 123",
      "naverReservationUrl": null
    }
  ],
  "total": 41542,
  "page": 1,
  "limit": 50
}
```

> ⚠️ `phone`·`address`는 `shops.detail`(JSONB) 안에 있다. `detail`은 menus/reviews/images를 품은
> 대용량 컬럼이라, 목록 정렬과 함께 `detail->>phone`을 뽑으면 **statement timeout(57014)** 이 난다.
> 그래서 **2단계 조회**(가벼운 목록 → 해당 페이지 id에 대해서만 detail 조회)로 구현되어 있다.

---

## GET `/admin/users`

소비자 앱 가입자 목록 (페이지네이션).

**Query Parameters** `page` (기본 1)

**응답 200** (50건 단위)
```json
{
  "users": [
    {
      "id": "uuid",
      "nickname": "김시야",
      "profileImage": null,
      "createdAt": "2026-06-01T00:00:00Z",
      "favoriteCount": "3"
    }
  ],
  "total": 42,
  "page": 1,
  "limit": 50
}
```

---

## GET `/admin/stats/shop-views`

앱에서 발생한 샵 상세 조회 수 통계.

**Query Parameters**

| 파라미터 | 기본값 | 값 |
|---|---|---|
| `period` | `7d` | `7d` \| `30d` |

**응답 200**
```json
{
  "period": "7d",
  "stats": [
    { "shopId": "1004494913", "shopName": "젤리네일", "gu": "강남구", "views": "128" }
  ]
}
```

> 최대 100개 샵, 조회 수 내림차순.

---

## GET `/admin/stats/cancel-requests`

취소석 알림 발송 건수 (일별).

**Query Parameters** `period` — `7d` | `30d`

**응답 200**
```json
{
  "period": "7d",
  "daily": [
    { "date": "2026-06-15", "count": "12" },
    { "date": "2026-06-16", "count": "9" }
  ],
  "total": 87
}
```

---

## GET `/admin/stats/partner-conversion`

파트너 샵별 앱 조회수 대비 사장님 슬롯 등록 현황.

**응답 200**
```json
{
  "stats": [
    {
      "shopId": "1004494913",
      "shopName": "젤리네일",
      "views7d": "128",
      "ownerSlotsTotal": "15"
    }
  ]
}
```

---

## 에러 코드 (관리자 전용)

| 코드 | HTTP | 상황 |
|---|---|---|
| `ADMIN_UNAUTHORIZED` | 401 | 관리자 쿠키 없음 또는 비밀번호 불일치 |

---

## 내부 API (서버간 통신용)

`X-Internal-Key` 헤더를 사용하는 기계간 API입니다. 관리자 쿠키 불필요.

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/internal/partner-codes` | 파트너 코드 발급 (백엔드 서버에서 직접 호출) |

```
POST /api/v1/internal/partner-codes
X-Internal-Key: <INTERNAL_API_KEY 환경변수>
Content-Type: application/json

{ "shopId": "1004494913" }
```

> 파트너샵이 아니거나 이미 연동된 샵이면 `/admin/partner-codes`와 같은 409를 반환한다.
>
> 환경변수 `INTERNAL_API_KEY`와 헤더 값이 일치하지 않으면 `INTERNAL_KEY_INVALID` (403) 반환.

---

## GET `/internal/app-metrics` — 디코 일일 앱 지표 리포트용

`X-Internal-Key` 필요. 쿼리 `hours`(기본 24, 1~744) = 집계 창(`since` = now − hours). RDS 집계만 사용하며
**각 항목은 쿼리가 실패하면 그 항목만 `null`**(나머지는 정상). 비율은 소수(0~1, 소수점 4자리), 분모 0/null이면 `null`.

```jsonc
{
  "hours": 24, "since": "2026-10-31T00:00:00.000Z",
  "users":     { "new": 3, "total": 120, "regionSet": 40, "pushDevices": 90 }, // regionSet = 현재 관심동네 설정자 누적
  "signups": 3,                       // 신규 가입(users.created_at in window)
  "regionSet": 2,                     // 관심 동네 첫 설정/변경(notification_settings.region_set_at in window)
  "favorites": { "new": 5, "total": 300, "added": 6, "removed": 1 },          // added/removed = favorite_events
  "views":     { "total": 30, "users": 8, "top": [{ "shop_id": "…", "name": "…", "views": 4 }] }, // users = 로그인 조회자
  "notifications": { "sent": 12, "unread": 7 },                                // 알림 row 생성/미읽음
  "slotAlerts":    { "created": 4, "notified": 2 },                            // 빈자리 알림 신청/발송완료
  "push":          { "sent": 10, "opened": 3, "openRate": 0.3 },               // pushed_at / opened_at in window
  "reserveClicks": { "total": 5, "users": 3 },                                 // reservation_click_events
  "conversion":    { "viewToReserve": 0.1667 },                                // reserveClicks.total / views.total
  "partner": {
    "owners": 10, "linked": 6, "newOwners": 0,
    "codesIssued": 0, "codesUsed": 0, "codesOpen": 2, "totalCodes": 12, "totalCodesUsed": 8,
    "ownerSlotsNew": 4, "ownerSlotsTotal": 80,
    "activePartners": 3,              // 연결된 샵 중 최근 30일 사장님 슬롯 ≥1 (hours 와 무관)
    "ownerSlots": { "reserved": 2, "reservedLabel": "실제 예약 완료(사장님 표시 기준)" } // source='owner' AND reserved_at in window
  },
  "catalog": { "shops": 5000, "openSlots": 1200 }
}
```

주의:
- `views.users`는 2026-11-01 `optionalAuth` 적용 이후부터 의미가 있다(그 전 행은 `user_id` NULL).
- `push.sent`는 **Expo 접수 성공**이지 기기 도달이 아니다. `push.opened`는 앱이 `PATCH /notifications/:id/opened`를 호출해야 쌓인다.
- `regionSet`/`favorites.added|removed`/`push.*`는 컬럼·테이블이 생긴 2026-11-01 이후 이벤트만 센다.
- 지표별 출처·한계는 [13-tracking.md](13-tracking.md).

## 내부: 파트너샵 등록·해제 (관리자 페이지 없이, 2026-11-03)

팀이 직접 쓰는 경로. `X-Internal-Key` 필요. web 레포 GitHub Actions **partner** 워크플로(버튼) 또는 `node scripts/partner.mjs`로 호출한다.

| 메서드 | 경로 | 본문/결과 |
|---|---|---|
| POST | `/internal/partners` | `{ place, partner?: true, issueCode?: false }` → `{ shopId, name, isPartner, created, code }` |
| GET | `/internal/partners` | `{ partners: [{ id, name, gu, partner_synced_at, owners, owner_slots_30d }] }` |

- `place`: 네이버 플레이스 링크(`map.naver.com/…/place/123`, `m.place.naver.com/…/123`, `naver.me/…` 단축) 또는 숫자 ID. 샵 id = 네이버 place id.
- DB에 없는 샵이면 네이버 장소 요약(이름·주소·전화·업종·사진·좌표)으로 만든다.
- 등록하면 `partner_synced_at`을 비워 `sync_partners`(매시)가 상세(사진·메뉴)를 다시 받는다.
- `issueCode: true`면 사장님 인증코드(8자리, 7일)를 함께 발급해 돌려준다.
- 사장님이 인증코드로 샵을 연결하면 그 샵도 자동으로 `is_partner = true`가 된다(PgPartnerCodeRepository.redeem).
- 앱: `is_partner`인 샵만 파트너 핀·"샥 파트너" 배지·빈자리 알림이 보인다.
