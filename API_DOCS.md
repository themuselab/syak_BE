# Syak Backend API 문서

**Base URL (Production):** `https://api.themuselab.kr/api/v1`  
**Base URL (Local):** `http://localhost:3000/api/v1`

> 2026-07-09부터 운영 API는 HTTPS 도메인으로 전환되었습니다.
> 구 주소 `http://54.116.107.78/api/v1` 는 폐기 예정입니다. 앱 연동 가이드: [09-frontend-integration.md](docs/09-frontend-integration.md)

---

## 인증 방식

**모든 인증은 HttpOnly 쿠키로 한다. `Authorization: Bearer` 는 서버가 읽지 않는다.**

| 전달 | 값 | 대상 |
|---|---|---|
| `Cookie: syak_access=<jwt>` | 소비자 액세스 토큰 (15분) | 소비자 인증 필요 API |
| `Cookie: syak_refresh=<jwt>` | 소비자 갱신 토큰 (1일, path=`/api/v1/auth/token/refresh`) | 토큰 갱신 전용 |
| `Cookie: syak_owner_access=<jwt>` | 사장님 액세스 토큰 | 사장님 인증 필요 API |
| `Cookie: syak_admin=<token>` | 어드민 세션 (SameSite=Strict, 8시간) | 관리자 API |
| `X-Internal-Key: <INTERNAL_API_KEY>` | 서버간 비밀키 | 내부 API (GitHub Actions 전용) |

쿠키 속성은 `COOKIE_SECURE` / `COOKIE_SAME_SITE` 환경변수로 제어한다 (운영: `true` / `none`).
네이티브 앱은 HTTP 클라이언트의 쿠키 저장소를 켜야 한다 → [09-frontend-integration.md](docs/09-frontend-integration.md)

---

## 헬스체크

| Method | Path | 설명 |
|---|---|---|
| `GET` | `/health` | 서버 상태 확인 |

**Response:** `200 ok`

---

## 소비자 인증 `/auth`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `POST` | `/auth/kakao` | - | 카카오 로그인 |
| `POST` | `/auth/naver` | - | 네이버 로그인 |
| `POST` | `/auth/apple` | - | 애플 로그인 |
| `POST` | `/auth/link/:provider` | Cookie | 소셜 계정 추가 연동 |
| `POST` | `/auth/token/refresh` | - | 액세스 토큰 갱신 |
| `DELETE` | `/auth/signout` | Cookie | 로그아웃 |

**POST `/auth/:provider` Request:**
```json
{ "access_token": "소셜_SDK로_받은_토큰" }
```
`code`가 아니라 **소셜 SDK가 발급한 access_token**을 보낸다. 서버는 이를 카카오/네이버/애플에
직접 검증하며, 서버에 소셜 앱 키를 두지 않는다. (Apple만 `APPLE_TEAM_ID`로 audience를 검증)

**Response `200`(기존 유저) / `201`(신규 유저):**
```json
{ "user": { "id": "uuid", "nickname": "홍길동", "profileImage": null }, "isNewUser": false }
```
**토큰은 응답 바디에 없다.** `Set-Cookie`로 `syak_access`(15분), `syak_refresh`(1일)가 내려온다.

**POST `/auth/token/refresh`** → `204 No Content`. `syak_refresh` 쿠키를 읽어 새 `syak_access`를 심는다.

---

## 샵 목록/상세 `/shops`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/shops` | - | 샵 목록 |
| `GET` | `/shops/:shopId` | - | 샵 상세 |
| `POST` | `/shops/:shopId/reservation-click` | - | 예약 클릭 이벤트 기록 |

### GET `/shops` 쿼리 파라미터

| 파라미터 | 타입 | 예시 | 설명 |
|---|---|---|---|
| `q` | string | `천호` | 샵·시술·동네 통합 검색(상호 / 시술 분야 / 구 / 도로명 주소 부분일치) |
| `categories` | string | `네일,헤어` | 카테고리 필터 (콤마 구분, 복수 OR) |
| `districts` | string | `강남구,서초구` | 구 필터 (콤마 구분) |
| `price_min` / `price_max` | number | `10000` | 가격 범위(원, min_price 기준) |
| `is_partner` | boolean | `true` | 샥 파트너만 |
| `price_tiers` | string | `1만원대,2만원대` | 가격대 필터 |
| `sort` | string | `price_asc` | 정렬: `default` `price_asc` `price_desc` `partner` |
| `has_event` | boolean | `true` | 이벤트 있는 샵만 |
| `has_slot` | boolean | `true` | 오늘 오픈 샵만 |
| `slot_date` | string | `2026-07-03` | 특정 날짜 슬롯 있는 샵만 (YYYY-MM-DD) |
| `slot_time` | string | `14:00` | `slot_date`와 함께 사용, 특정 시간 필터 |
| `page` | number | `1` | 페이지 번호 (기본값: 1) |
| `limit` | number | `20` | 페이지당 결과 수 (기본값: 20, 최대: 100) |

**카테고리 목록:** `네일` `헤어` `왁싱` `반영구` `속눈썹` `마사지` `피부` `태닝`

**GET `/shops` Response:**
```json
{
  "items": [
    {
      "id": "1683892292",
      "name": "1022뷰티살롱",
      "region": "서울",
      "district": "하남시",
      "minPrice": 29000,
      "priceTier": "2만원대",
      "categories": ["속눈썹"],
      "todayOpen": true,
      "slotSummary": [{ "name": "스타일리스트명", "times": ["10:00", "10:30"] }],
      "eventDesc": "이벤트 설명",
      "eventPrice": "이벤트 가격",
      "isPartner": false,
      "lat": 37.5665,
      "lng": 126.978,
      "reviewCount": 127,
      "photos": ["https://...", "https://...", "https://..."],
      "introduction": null
    }
  ],

> `photos` — 목록은 작업 사진(`detail.images.gallery`) 앞 3장. 갤러리가 없을 때만 대표 이미지 1장.
> 상세(`GET /shops/:id`)는 갤러리 전체를 내려준다.
> `introduction` — 한 줄 소개(`detail.introduction`). **스크래퍼가 아직 채우지 않아 현재는 전부 null**이며,
> 값이 들어오면 앱 목록 카드의 두 번째 줄에 자동으로 표시된다(없으면 업종 → 지역 순으로 대체).

  "total": 1500,
  "page": 1,
  "limit": 20
}
```

**GET `/shops/:shopId` Response:** (목록 필드 + 아래 추가)
```json
{
  "...목록 필드 전부...",
  "bizId": "네이버_플레이스_ID",
  "bookingUrl": "https://m.booking.naver.com/...",
  "bookingType": "naver",
  "reservationRoutes": [
    { "type": "naver", "label": "네이버로 예약", "value": "https://m.booking.naver.com/..." },
    { "type": "instagram", "label": "인스타로 문의", "value": "https://www.instagram.com/..." }
  ],
  "phone": "02-1234-5678",
  "roadAddress": "경기 하남시 미사강변대로 80",
  "menus": [
    { "name": "젤네일", "price": 35000, "recommend": true }
  ],
  "reviews": [
    {
      "body": "리뷰 내용",
      "images": ["https://..."],
      "keywords": ["친절해요", "깔끔해요"],
      "ownerReply": "감사합니다"
    }
  ]
}
```

---

## 슬롯 `/slots`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/slots/shop/:shopId` | - | 특정 샵의 슬롯 목록 |
| `GET` | `/slots/search` | - | 슬롯 검색 |

---

## 즐겨찾기 `/favorites` (소비자 인증 필요)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/favorites` | Cookie | 즐겨찾기 목록 |
| `POST` | `/favorites/:shopId` | Cookie | 즐겨찾기 추가 |
| `DELETE` | `/favorites/:shopId` | Cookie | 즐겨찾기 삭제 |

---

## 알림 `/notifications`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/notifications` | Cookie | 내 매장 알림 목록 (빈자리·주변) |
| `GET` | `/notifications/settings` | Cookie | 알림 설정 조회 |
| `PATCH` | `/notifications/settings` | Cookie | 알림 설정 변경 |
| `POST` | `/notifications/slot-alerts` | Cookie | 빈자리 알림 신청 (샵·날짜·시간, 1회 알림 후 종료, **샥 파트너 샵만** — 아니면 409 `SLOT_ALERT_PARTNER_ONLY`) — docs/05 |
| `GET` | `/notifications/slot-alerts` | Cookie | 내 빈자리 알림 신청 목록 (활성 + 최근 7일 종료) |
| `DELETE` | `/notifications/slot-alerts` | Cookie | 빈자리 알림 신청 일괄 삭제 (`{ ids }`) |
| `POST` | `/notifications/devices` | **없음** | 익명 디바이스 등록 (앱소식 수신용 FCM 토큰) |
| `GET` | `/notifications/app-news` | **없음** | 전역 앱 소식 목록 (로그인 무관) |
| `POST` | `/notifications/app-news` | Cookie(admin) | 앱 소식 발행 + 전 디바이스 푸시 |
| `DELETE` | `/notifications/app-news/:id` | Cookie(admin) | 앱 소식 삭제 |
| `POST` | `/notifications/internal/dispatch` | X-Internal-Key | 새 빈자리 알림 발송 (스크래퍼 전용) |

**빈자리/주변 알림 흐름**: 스크래퍼(`themuselab/syak`)가 매시간 슬롯을 수집하며
**직전 대비 새로 생긴 오늘 빈자리**만 골라 `/internal/dispatch` 로 POST → 서버가 해당 샵을
즐겨찾기했거나 주변 반경 안에 있는 유저에게 FCM 푸시 + 알림 저장.

**앱 소식(공지/마케팅)**: 로그인과 무관한 전역 피드. 앱은 실행 시 `POST /devices` 로 FCM 토큰을
등록해두고, 알림 탭에서 `GET /app-news` 를 함께 노출한다. 관리자가 `POST /app-news` 로 발행하면
수신 켠 모든 디바이스에 푸시된다.

**POST `/notifications/devices` Request:**
```json
{ "deviceId": "설치마다-고유-id", "fcmToken": "…", "platform": "ios", "appNewsEnabled": true }
```
`deviceId`/`fcmToken` 필수. 로그인 상태로 호출하면 유저와 연결된다(선택). → `204`

**POST `/notifications/app-news` Request (admin):**
```json
{ "title": "제목", "body": "내용", "link": "https://…", "imageUrl": "https://…" }
```
→ `201 { "news": { "id", "title", "body", "link", "imageUrl", "publishedAt" }, "pushed": 1234 }`

**POST `/notifications/internal/dispatch` Request:**
```json
{ "events": [ { "shopId": "123", "shopName": "샵", "shopLat": 37.5, "shopLng": 127.0, "slotDate": "2026-07-18", "slotTime": "14:00" } ] }
```
→ `{ "dispatched": N }` (N = 저장된 알림 수. 오늘 날짜 슬롯만 처리)

---

## 유저 `/users` (소비자 인증 필요)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/users/me` | Cookie | 내 프로필 조회 |
| `DELETE` | `/users/me` | Cookie | 회원 탈퇴 |

---

## 문의 `/inquiries`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `POST` | `/inquiries` | - | 도입 문의 제출. 구글폼 스크립트는 `instagram`(필수)·`contact`(선택), 그 밖에는 `shopName`·`contact`·`gu`·`category` |

---

## 사장님 `/owner`

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `POST` | `/owner/auth/kakao` | - | 사장님 카카오 로그인 |
| `POST` | `/owner/auth/naver` | - | 사장님 네이버 로그인 |
| `POST` | `/owner/auth/apple` | - | 사장님 애플 로그인 |
| `POST` | `/owner/auth/token/refresh` | - | 사장님 토큰 갱신 |
| `POST` | `/owner/auth/sign-out` | Cookie(owner) | 사장님 로그아웃 |
| `POST` | `/owner/auth/code` | Cookie(owner) | 파트너 코드로 샵 연결 |
| `GET` | `/owner/auth/me` | Cookie(owner) | 사장님 내 정보 |
| `GET` | `/owner/slots` | Cookie(owner) + 샵연결 | 내 슬롯 목록 |
| `POST` | `/owner/slots` | Cookie(owner) + 샵연결 | 슬롯 등록 |
| `PATCH` | `/owner/slots/:slotId` | Cookie(owner) + 샵연결 | 슬롯 수정 |
| `DELETE` | `/owner/slots/:slotId` | Cookie(owner) + 샵연결 | 슬롯 삭제 |
| `GET` | `/owner/analytics` | Cookie(owner) + 샵연결 | 내 샵 분석 데이터 |

---

## 관리자 `/admin` (어드민 세션 필요)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `POST` | `/admin/auth/login` | - | 관리자 로그인 |
| `POST` | `/admin/auth/logout` | - | 관리자 로그아웃 |
| `GET` | `/admin/events` | Cookie | SSE 실시간 대시보드 스트림 |
| `GET` | `/admin/dashboard` | Cookie | 대시보드 요약 (SSE fallback) |
| `GET` | `/admin/owners` | Cookie | 사장님 계정 목록 |
| `DELETE` | `/admin/owners/:ownerId/shop` | Cookie | 사장님-샵 연결 해제 |
| `POST` | `/admin/partner-codes` | Cookie | 파트너 코드 발급 (shopId 기반) |
| `GET` | `/admin/partner-codes/shop/:shopId` | Cookie | 코드 발급 전 파트너·연동 상태 확인 |
| `GET` | `/admin/naver-place/:placeId` | Cookie | 네이버 플레이스 정보 조회 |
| `GET` | `/admin/partner-shops` | Cookie | 파트너샵 연동 현황 |
| `GET` | `/admin/shops` | Cookie | 전체 샵 목록 |
| `POST` | `/admin/shops` | Cookie | 샵 등록 |
| `PATCH` | `/admin/shops/:shopId` | Cookie | 샵 수정 |
| `DELETE` | `/admin/shops/:shopId` | Cookie | 샵 삭제 |
| `GET` | `/admin/users` | Cookie | 소비자 회원 목록 |
| `PATCH` | `/admin/users/:userId/status` | Cookie | 회원 상태 변경 |
| `GET` | `/admin/inquiries` | Cookie | 도입 문의 목록 |
| `PATCH` | `/admin/inquiries/:inquiryId` | Cookie | 도입 문의 상태 변경 |
| `GET` | `/admin/marketing/dates` | Cookie | 마케팅 스냅샷 보유 날짜 |
| `GET` | `/admin/marketing/trend` | Cookie | 마케팅 지표 추세 |
| `GET` | `/admin/marketing` | Cookie | 마케팅 스냅샷 (날짜 지정/최신) |
| `POST` | `/admin/marketing/images/generate` | Cookie | 시안 이미지 생성 (NVIDIA FLUX) |
| `DELETE` | `/admin/marketing/images/:imageId` | Cookie | 시안 이미지 삭제 (Storage 포함) |
| `GET` | `/admin/daily-report` | Cookie | 전날 요약 리포트 (첫 진입 모달) |
| `GET` | `/admin/shops/filters` | Cookie | 샵 필터 옵션 (카테고리 · 시도/시군구) |
| `GET` | `/admin/stats/shop-views` | Cookie | 샵 조회수 통계 |
| `GET` | `/admin/stats/reservation-clicks` | Cookie | 예약 클릭 통계 |
| `GET` | `/admin/stats/cancel-requests` | Cookie | 취소 요청 통계 |
| `GET` | `/admin/stats/partner-conversion` | Cookie | 파트너 전환 통계 |
| `GET` | `/admin/stats/visitors` | Cookie | 방문자 추이 |
| `GET` | `/admin/trends` | Cookie | 트렌드 (30일) |

---

## 내부 API (서버간 통신 전용)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `POST` | `/internal/partner-codes` | X-Internal-Key | 파트너 코드 생성 (내부용) |

---

## 공통 에러 응답

```json
{ "code": "ERROR_CODE", "message": "에러 메시지" }
```

| HTTP 코드 | 의미 |
|---|---|
| `400` | 잘못된 요청 파라미터 |
| `401` | 인증 필요 / 토큰 만료 |
| `403` | 권한 없음 |
| `404` | 리소스 없음 |
| `500` | 서버 내부 오류 |
