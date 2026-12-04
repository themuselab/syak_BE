import { publicShopImageUrl } from '../infrastructure/S3Service';

const original = process.env.S3_PUBLIC_CDN_BASE_URL;
afterEach(() => {
  if (original === undefined) delete process.env.S3_PUBLIC_CDN_BASE_URL;
  else process.env.S3_PUBLIC_CDN_BASE_URL = original;
});

test('공개 샵 사진만 HTTPS CDN으로 연결한다', () => {
  process.env.S3_PUBLIC_CDN_BASE_URL = 'https://images.themuselab.kr/';
  expect(publicShopImageUrl('shops/123/photo.jpg')).toBe('https://images.themuselab.kr/shops/123/photo.jpg');
  for (const key of ['catalog-portfolios/instagram/123/a.jpg', 'private/backup.dump', 'shops/../private/a', 'shops/%2e%2e/a']) {
    expect(publicShopImageUrl(key)).toBeNull();
  }
});

test('CDN 미설정 또는 잘못된 주소면 기존 서명 경로를 유지한다', () => {
  delete process.env.S3_PUBLIC_CDN_BASE_URL;
  expect(publicShopImageUrl('shops/123/photo.jpg')).toBeNull();
  process.env.S3_PUBLIC_CDN_BASE_URL = 'http://images.themuselab.kr';
  expect(publicShopImageUrl('shops/123/photo.jpg')).toBeNull();
});
