import { Router } from 'express';
import { AdminController } from './AdminController';
import { requireAdminAuth } from '../../../shared/middleware/admin-auth.middleware';
import { adminGoogleAuth } from './AdminGoogleAuth';

export function adminRouter(admin: AdminController): Router {
  const router = Router();

  // ── 로그인/로그아웃 (인증 불필요) ──────────────────────────────
  router.get('/auth/google/config', adminGoogleAuth.config);
  router.post('/auth/google', adminGoogleAuth.login);
  router.post('/auth/logout', admin.logout);

  // ── 이하 관리자 인증 필요 ─────────────────────────────────────
  router.use(requireAdminAuth);

  router.get('/insights/funnel', (_req, res) => res.status(410).json({ message: 'GA 기준 대시보드로 변경되었습니다. 화면을 새로고침해 주세요.' }));
  router.get('/insights/ga4-funnel', admin.insights.funnel);
  router.get('/insights/ga4', admin.insights.ga);
  router.get('/insights/integrations', admin.insights.integrations);
  router.get('/explorer/schema', admin.insights.schema);
  router.post('/explorer/query', admin.insights.query);
  router.post('/partner-shops/register', admin.internalSetPartner);

  router.get('/events',                      admin.stream);            // SSE 실시간 (AD-002~AD-012 대시보드)
  router.get('/dashboard',                   admin.dashboardSummary);  // AD-001 (SSE fallback 초기 로드)
  router.get('/daily-report',                admin.dailyReport);       // 첫 진입 일일 리포트 모달

  // 사장님 계정 관리
  router.get('/owners',                      admin.listOwners);            // AD-012
  router.get('/owners/:ownerId',             admin.getOwner);
  router.delete('/owners/:ownerId/shops/:shopId', admin.unlinkOwner);
  router.delete('/owners/:ownerId/shop',     admin.unlinkOwner);           // AD-011

  // 파트너 코드 발급
  router.post('/partner-codes',              admin.createPartnerCode);           // AD-010 (기존 shopId 기반)
  router.get('/partner-codes/shop/:shopId',  admin.partnerCodeShop);             // 발급 전 파트너·연동 상태 확인
  router.get('/naver-place/:placeId',        admin.naverPlaceSearch);            // 네이버 플레이스 조회

  // 파트너샵 연동 현황
  router.get('/partner-shops',              admin.listPartnerShops);       // AD-011

  // 전체 샵 DB 조회 + 등록/수정/삭제
  router.get('/shops/filters',              admin.listShopFilters);        // 카테고리·지역 선택지
  router.get('/shops',                      admin.listAllShops);           // AD-009
  router.post('/shops',                     admin.createShop);             // AD-008
  router.patch('/shops/:shopId',            admin.updateShop);             // AD-009
  router.delete('/shops/:shopId',           admin.deleteShop);             // AD-009

  // 소비자 회원 목록 + 정지/차단
  router.get('/users',                      admin.listUsers);              // AD-006
  router.patch('/users/:userId/status',     admin.updateUserStatus);       // AD-007
  router.delete('/users/:userId',           admin.deleteUser);             // 테스트 계정 완전 삭제

  // 도입 문의 (SO-000a 폼 → 관리자 검토 → AD-008 샵 등록)
  router.get('/inquiries',                  admin.listInquiries);          // AD-008
  router.patch('/inquiries/:inquiryId',     admin.updateInquiry);          // AD-008

  // 마케팅 성과 스냅샷 (인스타·쓰레드·메타 광고 — GitHub Actions가 Supabase에 축적)
  router.get('/marketing/dates',            admin.listMarketingDates);
  router.get('/marketing/trend',            admin.listMarketingTrend);   // 카드 클릭 시 추세 그래프
  router.get('/marketing',                  admin.getMarketing);
  router.post('/marketing/images/generate',  admin.generateMarketingImages); // NVIDIA FLUX → Storage (기본 5장, ~15초)
  router.delete('/marketing/images/:imageId', admin.deleteMarketingImage);   // Storage 객체 + 스냅샷 동시 삭제
  router.post('/marketing/threads/reply',     admin.threadsReply);           // 댓글에 직접 답글 등록
  router.post('/marketing/threads/draft',     admin.threadsDraft);           // 주제로 새 글 초안 추천
  router.post('/marketing/threads/post',      admin.threadsPost);            // 새 쓰레드 글 발행

  // 통계 (Supabase events 기반 — GA4 이관 후 대체 예정)
  router.get('/stats/shop-views',           admin.shopViewStats);          // AD-002
  router.get('/stats/reservation-clicks',   admin.reservationClickStats);  // AD-003
  router.get('/stats/cancel-requests',      admin.cancelRequestStats);     // AD-004
  router.get('/stats/partner-conversion',   admin.partnerConversionStats); // AD-005
  router.get('/stats/visitors',             admin.visitorTrend);            // web 방문자 추이
  router.get('/trends',                     admin.getTrends);               // 트렌드 (30일)

  // GA4 (Data API — 행동/마케팅 분석). 실시간 운영 지표는 위 RDS 기반 유지
  router.get('/ga4/overview',               admin.ga4OverviewHandler);      // 활성 사용자/세션/예약클릭
  router.get('/ga4/shop-views',             admin.ga4ShopViewsHandler);     // 샵 상세조회 Top
  router.get('/ga4/reservations',           admin.ga4ReservationsHandler);  // 예약클릭 Top + 총합
  router.get('/ga4/acquisition',            admin.ga4AcquisitionHandler);   // 유입 경로
  router.get('/aws-cost',                   admin.awsCost);                 // 이번 달 AWS 비용 + 프리티어 잔여

  return router;
}
