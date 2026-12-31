import express from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import { partnerApplications, sandboxConfig } from '../partner-applications';

jest.mock('../../shared/middleware/owner-auth.middleware', () => ({
  requireOwnerAuth: (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (req.get('role') !== 'owner') return res.sendStatus(401);
    Object.assign(req, { owner: { sub: 'test-owner' } });
    return next();
  },
}));
jest.mock('../../shared/middleware/admin-auth.middleware', () => ({
  requireAdminAuth: (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => (req.get('role') === 'admin' ? next() : res.sendStatus(403)),
}));

const owner = '/owner/applications',
  admin = '/admin/applications';
const base = process.env;
const query = jest.fn();
const client = { query: jest.fn(), release: jest.fn() };
function app() {
  return express()
    .use(express.json())
    .use(
      partnerApplications({
        query,
        connect: async () => client,
      } as unknown as Pool),
    );
}
beforeEach(() => {
  process.env = {
    ...base,
    NODE_ENV: 'test',
    PARTNER_SANDBOX: 'true',
    PARTNER_TEST_KEY: 'ab'.repeat(32),
  };
  delete process.env.VERCEL_ENV;
  jest.resetAllMocks();
});
afterEach(() => {
  process.env = base;
});
test('production and unset environments never enable collection', async () => {
  for (const env of ['production', '', 'staging']) {
    process.env.NODE_ENV = env;
    expect(sandboxConfig()).toBeNull();
    await request(app()).post(owner).set('role', 'owner').send({}).expect(403);
    await request(app())
      .post(admin + '/test')
      .set('role', 'admin')
      .send({})
      .expect(403);
  }
  expect(query).not.toHaveBeenCalled();
});
test('roles cannot cross boundaries', async () => {
  await request(app()).get(owner).set('role', 'admin').expect(401);
  await request(app()).get(admin).set('role', 'owner').expect(403);
  expect(query).not.toHaveBeenCalled();
});
test('requires consent, encrypts the document and masks the account', async () => {
  const data = {
    shopId: 'shop',
    bank: '은행',
    holder: '테스트',
    account: '1234567890',
    image:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    version: 'sandbox-v1',
  };
  await request(app()).post(owner).set('role', 'owner').send(data).expect(400);
  query.mockResolvedValueOnce({ rowCount: 1 });
  const { body } = await request(app())
    .post(owner)
    .set('role', 'owner')
    .send({ ...data, consent: true })
    .expect(201);
  const payload = query.mock.calls[0][1][4];
  expect(payload).not.toContain(data.account);
  expect(payload).not.toContain(data.image);
  query.mockResolvedValueOnce({ rows: [{ id: body.id, payload }] });
  const proof = await request(app())
    .get(admin + '/' + body.id)
    .set('role', 'admin')
    .expect(200);
  expect(proof.body).toEqual({
    image: data.image,
    holder: data.holder,
    bank: data.bank,
    last4: '7890',
  });
});
test.each([
  ['taken', 0],
  ['free', 1],
])(
  'approval is atomic when the shop is %s',
  async (_name, count) => {
    client.query
      .mockResolvedValue({ rows: [] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ owner_id: 'owner', shop_id: 'shop' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'shop' }] })
      .mockResolvedValueOnce({ rows: count ? [] : [{ owner_id: 'other' }] });
    await request(app())
      .post(admin + '/test')
      .set('role', 'admin')
      .send({ status: 'approved' })
      .expect(count ? 204 : 409);
    expect(client.query).toHaveBeenLastCalledWith(
      count ? 'COMMIT' : 'ROLLBACK',
    );
    expect(client.release).toHaveBeenCalled();
  },
);
