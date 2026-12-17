import express from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import { searchBanners } from '../search-banners';

jest.mock('../../shared/middleware/admin-auth.middleware', () => ({
  requireAdminAuth: (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => (req.get('role') === 'admin' ? next() : res.sendStatus(403)),
}));

const query = jest.fn();
const app = express()
  .use(express.json())
  .use(searchBanners({ query } as unknown as Pool));
const admin = '/admin/search-banners';
const draft = {
  title: '봄 네일',
  subtitle: '',
  category: '네일',
  position: 1,
  enabled: false,
};
beforeEach(() => {
  query.mockReset();
});

test('비회원은 관리 목록과 비공개 이미지에 접근할 수 없다', async () => {
  await request(app).get(admin).expect(403);
  await request(app)
    .get(admin + '/abc')
    .expect(403);
  await request(app).post(admin).send(draft).expect(403);
  expect(query).not.toHaveBeenCalled();
});
test('공개 목록은 노출 조건과 정렬을 적용한다', async () => {
  query.mockResolvedValueOnce({ rows: [] });
  await request(app).get('/search-banners').expect(200, []);
  expect(query.mock.calls[0][0]).toContain('WHERE enabled ORDER BY position');
});
test('지원하지 않는 카테고리와 이미지 형식을 거부한다', async () => {
  for (const extra of [
    { category: '기타' },
    { artwork: 'data:image/svg+xml;base64,AA==' },
    { position: -1 },
  ])
    await request(app)
      .post(admin)
      .set('role', 'admin')
      .send({ ...draft, ...extra })
      .expect(400);
  expect(query).not.toHaveBeenCalled();
});
test('비공개 문구 배너를 만들 수 있다', async () => {
  query.mockResolvedValueOnce({ rowCount: 1 });
  await request(app).post(admin).set('role', 'admin').send(draft).expect(204);
  expect(query.mock.calls[0][1].slice(1, 7)).toEqual([
    '봄 네일',
    '',
    '네일',
    1,
    false,
    null,
  ]);
});
