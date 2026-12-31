import { readFileSync } from 'fs';
import { join } from 'path';
import { PGlite } from '@electric-sql/pglite';
import cookieParser from 'cookie-parser';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import request from 'supertest';

const db = new PGlite();
const run = async (sql: string, params?: unknown[]) => {
  const result = await db.query(sql, params);
  return { ...result, rowCount: result.affectedRows };
};
const pool = { query: run, connect: async () => ({ query: run, release: () => undefined }) } as unknown as Pool;
jest.mock('../../../shared/lib/database', () => {
  process.env.JWT_SECRET = 'test-secret'; // 미들웨어가 불러올 때 읽는다
  return { getRdsPool: () => pool };
});

import { requireLinkedShop, requireOwnerAuth } from '../../../shared/middleware/owner-auth.middleware';
import { errorMiddleware } from '../../../shared/middleware/error.middleware';
import { AdminController } from '../../admin/interface/AdminController';
import { OWNER_SHOPS_MIGRATION_SQL } from '../infrastructure/ownerShopsMigration';
import { linkShop, PgOwnerShopRepository, unlinkShops } from '../infrastructure/ownerShops';
import { OwnerJwtTokenService } from '../infrastructure/OwnerJwtTokenService';
import { OwnerShopsController } from '../interface/OwnerShopsController';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const USER = '00000000-0000-4000-8000-0000000000ff';
const link = (owner: string, shop: string) => linkShop({ query: run } as never, owner, shop, 'code');
const pointer = async (id: string) =>
  (await db.query<{ shop_id: string | null }>('SELECT shop_id FROM owner_accounts WHERE id=$1', [id])).rows[0].shop_id;

const shops = new OwnerShopsController(new PgOwnerShopRepository(pool));
const app = express().use(express.json(), cookieParser());
app.get('/auth/me', requireOwnerAuth, (req, res) => { res.json(req.owner); });
app.get('/shops', requireOwnerAuth, shops.list);
app.post('/shops/:shopId/select', requireOwnerAuth, shops.select);
app.get('/slots', requireOwnerAuth, requireLinkedShop, (req, res) => { res.json(req.owner); });
app.use(errorMiddleware);
const as = (owner: string, req: request.Test, shop?: string) => {
  req.set('Cookie', `syak_owner_access=${new OwnerJwtTokenService().issueTokens(owner, null).accessToken}`);
  return shop ? req.set('x-syak-shop', shop) : req;
};

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, nickname text, profile_image text, status text);
    CREATE TABLE shops(id text PRIMARY KEY, name text, gu text, detail jsonb, representative_image text,
      category text, is_partner boolean, partner_synced_at timestamptz, has_event boolean);
    CREATE TABLE owner_accounts(id uuid PRIMARY KEY, shop_id text, name text, nickname text, email text, profile_image text,
      consumer_id uuid UNIQUE, created_at timestamptz DEFAULT now());
    CREATE UNIQUE INDEX ON owner_accounts(shop_id) WHERE shop_id IS NOT NULL;
    CREATE TABLE owner_social_accounts(owner_id uuid, social_provider text, social_id text);
    CREATE TABLE user_social_accounts(user_id uuid, social_provider text, social_id text);
    CREATE TABLE partner_codes(code text, shop_id text, used boolean, used_by uuid, used_at timestamptz,
      expires_at timestamptz, created_at timestamptz DEFAULT now(), email text, mail_status text);
    CREATE TABLE slots(id serial, shop_id text, owner_id uuid, source text, status text, date date, start_time time);
    CREATE TABLE partner_services(id uuid, owner_id uuid, name text, price int);
    CREATE TABLE partner_photos(id uuid, owner_id uuid, shop_id text, service_id uuid, status text);
    INSERT INTO owner_accounts(id,shop_id) VALUES('${A}','1'),('${B}',NULL);`);
  await db.exec(OWNER_SHOPS_MIGRATION_SQL);
  await db.exec(OWNER_SHOPS_MIGRATION_SQL); // 매 기동 실행해도 안전해야 한다
}, 30_000);
afterAll(() => db.close());

it('db 파일과 기동 시 실행하는 SQL이 같고, 기존 연동을 한 번만 옮긴다', async () => {
  const file = readFileSync(join(__dirname, '../../../../db/migration_owner_shops.sql'), 'utf8');
  expect(file.slice(file.indexOf('\n') + 1)).toBe(OWNER_SHOPS_MIGRATION_SQL.slice(1));
  expect((await db.query('SELECT owner_id, shop_id, linked_via FROM owner_shops')).rows)
    .toEqual([{ owner_id: A, shop_id: '1', linked_via: 'legacy' }]);
});

describe('여러 매장', () => {
  beforeEach(async () => {
    await db.exec(`TRUNCATE owner_shops, owner_accounts, shops, slots, users, owner_social_accounts, user_social_accounts, partner_codes CASCADE;
      INSERT INTO shops(id,name,gu,category,is_partner) SELECT n::text, n||'호점', '강남구', '네일', true FROM generate_series(1,3) n;
      INSERT INTO owner_accounts(id) VALUES('${A}'),('${B}');
      INSERT INTO users(id,nickname) VALUES('${USER}','회원');`);
    await link(A, '1');
    await link(A, '2');
    await link(B, '3');
  });

  it('요청한 매장, 없으면 마지막으로 본 매장을 쓴다', async () => {
    await as(A, request(app).get('/slots')).expect(200, { sub: A, shopId: '2' });
    await as(A, request(app).get('/slots'), '1').expect(200, { sub: A, shopId: '1' });
    await as(A, request(app).post('/shops/1/select')).expect(200, { shopId: '1' });
    await as(A, request(app).get('/slots')).expect(200, { sub: A, shopId: '1' });
    const { body } = await as(A, request(app).get('/shops')).expect(200);
    expect(body.currentShopId).toBe('1');
    expect(body.shops.map((s: { shopId: string }) => s.shopId)).toEqual(['1', '2']);
  });

  it('남의 매장은 보거나 고를 수 없다', async () => {
    const denied = await as(A, request(app).get('/slots'), '3').expect(403);
    expect(denied.body.code).toBe('SHOP_NOT_MINE');
    await as(A, request(app).post('/shops/3/select')).expect(403);
    expect(await pointer(A)).toBe('2');
    expect(await link(A, '3')).toBe('taken');
    expect(await link(A, '1')).toBe('already_mine');
  });

  it('한 매장만 풀면 그 매장의 빈자리만 마감하고 남은 매장으로 옮긴다', async () => {
    await db.exec(`INSERT INTO slots(shop_id,owner_id,source,status)
      VALUES('1','${A}','owner','waiting'),('2','${A}','owner','waiting'),('2','${A}','owner','reserved')`);
    expect(await unlinkShops(pool, A, '3')).toBe(0); // 남의 매장
    expect(await unlinkShops(pool, A, '2')).toBe(1);
    expect((await db.query('SELECT shop_id, status FROM slots ORDER BY id')).rows).toEqual([
      { shop_id: '1', status: 'waiting' }, { shop_id: '2', status: 'expired' }, { shop_id: '2', status: 'reserved' }]);
    expect(await pointer(A)).toBe('1');
    // 풀린 매장을 보던 화면: 매장 기능은 막히고, 로그인 확인에서 남은 매장으로 옮겨진다
    await as(A, request(app).get('/slots'), '2').expect(403);
    await as(A, request(app).get('/auth/me'), '2').expect(200, { sub: A, shopId: '1' });
    // 다른 계정이 다시 연동할 수 있고 이력은 남는다
    expect(await link(B, '2')).toBe('linked');
    expect((await db.query("SELECT 1 FROM owner_shops WHERE shop_id='2'")).rows).toHaveLength(2);
    await unlinkShops(pool, A);
    expect(await pointer(A)).toBeNull();
    await as(A, request(app).get('/slots')).expect(400);
  });

  it('앱의 사장님 모드는 같은 소셜 계정의 공개 파트너샵만 쓴다', async () => {
    await db.exec(`INSERT INTO owner_social_accounts VALUES('${A}','naver','n1');
      INSERT INTO user_social_accounts VALUES('${USER}','naver','n1');`);
    const access = jwt.sign({ sub: USER }, process.env.JWT_SECRET!);
    const member = (shop?: string) => {
      const req = request(app).get('/slots').set('Cookie', `syak_access=${access}`)
        .set('x-syak-member', '1').set('Origin', 'https://owner.themuselab.kr');
      return shop ? req.set('x-syak-shop', shop) : req;
    };
    await member().expect(200, { sub: A, shopId: '2' });
    await member('1').expect(200, { sub: A, shopId: '1' });
    await member('3').expect(403);
    await db.exec("UPDATE shops SET is_partner=false WHERE id='2'");
    await member().expect(200, { sub: A, shopId: '1' });
    await member('2').expect(403);
  });

  it('샵을 지우면 연동도 끝나고 다른 매장은 그대로다', async () => {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    const next = jest.fn();
    await new AdminController(pool).deleteShop({ params: { shopId: '2' } } as never, res as never, next);
    expect(next).not.toHaveBeenCalled();
    const { body } = await as(A, request(app).get('/shops')).expect(200);
    expect(body.shops.map((s: { shopId: string }) => s.shopId)).toEqual(['1']);
    await as(B, request(app).get('/slots')).expect(200, { sub: B, shopId: '3' });
  });

  it('어드민 목록과 상세에 매장, 해제 이력, 코드 이력을 보여준다', async () => {
    await db.exec(`INSERT INTO partner_codes(code,shop_id,used,used_by,used_at,expires_at,email,mail_status)
      VALUES('SECRETAA','1',true,'${A}',now(),now(),'owner@example.com','sent')`);
    await unlinkShops(pool, B);
    await unlinkShops(pool, A, '2');
    const admin = new AdminController(pool);
    const api = express();
    api.get('/owners', admin.listOwners);
    api.get('/owners/:ownerId', admin.getOwner);
    api.use(errorMiddleware);
    const { body } = await request(api).get('/owners').expect(200);
    expect(body.owners.find((o: { id: string }) => o.id === A)).toMatchObject({
      email: 'owner@example.com', shopId: '1', shops: [{ shopId: '1', name: '1호점' }] });
    const unlinked = await request(api).get('/owners?unlinked=1').expect(200);
    expect(unlinked.body.owners.map((o: { id: string }) => o.id)).toEqual([B]);
    const detail = await request(api).get(`/owners/${A}`).expect(200);
    expect(detail.body.shops).toMatchObject([{ shopId: '1', unlinkedAt: null }, { shopId: '2' }]);
    expect(detail.body.shops[1].unlinkedAt).toBeTruthy();
    expect(detail.body.codes).toMatchObject([{ shopId: '1', status: 'used', usedByOwner: true }]);
    expect(JSON.stringify(detail.body)).not.toContain('SECRETAA');
  });
});
