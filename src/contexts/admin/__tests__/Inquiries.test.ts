import { readFileSync } from 'fs';
import { join } from 'path';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { errorMiddleware } from '../../../shared/middleware/error.middleware';
import { INQUIRY_MIGRATION_SQL } from '../infrastructure/inquiryMigration';
import { AdminController } from '../interface/AdminController';
import { InquiryController, instagramId } from '../interface/InquiryController';

const db = new PGlite();
const pool = { query: async (sql: string, params?: unknown[]) => {
  const result = await db.query(sql, params);
  return { ...result, rowCount: result.affectedRows };
} } as unknown as Pool;
const OWNER = '00000000-0000-4000-8000-00000000000a';
const admin = new AdminController(pool);
const issue = jest.fn().mockResolvedValue({ code: 'CDEFGHJK', shopName: '하나네일' });
Object.assign(admin, { partnerCode: { execute: issue }, sse: { pushNow: jest.fn() } });
const app = express().use(express.json());
app.post('/inquiries', new InquiryController(pool).submit);
app.get('/admin/inquiries', admin.listInquiries);
app.patch('/admin/inquiries/:inquiryId', admin.updateInquiry);
app.post('/admin/partner-codes', admin.createPartnerCode);
app.use(errorMiddleware);
const list = async (status: string) => (await request(app).get(`/admin/inquiries?status=${status}`).expect(200)).body.inquiries;

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE shop_inquiries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shop_name text NOT NULL, contact text NOT NULL,
      gu text NOT NULL, category text NOT NULL, note text, status text NOT NULL DEFAULT 'pending',
      created_at timestamptz DEFAULT now(), reviewed_at timestamptz);
    CREATE TABLE shops(id text PRIMARY KEY, name text);
    CREATE TABLE owner_accounts(id uuid PRIMARY KEY, name text, nickname text, email text, created_at timestamptz DEFAULT now());
    CREATE TABLE owner_shops(owner_id uuid, shop_id text, linked_at timestamptz DEFAULT now(), unlinked_at timestamptz);
    INSERT INTO shops VALUES('1','하나네일'),('2','하나네일 2호점');`);
  await db.exec(INQUIRY_MIGRATION_SQL);
  await db.exec(INQUIRY_MIGRATION_SQL);
}, 30_000);
beforeEach(() => db.exec('TRUNCATE shop_inquiries, owner_accounts, owner_shops'));
afterAll(() => db.close());

it('db 파일과 기동 시 실행하는 SQL이 같다', () => {
  const file = readFileSync(join(__dirname, '../../../../db/migration_inquiries.sql'), 'utf8');
  expect(file.slice(file.indexOf('\n') + 1)).toBe(INQUIRY_MIGRATION_SQL.slice(1));
});

it.each([['@Hana.Nail', 'hana.nail'], ['https://www.instagram.com/hana_nail/?hl=ko', 'hana_nail'], [' hana ', 'hana'], ['@', null], [1, null]])(
  '인스타그램 %s → %s', (input, id) => { expect(instagramId(input)).toBe(id); });

it('구글폼 문의를 받고, 같은 제출이 다시 와도 한 건만 남긴다', async () => {
  await request(app).post('/inquiries').send({ instagram: '@hana', contact: '카톡 hana1' }).expect(201);
  await request(app).post('/inquiries').send({ instagram: 'hana', contact: '카톡 hana1' }).expect(201);
  await request(app).post('/inquiries').send({ instagram: 'duri' }).expect(201);
  await request(app).post('/inquiries').send({ contact: '010' }).expect(400);
  await request(app).post('/inquiries').send({ shopName: '세나', contact: '010', gu: '강남구', category: '네일' }).expect(201);
  expect((await list('pending')).map((i: { instagram: string; contact: string }) => [i.instagram, i.contact]).sort())
    .toEqual([['duri', '@duri'], ['hana', '카톡 hana1'], [null, '010']].sort());
});

it('접수 → 확인 중 → 코드 발송 → 연동 완료로 바뀐다', async () => {
  await request(app).post('/inquiries').send({ instagram: 'hana' });
  const [{ id }] = await list('pending');
  await request(app).patch(`/admin/inquiries/${id}`).send({ status: 'linked' }).expect(400);
  await request(app).patch(`/admin/inquiries/${id}`).send({ status: 'reviewing' }).expect(200);
  expect(await list('reviewing')).toHaveLength(1);

  await request(app).post('/admin/partner-codes').send({ shopId: '1', email: 'a@b.c', inquiryId: 'x' }).expect(404);
  expect(issue).not.toHaveBeenCalled();
  await request(app).post('/admin/partner-codes').send({ shopId: '1', email: 'a@b.c', inquiryId: id }).expect(201);
  expect(await list('code_sent')).toMatchObject([{ shopId: '1', linkedShopName: '하나네일', email: 'a@b.c' }]);

  await db.exec(`INSERT INTO owner_accounts(id,name,email) VALUES('${OWNER}','김하나','a@b.c');
    INSERT INTO owner_shops(owner_id,shop_id,linked_at) VALUES('${OWNER}','1',now() + interval '1 second')`);
  expect(await list('code_sent')).toHaveLength(0);
  expect(await list('linked')).toHaveLength(1);

  // 같은 인스타그램으로 다시 문의하면 기존 사장님의 추가 매장으로 보인다
  await request(app).post('/inquiries').send({ instagram: '@hana' });
  expect(await list('pending')).toMatchObject([{ ownerId: OWNER, ownerName: '김하나', ownerEmail: 'a@b.c', ownerShopCount: 1 }]);
});

it('코드 발급이 실패하면 문의 상태를 바꾸지 않고, 예전 승인 문의는 확인 중으로 보인다', async () => {
  await request(app).post('/inquiries').send({ instagram: 'hana' });
  const [{ id }] = await list('pending');
  issue.mockRejectedValueOnce(new Error('x'));
  await request(app).post('/admin/partner-codes').send({ shopId: '1', inquiryId: id }).expect(500);
  expect(await list('pending')).toHaveLength(1);
  await db.exec("UPDATE shop_inquiries SET status = 'approved'");
  expect(await list('reviewing')).toMatchObject([{ status: 'reviewing', ownerId: null }]);
});
