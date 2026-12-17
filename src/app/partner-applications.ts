import { Router, Request, Response, RequestHandler } from 'express';
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from 'crypto';
import type { Pool } from 'pg';
import { requireOwnerAuth } from '../shared/middleware/owner-auth.middleware';
import { requireAdminAuth } from '../shared/middleware/admin-auth.middleware';

export function sandboxConfig(env = process.env) {
  if (
    !['development', 'test'].includes(env.NODE_ENV || '') ||
    env.VERCEL_ENV === 'production' ||
    env.PARTNER_SANDBOX !== 'true' ||
    !/^[a-f0-9]{64}$/i.test(env.PARTNER_TEST_KEY || '')
  )
    return null;
  return {
    key: Buffer.from(env.PARTNER_TEST_KEY!, 'hex'),
    version: 'sandbox-v1',
  };
}

function seal(key: Buffer, id: string, data: object) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(id));
  const bytes = Buffer.concat([c.update(JSON.stringify(data)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), bytes]).toString('base64');
}

function open(key: Buffer, id: string, payload: string) {
  const bytes = Buffer.from(payload, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  d.setAAD(Buffer.from(id));
  d.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString(),
  );
}

const route =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch((e) => {
      if (e.code === '23505')
        res.status(409).json({ message: '이미 신청했거나 연결된 매장입니다.' });
      else next(e);
    });
  };

const summary = `SELECT a.id,a.created_at,a.status,a.reason,s.name,s.gu
 FROM partner_applications a JOIN shops s ON s.id=a.shop_id`;

export function partnerApplications(db: Pool) {
  const router = Router();
  const owner = '/owner/applications',
    admin = '/admin/applications';
  const config = sandboxConfig();
  for (const [base, auth] of [
    [owner, requireOwnerAuth],
    [admin, requireAdminAuth],
  ] as const) {
    router.use(base, auth, (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (!config) {
        res
          .status(req.method === 'GET' ? 200 : 403)
          .json({
            enabled: false,
            message: '약관 확정 전에는 접수할 수 없습니다.',
          });
        return;
      }
      if (req.method !== 'GET' && !req.is('application/json')) {
        res.sendStatus(415);
        return;
      }
      next();
    });
  }
  router.get(
    owner,
    route(async (req, res) => {
      const result = await db.query(
        summary + ' WHERE a.owner_id=$1 ORDER BY a.created_at DESC LIMIT 1',
        [req.owner!.sub],
      );
      res.json({
        enabled: true,
        version: config!.version,
        latest: result.rows[0],
      });
    }),
  );
  router.get(
    owner + '/shops',
    route(async (req, res) => {
      const q = String(req.query.q || '')
        .trim()
        .slice(0, 60);
      if (q.length < 2) return res.json([]);
      const result = await db.query(
        `SELECT id,name,coalesce(detail->>'roadAddress',gu) AS address
      FROM shops s WHERE strpos(lower(name),lower($1))>0 AND NOT EXISTS
      (SELECT 1 FROM owner_accounts o WHERE o.shop_id=s.id) ORDER BY name,id LIMIT 30`,
        [q],
      );
      return res.json(result.rows);
    }),
  );
  router.post(
    owner,
    route(async (req, res) => {
      const { shopId, bank, account, holder, image, consent, version } =
        req.body || {};
      if (
        ![shopId, bank, account, holder, image].every(
          (v) => typeof v === 'string' && v.trim(),
        ) ||
        shopId.length > 100 ||
        bank.length > 30 ||
        holder.length > 50 ||
        !/^[0-9]{8,20}$/.test(account) ||
        version !== config!.version ||
        consent !== true ||
        image.length > 1400000 ||
        !/^data:image\/(jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo)[a-zA-Z0-9+/]+=*$/.test(
          image,
        )
      )
        return res
          .status(400)
          .json({ message: '입력 정보와 증빙 파일을 확인해 주세요.' });
      const id = randomUUID();
      const result = await db.query(
        `INSERT INTO partner_applications(id,owner_id,shop_id,terms_version,payload)
      SELECT $1,o.id,s.id,$4,$5 FROM owner_accounts o JOIN shops s ON s.id=$3
      WHERE o.id=$2 AND o.shop_id IS NULL AND NOT EXISTS(SELECT 1 FROM owner_accounts WHERE shop_id=s.id)`,
        [
          id,
          req.owner!.sub,
          shopId,
          version,
          seal(config!.key, id, { bank, account, holder, image }),
        ],
      );
      return result.rowCount
        ? res.status(201).json({ id })
        : res.status(409).json({ message: '매장 연결 상태를 확인해 주세요.' });
    }),
  );
  router.get(
    admin,
    route(async (_req, res) => {
      const result = await db.query(
        summary +
          " ORDER BY (a.status='pending') DESC,a.created_at DESC LIMIT 200",
      );
      res.json({ enabled: true, rows: result.rows });
    }),
  );
  router.get(
    admin + '/:id',
    route(async (req, res) => {
      const {
        rows: [a],
      } = await db.query(
        "SELECT id,payload FROM partner_applications WHERE id=$1 AND status='pending'",
        [req.params.id],
      );
      if (!a) return res.sendStatus(404);
      const { bank, account, holder, image } = open(
        config!.key,
        a.id,
        a.payload,
      );
      return res.json({ bank, holder, image, last4: account.slice(-4) });
    }),
  );
  router.post(
    admin + '/:id',
    route(async (req, res) => {
      const { status, reason } = req.body || {};
      if (
        !['approved', 'rejected'].includes(status) ||
        (status === 'rejected' &&
          (typeof reason !== 'string' || !reason.trim() || reason.length > 300))
      )
        return res
          .status(400)
          .json({ message: '심사 결과와 반려 사유를 확인해 주세요.' });
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const {
          rows: [a],
        } = await client.query(
          "SELECT owner_id,shop_id FROM partner_applications WHERE id=$1 AND status='pending' FOR UPDATE",
          [req.params.id],
        );
        if (
          !a ||
          (status === 'approved' &&
            !(
              await client.query(
                'UPDATE owner_accounts SET shop_id=$1 WHERE id=$2 AND shop_id IS NULL',
                [a.shop_id, a.owner_id],
              )
            ).rowCount)
        ) {
          await client.query('ROLLBACK');
          return res
            .status(409)
            .json({ message: '이미 처리되었거나 연결된 계정입니다.' });
        }
        if (status === 'approved')
          await client.query('UPDATE shops SET is_partner=true WHERE id=$1', [
            a.shop_id,
          ]);
        await client.query(
          `UPDATE partner_applications SET status=$1,reason=$2,reviewed_at=now(),
        payload=CASE WHEN $1='rejected' THEN NULL ELSE payload END WHERE id=$3`,
          [status, status === 'rejected' ? reason.trim() : null, req.params.id],
        );
        await client.query('COMMIT');
        return res.sendStatus(204);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    }),
  );
  return router;
}
