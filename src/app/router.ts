import { Router } from 'express';
import { portfolioRouter } from '../contexts/catalog/interface/portfolio.routes';
import { Controllers } from './composition-root';
import { authRouter } from '../contexts/auth/interface/auth.routes';
import { catalogRouter } from '../contexts/catalog/interface/catalog.routes';
import { reservationRouter } from '../contexts/reservation/interface/reservation.routes';
import { favoriteRouter } from '../contexts/favorite/interface/favorite.routes';
import { notificationRouter } from '../contexts/notification/interface/notification.routes';
import { userRouter } from '../contexts/user/interface/user.routes';
import { ownerRouter } from '../contexts/owner/interface/owner.routes';
import { webRouter } from '../contexts/catalog/interface/web.routes';
import { adminRouter } from '../contexts/admin/interface/admin.routes';
import { requireInternalKey } from '../shared/middleware/auth.middleware';

export function buildRouter(controllers: Controllers): Router {
  const router = Router();
  router.use('/portfolios', portfolioRouter(controllers.portfolio));

  router.get('/health', (_req, res) => res.json({ status: 'ok' }));

  router.use('/auth',          authRouter(controllers.auth));
  router.use('/shops',         catalogRouter(controllers.catalog));
  router.use('/slots',         reservationRouter(controllers.reservation));
  router.use('/favorites',     favoriteRouter(controllers.favorite));
  router.use('/notifications', notificationRouter(controllers.notification, controllers.slotAlert));
  router.use('/users',         userRouter(controllers.user));
  router.use(controllers.partnerOperations);
  router.use(controllers.searchBanners);
  router.use(controllers.partnerApplications);
  router.use('/owner',         ownerRouter(controllers.ownerAuth, controllers.ownerSlots, controllers.analytics, controllers.ownerDashboard, controllers.ownerShops));
  router.use('/web',           webRouter(controllers.webCatalog));  // 소비자 웹 raw 카탈로그(RDS)
  router.use('/admin',         adminRouter(controllers.admin));
  router.post('/analytics/events', controllers.admin.insights.collect);

  router.post('/inquiries', controllers.inquiry.submit);  // SO-000a
  router.get('/marketing/img/:date/:file', controllers.admin.marketingImg); // 마케팅 이미지(S3 presigned 302, 공개)
  router.get('/img/*', controllers.admin.imgProxy); // 범용 이미지(샵 사진 등) S3 presigned 302, 공개

  // 내부 관리 API (X-Internal-Key 필요, 서버간 통신용)
  router.post('/internal/partner-codes', requireInternalKey, controllers.ownerInternal.createCode);
  router.get('/internal/partner-engagement', requireInternalKey, controllers.admin.partnerEngagement); // 디코 리포트용
  router.get('/internal/ga4/channels', requireInternalKey, controllers.admin.internalGa4Channels); // 유입 진단
  router.get('/internal/app-metrics', requireInternalKey, controllers.admin.appMetrics); // 디코 앱 지표 리포트
  router.post('/internal/partners', requireInternalKey, controllers.admin.internalSetPartner); // 팀이 파트너샵 등록·해제(관리자 페이지 없이)
  router.get('/internal/partners',  requireInternalKey, controllers.admin.internalListPartners);
  router.get('/internal/aws-cost', requireInternalKey, controllers.admin.awsCost); // 이번 달 AWS 비용(관리자 페이지 없이)
  router.get('/internal/inquiries', requireInternalKey, controllers.admin.listInquiries); // 사장님 도입 문의(관리자 페이지 없이 조회, ?status=pending)
  router.post('/internal/slots/sync', requireInternalKey, controllers.slotSync.handle); // 스크래퍼 → RDS 슬롯 동기화
  router.get('/internal/slots/open-now', requireInternalKey, controllers.slotSync.openNowHandler); // 초록핀 재계산용
  router.get('/internal/shops/source-backoff', requireInternalKey, controllers.shopInternal.sourceBackoff);
  router.post('/internal/shops/source-backoff', requireInternalKey, controllers.shopInternal.sourceBackoff);
  router.get('/internal/shops/crawl-health', requireInternalKey, controllers.shopInternal.crawlHealth);
  router.get('/internal/shops/public-metadata', requireInternalKey, controllers.shopInternal.generalTargets);
  router.post('/internal/shops/public-metadata', requireInternalKey, controllers.shopInternal.generalRecord);
  router.post('/internal/shops/request-budget', requireInternalKey, controllers.shopInternal.generalReserve);
  router.get('/internal/shops/catalog-audit', requireInternalKey, controllers.shopInternal.catalogAudit);
  router.get('/internal/shops/business-photos', requireInternalKey, controllers.businessPhotos.targets);
  router.post('/internal/shops/business-photos', requireInternalKey, controllers.businessPhotos.record);
  router.get('/internal/shops/semas-candidates', requireInternalKey, controllers.semasCandidates.targets);
  router.post('/internal/shops/semas-candidates', requireInternalKey, controllers.semasCandidates.record);
  router.get('/internal/shops/targets',  requireInternalKey, controllers.shopInternal.targets);   // 스크래퍼 타깃
  router.get('/internal/shops/partner-targets', requireInternalKey, controllers.shopInternal.partnerTargets);
  router.post('/internal/shops/daily-slots', requireInternalKey, controllers.shopInternal.refreshDailySlots);
  router.post('/internal/shops/partner-refresh', requireInternalKey, controllers.shopInternal.refreshPartner);
  router.get('/internal/shops/favorite-targets', requireInternalKey, controllers.shopInternal.favoriteTargets); // 빈자리 알림 고빈도 타깃(즐겨찾기)
  router.get('/internal/shops/meta',     requireInternalKey, controllers.shopInternal.meta);      // 알림용 샵 메타
  router.post('/internal/shops/summary', requireInternalKey, controllers.shopInternal.summary);   // slot_summary
  router.post('/internal/shops/reconcile-today-open', requireInternalKey, controllers.shopInternal.reconcileTodayOpen);
  router.post('/internal/marketing/snapshot', requireInternalKey, controllers.admin.internalMarketingSnapshot); // 마케팅 스킬
  router.get('/internal/shops/seo',            requireInternalKey, controllers.shopInternal.seoShops);        // seo_generate.py (카테고리×지역 상위N)
  router.get('/internal/shops/price-targets',  requireInternalKey, controllers.shopInternal.priceTargets);    // price_sync
  router.post('/internal/shops/prices',        requireInternalKey, controllers.shopInternal.updatePrices);
  router.get('/internal/shops/partner-unsynced', requireInternalKey, controllers.shopInternal.partnerUnsynced); // sync_partners
  router.post('/internal/shops/enrich',        requireInternalKey, controllers.shopInternal.enrichShop);
  router.post('/internal/shops/events',        requireInternalKey, controllers.shopInternal.updateEvents);  // enrich_events
  router.post('/internal/shops/details',       requireInternalKey, controllers.shopInternal.updateDetails); // price_sync(영업시간·평점·리뷰)

  return router;
}
