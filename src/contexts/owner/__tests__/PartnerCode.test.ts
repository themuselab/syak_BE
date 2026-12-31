import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import { GeneratePartnerCodeUseCase } from '../application/GeneratePartnerCodeUseCase';
import { LinkShopByCodeUseCase } from '../application/LinkShopByCodeUseCase';
import { PgPartnerCodeRepository } from '../infrastructure/PgPartnerCodeRepository';
import { PARTNER_CODE_MIGRATION_SQL } from '../infrastructure/partnerCodeMigration';
import { linkShop } from '../infrastructure/ownerShops';
import { PartnerCodeMail } from '../ports/IPartnerCodeMailer';
import { partnerCodeMail } from '../application/partnerCodeMail';
import { IOwnerRepository } from '../ports/IOwnerRepository';
import { IOwnerTokenService } from '../ports/IOwnerTokenService';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const db = new PGlite();
const client = { query: (sql: string, params?: unknown[]) => db.query(sql, params), release: () => undefined };
const pool = { query: client.query, connect: async () => client } as unknown as Pool;
const codes = new PgPartnerCodeRepository(pool);
const mailer = { send: jest.fn(async (_mail: PartnerCodeMail): Promise<void> => undefined) };
const generate = new GeneratePartnerCodeUseCase(codes, mailer);
const ownerRepo = { deleteAllRefreshTokens: jest.fn(), saveRefreshToken: jest.fn() };
const tokens = {
  issueTokens: jest.fn(() => ({ accessToken: 'a', refreshToken: 'r', expiresIn: 900 })),
  getRefreshExpiry: () => new Date(),
};
const link = new LinkShopByCodeUseCase(
  ownerRepo as unknown as IOwnerRepository, codes, tokens as unknown as IOwnerTokenService,
);
const shopOf = async (id: string) =>
  (await db.query<{ shop_id: string | null }>('SELECT shop_id FROM owner_accounts WHERE id=$1', [id])).rows[0].shop_id;
const wrong = (id: string) => link.execute(id, 'ZZZZZZZZ');

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE shops(id text PRIMARY KEY, name text, gu text, category text, detail jsonb,
      representative_image text, is_partner boolean, partner_synced_at timestamptz);
    CREATE TABLE owner_accounts(id uuid PRIMARY KEY, shop_id text);
    CREATE UNIQUE INDEX ON owner_accounts(shop_id) WHERE shop_id IS NOT NULL;
    CREATE TABLE partner_codes(code text PRIMARY KEY, shop_id text NOT NULL, used boolean NOT NULL DEFAULT false,
      used_by uuid, used_at timestamptz, expires_at timestamptz NOT NULL, created_at timestamptz DEFAULT now());`);
  await db.exec(PARTNER_CODE_MIGRATION_SQL);
  await db.exec(`CREATE TABLE owner_shops(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL,
    shop_id text NOT NULL, linked_via text NOT NULL, linked_at timestamptz DEFAULT now(), unlinked_at timestamptz);
    CREATE UNIQUE INDEX ON owner_shops(shop_id) WHERE unlinked_at IS NULL;`);
  await db.exec(PARTNER_CODE_MIGRATION_SQL); // 매 기동 실행해도 안전해야 한다
});
beforeEach(async () => {
  jest.clearAllMocks();
  await db.exec(`TRUNCATE shops, owner_accounts, partner_codes, owner_shops;
    INSERT INTO shops(id,name,is_partner) VALUES('1','하나네일',true),('2','두리네일',true),('3','일반샵',false);
    INSERT INTO owner_accounts(id) VALUES('${A}'),('${B}');`);
});
afterAll(() => db.close());

describe('코드 발급', () => {
  it('사장님 웹 입력칸과 같은 8자리 문자를 만든다', async () => {
    const issued = await generate.execute('1');
    expect(issued.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(issued.shopName).toBe('하나네일');
  });

  it('없는 샵, 파트너가 아닌 샵, 이미 연동된 샵은 막는다', async () => {
    await linkShop(client as never, A, '2', 'code');
    await expect(generate.execute('99')).rejects.toMatchObject({ code: 'SHOP_NOT_FOUND' });
    await expect(generate.execute('3')).rejects.toMatchObject({ code: 'SHOP_NOT_PARTNER' });
    await expect(generate.execute('2')).rejects.toMatchObject({ code: 'SHOP_TAKEN' });
    expect((await db.query('SELECT 1 FROM partner_codes')).rows).toHaveLength(0);
  });

  it('재발급하면 이전 코드는 폐기되고 새 코드만 쓸 수 있다', async () => {
    const first = await generate.execute('1');
    const second = await generate.execute('1');
    await expect(link.execute(A, first.code)).rejects.toMatchObject({ code: 'PARTNER_CODE_EXPIRED' });
    await expect(link.execute(A, second.code)).resolves.toMatchObject({ shop: { shopId: '1' } });
  });
});

describe('코드 메일', () => {
  const saved = async () => (await db.query('SELECT email, mail_status FROM partner_codes')).rows;

  it('이메일을 넣으면 발송하고 결과를 남긴다', async () => {
    const issued = await generate.execute('1', ' owner@example.com ');
    expect(issued.mail).toBe('sent');
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'owner@example.com', shopName: '하나네일', code: issued.code }));
    expect(await saved()).toEqual([{ email: 'owner@example.com', mail_status: 'sent' }]);
  });

  it('발송에 실패해도 코드는 쓸 수 있고 실패로 알린다', async () => {
    mailer.send.mockRejectedValueOnce(new Error('MessageRejected'));
    const issued = await generate.execute('1', 'owner@example.com');
    expect(issued.mail).toBe('failed');
    expect((await saved())[0]).toMatchObject({ mail_status: 'failed' });
    await expect(link.execute(A, issued.code)).resolves.toMatchObject({ shop: { shopId: '1' } });
  });

  it('이메일이 없으면 보내지 않고, 잘못된 주소면 코드도 만들지 않는다', async () => {
    expect((await generate.execute('1')).mail).toBeNull();
    await db.exec('TRUNCATE partner_codes');
    for (const bad of ['owner', 'a@b', 'a@b.kr,c@d.kr', 'a b@c.kr']) {
      await expect(generate.execute('1', bad)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(await saved()).toHaveLength(0);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('샵 이름을 HTML로 해석하지 않고 한국 시간으로 기한을 적는다', () => {
    const mail = partnerCodeMail({
      to: 'x', shopName: '<b>네일</b>\n&샵', code: 'ABCD2345', expiresAt: new Date('2027-01-07T15:30:00Z'),
    });
    expect(mail.subject).toBe('[샥] <b>네일</b> &샵 매장 인증 코드');
    expect(mail.html).not.toContain('<b>네일');
    expect(mail.html).toContain('ABCD2345');
    expect(mail.text).toContain('1월 8일');
  });
});

describe('코드로 연동', () => {
  it('소문자와 공백을 받아들이고 계정과 코드를 함께 갱신한다', async () => {
    const { code } = await generate.execute('1');
    await link.execute(A, ` ${code.toLowerCase()} `);
    expect(await shopOf(A)).toBe('1');
    expect((await db.query('SELECT used, used_by FROM partner_codes')).rows).toEqual([{ used: true, used_by: A }]);
    expect(tokens.issueTokens).toHaveBeenCalledWith(A, '1');
  });

  it('사용된 코드, 다른 계정에 연동된 샵, 이미 내 매장인 경우를 구분하고 매장을 더 연동한다', async () => {
    const one = await generate.execute('1');
    const two = await generate.execute('2');
    await link.execute(A, one.code);
    await expect(link.execute(B, one.code)).rejects.toMatchObject({ code: 'PARTNER_CODE_USED' });
    await expect(link.execute(A, one.code)).rejects.toMatchObject({ code: 'SHOP_ALREADY_MINE', details: { shopId: '1' } });
    await expect(link.execute(A, two.code)).resolves.toMatchObject({ shop: { shopId: '2', name: '두리네일' } });
    expect(await shopOf(A)).toBe('2'); // 새 매장으로 전환
    await db.query(`INSERT INTO partner_codes(code,shop_id,expires_at) VALUES('TAKENAAA','1',now()+interval '1 day')`);
    await expect(link.execute(B, 'TAKENAAA')).rejects.toMatchObject({ code: 'SHOP_TAKEN' });
    expect(await shopOf(B)).toBeNull();
  });

  it('남은 횟수를 알려주고 5회 실패하면 맞는 코드도 10분간 막는다', async () => {
    const { code } = await generate.execute('1');
    for (const remaining of [4, 3, 2, 1]) {
      await expect(wrong(A)).rejects.toMatchObject({ code: 'PARTNER_CODE_INVALID', details: { remaining } });
    }
    const err = await wrong(A).catch((e) => e);
    expect(err).toMatchObject({ code: 'PARTNER_CODE_LOCKED', statusCode: 429 });
    const minutes = (Date.parse(err.details.lockedUntil) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThan(11);
    await expect(link.execute(A, code)).rejects.toMatchObject({ code: 'PARTNER_CODE_LOCKED' });
    expect(await shopOf(A)).toBeNull();
    // 다른 계정은 영향이 없다
    await expect(link.execute(B, code)).resolves.toMatchObject({ shop: { shopId: '1' } });
  });

  it('잠금이 끝나면 횟수를 처음부터 세고, 만료된 코드는 세지 않는다', async () => {
    await db.query(`UPDATE owner_accounts SET code_fail_count=5, code_locked_until=now()-interval '1 second' WHERE id=$1`, [A]);
    await db.query(`INSERT INTO partner_codes(code,shop_id,expires_at) VALUES('PASTAAAA','1',now()-interval '1 day')`);
    await expect(wrong(A)).rejects.toMatchObject({ details: { remaining: 4 } });
    await expect(link.execute(A, 'PASTAAAA')).rejects.toMatchObject({ code: 'PARTNER_CODE_EXPIRED' });
    await expect(wrong(A)).rejects.toMatchObject({ details: { remaining: 3 } });
  });
});
