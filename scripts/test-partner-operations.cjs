const root = require('path').resolve(__dirname, '..'),
  fs = require('fs'),
  { PGlite } = require('@electric-sql/pglite');
const dep = (p) => require(root + '/' + p),
  express = dep('node_modules/express');
Object.assign(process.env, {
  NODE_ENV: 'test',
  PARTNER_SANDBOX: 'true',
  PARTNER_TEST_KEY: require('crypto').randomBytes(32).toString('hex'),
});
const db = new PGlite(),
  pool = {
    query: async (...a) => {
      const r = await db.query(...a);
      return { ...r, rowCount: r.affectedRows };
    },
    connect: async () => pool,
    release() {},
  };
const mod = (p) => dep('dist/' + p);
const assert = require('node:assert/strict');
const user = require('crypto').randomUUID();
process.env.JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
process.env.S3_MARKETING_BUCKET = 'local';
mod('shared/lib/database').getRdsPool = () => pool;
mod('shared/middleware/admin-auth.middleware').requireAdminAuth = (
  req,
  res,
  next,
) => (req.headers.admin === 'demo' ? next() : res.sendStatus(403));
const blobs = new Map();
Object.assign(mod('contexts/admin/infrastructure/S3Service'), {
  s3Configured: () => true,
  s3PutJpeg: async (k, b) => blobs.set(k, b),
  s3Delete: async (k) => blobs.delete(k),
  s3PresignGet: async (k) =>
    'data:image/jpeg;base64,' + blobs.get(k).toString('base64'),
});
const { partnerOperations } = mod('app/partner-operations');
const { requireOwnerAuth } = mod('shared/middleware/owner-auth.middleware');

const slots = new (mod(
  'contexts/owner-slots/infrastructure/PgOwnerSlotRepository',
).PgOwnerSlotRepository)(pool);
const repo = new (mod(
  'contexts/catalog/infrastructure/PgPortfolioRepository',
).PgPortfolioRepository)(pool);
const service = new (mod(
  'contexts/catalog/application/PortfolioService',
).PortfolioService)(repo, 'local', 'test', async () => '', undefined, {});
async function start() {
  await db.exec(
    `create table shops(id text primary key,name text,gu text,detail jsonb,is_partner bool,category text,min_price int,representative_image text,has_event bool);
 insert into shops values('123','예쁜 네일','은평구','{"roadAddress":"서울 은평구 샥로 10 (테스트 매장)"}',false,'네일',35000,null,false);
 create table users(id uuid primary key,nickname text,profile_image text,status text default 'active');insert into users(id,nickname) values('${user}','샥 테스트');create table owner_accounts(id uuid primary key default gen_random_uuid(),shop_id text unique,nickname text,profile_image text,created_at timestamptz default now());
 create table user_social_accounts(user_id uuid,social_provider text,social_id text);create table owner_social_accounts(owner_id uuid,social_provider text,social_id text);

 alter table shops add lat float, add lng float, add review_count int, add partner_synced_at timestamptz;
 create function catalog_slot_is_fresh(text,text,timestamptz) returns boolean language sql as 'select $3 is not null';
 create table slots(id serial, verified_at timestamptz, shop_id text,date date,start_time time,end_time time,service_items text[],source text,owner_id uuid,status text,recipient_count int,reserved_amount int,reserved_customer text,created_at timestamptz default now());
 create table catalog_portfolio_images(shop_id text,post_code text,slide int,sha256 text,archived_at timestamptz,s3_bucket text,s3_key text,instagram_post_url text);
 create table catalog_portfolio_redactions(shop_id text,source_sha256 text,s3_bucket text,s3_key text,output_sha256 text);
 create table shop_suppressions(shop_id text);
 insert into catalog_portfolio_images select '123',n::text,1,n::text,now()-interval '3 hours','test','test','' from generate_series(1,6)n;
 create table catalog_portfolio_candidates as select shop_id,post_code,slide,sha256,'selected'::text review_status from catalog_portfolio_images;
 create table catalog_portfolio_work_types as select shop_id,post_code,slide,sha256,'네일'::text work_type from catalog_portfolio_images;` +
      fs.readFileSync(root + '/db/migration_partner_applications.sql', 'utf8'),
  );
  await db.exec(
    fs.readFileSync(root + '/db/migration_partner_operations.sql', 'utf8'),
  );
  await db.exec(fs.readFileSync(root + '/db/migration_owner_shops.sql', 'utf8'));
  const api = express(),
    test = dep('node_modules/supertest')(api);
  api.use(
    express.json({ limit: '4mb' }),
    dep('node_modules/cookie-parser')(),
    partnerOperations(pool),
  );
  api.post('/auth/member', requireOwnerAuth, (req, res) => res.json(req.owner));
  api.use((e, req, res, next) => {
    if (e.statusCode) return res.sendStatus(e.statusCode);
    console.error(e.message);
    res.sendStatus(500);
  });
  const tok = dep('node_modules/jsonwebtoken').sign(
    { sub: user },
    process.env.JWT_SECRET,
  );
  const member = (r) =>
    r
      .set('cookie', 'syak_access=' + tok)
      .set('origin', 'https://owner.themuselab.kr')
      .set('x-syak-member', '1');
  const admin = (r) => r.set('admin', 'demo');
  const owner = '/owner/manage/',
    ops = '/admin/partners-ops/';
  await member(test.post('/auth/member'))
    .set('origin', 'https://invalid.example')
    .send({})
    .expect(401);
  const access = () => test.get('/member/shop-access').set('cookie', 'syak_access=' + tok);
  await test.get('/member/shop-access').expect(401);
  await access().expect(200, { allowed: false });
  const me = (await member(test.post('/auth/member')).send({}).expect(200))
    .body;
  assert.equal(me.shopId, null);
  await access().expect(200, { allowed: false });
  await member(test.get(owner + 'services')).expect(400);
  await member(test.post(ops + 'grant'))
    .send({ user, shop: '123' })
    .expect(403);
  await admin(test.post(ops + 'grant'))
    .send({ user, shop: '123' })
    .expect(204);
  await admin(test.post(ops + 'grant'))
    .send({ user, shop: '123' })
    .expect(409);
  await access().expect(200, { allowed: true });
  await db.query("UPDATE shops SET is_partner=false WHERE id='123'");
  await access().expect(200, { allowed: false });
  await member(test.get(owner + 'services')).expect(400);
  await db.query("UPDATE shops SET is_partner=true WHERE id='123'");
  await member(test.post(owner + 'hide'))
    .send({ ids: ['456:wrong:shop'] })
    .expect(400);
  await member(test.post(owner + 'services'))
    .send({ name: 'bad', price: -1 })
    .expect(400);
  await member(test.post(owner + 'services'))
    .send({ name: '젤네일', price: 35000 })
    .expect(204);
  const menu = (await member(test.get(owner + 'services')).expect(200)).body[0];
  const image =
    'data:image/png;base64,' +
    (
      await dep('node_modules/sharp')({
        create: { width: 20, height: 20, channels: 3, background: 'white' },
      })
        .png()
        .toBuffer()
    ).toString('base64');
  const { body: photo } = await member(test.post(owner + 'photos'))
    .send({ image, consent: true, serviceId: menu.id })
    .expect(201);
  const query = {
    category: '',
    shopId: '123',
    region: '',
    search: '',
    sort: 'latest',
    interests: [],
    limit: 24,
    collection: 'all',
  };
  const list = async (collection = 'all') =>
    repo.list({ ...query, collection }, '2099-01-01T00:00:00Z');
  assert.equal((await list()).length, 6);
  await admin(test.post(ops + 'photos/' + photo.id))
    .send({ status: 'approved' })
    .expect(204);
  const rows = await list();
  assert.equal(rows.length, 7);
  const work = rows.find((r) => r.id.includes('owner_'));
  assert.equal(work.treatmentPrice, 35000);
  assert.equal((await repo.find(work.id)).shopName, '예쁜 네일');
  assert.equal((await repo.findMany([work.id])).length, 1);
  const date = (
    await db.query(`SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text d`)
  ).rows[0].d;
  await slots.create('123', me.sub, {
    date,
    startTime: '24:00',
    serviceItems: ['젤네일'],
    servicePrice: 35000,
    discountPct: 20,
  });
  const deals = await list('deal');
  assert.equal(deals.length, 7);
  assert.equal(deals[0].offer.discount, 20);
  await db.exec("update slots set status='reserved'");
  assert.equal((await list('deal')).length, 0);
  await member(test.delete(owner + 'photos/' + photo.id))
    .send({})
    .expect(204);
  assert.equal(blobs.size, 0);
  assert.equal((await list()).length, 6);
  await db.exec('update owner_shops set unlinked_at=now(); update owner_accounts set shop_id=null');
  await member(test.get(owner + 'services')).expect(400);
  // 사장님 웹에 같은 소셜 계정으로 가입하고 코드로 연동한 경우
  const web = (await db.query("INSERT INTO owner_accounts(shop_id) VALUES('123') RETURNING id")).rows[0].id;
  await db.query("INSERT INTO owner_shops(owner_id,shop_id,linked_via) VALUES($1,'123','code')", [web]);
  await access().expect(200, { allowed: false });
  await db.query("INSERT INTO owner_social_accounts VALUES($1,'naver','n1')", [web]);
  await db.query("INSERT INTO user_social_accounts VALUES($1,'kakao','n1')", [user]);
  await access().expect(200, { allowed: false }); // 번호가 같아도 제공사가 다르면 다른 사람
  await db.query("INSERT INTO user_social_accounts VALUES($1,'naver','n1')", [user]);
  await access().expect(200, { allowed: true });
  assert.equal((await member(test.post('/auth/member')).send({}).expect(200)).body.sub, web);
  await db.query("UPDATE users SET status='banned'");
  await access().expect(200, { allowed: false });
  console.log(
    'PASS member grant, scope, services, private upload, moderation, live deals, reserved exclusion, removal, revoke, same social owner',
  );
  await db.close();
}
start().catch((e) => {
  console.error(e.message, e.position, e.stack?.slice(0, 500));
  process.exit(1);
});
