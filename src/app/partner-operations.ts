import { requireAuth } from '../shared/middleware/auth.middleware';
import { Router, Request, Response, RequestHandler } from 'express';
import type { Pool } from 'pg';
import { createHash, randomUUID } from 'crypto';
import sharp from 'sharp';
import { requireAdminAuth } from '../shared/middleware/admin-auth.middleware';
import {
  requireOwnerAuth,
  requireLinkedShop,
} from '../shared/middleware/owner-auth.middleware';
import {
  s3Configured,
  s3Delete,
  s3PutJpeg,
  s3PresignGet,
} from '../contexts/admin/infrastructure/S3Service';
import { PUBLIC_SHOP_SQL } from '../shared/catalog-exclusions';
import { findMemberOwner, linkShop } from '../contexts/owner/infrastructure/ownerShops';

const handle =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch((err) => {
      if (['23505', '23503', '22P02', '23514'].includes(err.code))
        res
          .status(409)
          .json({ message: '중복되거나 유효하지 않은 항목입니다.' });
      else next(err);
    });
  };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const missing = (res: Response) =>
  res.status(404).json({ message: '처리할 항목이 없습니다.' });
const invalid = (res: Response) =>
  res.status(400).json({ message: '입력 내용을 확인해 주세요.' });

export function partnerOperations(db: Pool) {
  const router = Router(),
    own = '/owner/manage',
    admin = '/admin/partners-ops';
  const guard: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!['GET', 'HEAD'].includes(req.method) && !req.is('application/json')) {
      res.sendStatus(415);
      return;
    }
    next();
  };
  router.get('/member/shop-access', guard, requireAuth, handle(async (req, res) => {
    if (!req.user || 'role' in req.user) return res.sendStatus(403);
    const account = await findMemberOwner(db, req.user.sub);
    res.json({ allowed: !!account?.shop_id });
  }));
  router.use(own, guard, requireOwnerAuth, requireLinkedShop);
  router.use(admin, guard, requireAdminAuth);
  router.get(
    admin + '/match',
    handle(async (req, res) => {
      const user = String(req.query.user || ''),
        shop = String(req.query.shop || '');
      if (!uuid.test(user) || !/^\d{1,30}$/.test(shop)) return invalid(res);
      const { rows } = await db.query(
        `SELECT u.nickname,s.name,s.gu,o.shop_id AS linked
      FROM users u CROSS JOIN (SELECT * FROM shops WHERE ${PUBLIC_SHOP_SQL}) s
      LEFT JOIN owner_shops o ON o.shop_id=s.id AND o.unlinked_at IS NULL WHERE u.id=$1 AND u.status IS DISTINCT FROM 'banned' AND s.id=$2`,
        [user, shop],
      );
      return rows.length ? res.json(rows[0]) : missing(res);
    }),
  );
  router.post(
    admin + '/grant',
    handle(async (req, res) => {
      const { user, shop } = req.body;
      if (!uuid.test(user) || !/^\d{1,30}$/.test(shop)) return invalid(res);
      const { rows } = await db.query(
        `SELECT 1 FROM users u CROSS JOIN (SELECT * FROM shops WHERE ${PUBLIC_SHOP_SQL}) s
          WHERE u.id=$1 AND u.status IS DISTINCT FROM 'banned' AND s.id=$2`,
        [user, shop],
      );
      if (!rows.length) return missing(res);
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        // 같은 소셜 계정으로 사장님 웹에 가입했으면 새로 만들지 않고 그 계정에 매장을 더한다.
        const owner = (await findMemberOwner(client, user)) ?? (
          await client.query(
            `INSERT INTO owner_accounts(consumer_id,nickname,profile_image)
             SELECT id,nickname,profile_image FROM users WHERE id=$1 RETURNING id`,
            [user],
          )
        ).rows[0];
        const result = await linkShop(client, owner.id, shop, 'grant');
        if (result !== 'linked') {
          await client.query('ROLLBACK');
          return res.status(409).json({ message: '이미 사장님 계정에 연결된 매장입니다.' });
        }
        await client.query('COMMIT');
        return res.sendStatus(204);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }),
  );
  router.get(
    own + '/services',
    handle(async (req, res) =>
      res.json(
        (
          await db.query(
            'SELECT id,name,price FROM partner_services WHERE owner_id=$1 AND shop_id=$2 ORDER BY name',
            [req.owner!.sub, req.owner!.shopId],
          )
        ).rows,
      ),
    ),
  );
  router.post(
    own + '/services',
    handle(async (req, res) => {
      const { id, name, price } = req.body;
      if (
        (id && !uuid.test(id)) ||
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 60 ||
        !Number.isInteger(price) ||
        price < 1 ||
        price > 100000000
      )
        return invalid(res);
      const args = [req.owner!.sub, req.owner!.shopId, name.trim(), price];
      const result = id
        ? await db.query(
            'UPDATE partner_services SET name=$3,price=$4 WHERE owner_id=$1 AND shop_id=$2 AND id=$5',
            [...args, id],
          )
        : await db.query(
            'INSERT INTO partner_services(owner_id,shop_id,name,price) VALUES($1,$2,$3,$4)',
            args,
          );
      return result.rowCount ? res.sendStatus(204) : missing(res);
    }),
  );
  router.delete(
    own + '/services/:id',
    handle(async (req, res) => {
      const r = await db.query(
        'DELETE FROM partner_services WHERE id=$1 AND owner_id=$2 AND shop_id=$3',
        [req.params.id, req.owner!.sub, req.owner!.shopId],
      );
      return r.rowCount ? res.sendStatus(204) : missing(res);
    }),
  );
  router.post(
    own + '/photos',
    handle(async (req, res) => {
      const { image, serviceId, consent } = req.body;
      if (!s3Configured())
        return res
          .status(503)
          .json({ message: '사진 저장소 설정이 필요합니다.' });
      if (
        consent !== true ||
        !uuid.test(serviceId) ||
        typeof image !== 'string' ||
        image.length > 3900000 ||
        !/^data:image\/(jpeg|png|webp);base64,/.test(image)
      )
        return invalid(res);
      const { sub, shopId } = req.owner!;
      const {
        rows: [shop],
      } = await db.query(
        `SELECT s.category FROM shops s JOIN partner_services t ON t.shop_id=s.id
    WHERE t.id=$1 AND t.owner_id=$2 AND s.id=$3 AND s.is_partner AND s.category IN ('네일','헤어','반영구')`,
        [serviceId, sub, shopId],
      );
      if (!shop) return invalid(res);
      let jpeg: Buffer;
      try {
        const input = sharp(
          Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'),
          { limitInputPixels: 25000000 },
        );
        const meta = await input.metadata();
        if (
          !['jpeg', 'png', 'webp'].includes(meta.format || '') ||
          (meta.pages || 1) > 1
        )
          return invalid(res);
        jpeg = await input
          .rotate()
          .resize({
            width: 1800,
            height: 1800,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .jpeg({ quality: 86 })
          .toBuffer();
      } catch {
        return invalid(res);
      }
      const digest = createHash('sha256').update(jpeg).digest('hex'),
        id = randomUUID();
      const key = `catalog-portfolios/owner/${shopId}/${id}/${digest}.jpg`;
      await s3PutJpeg(key, jpeg);
      try {
        await db.query(
          `INSERT INTO partner_photos(id,owner_id,shop_id,service_id,digest,bucket,object_key,category)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            id,
            sub,
            shopId,
            serviceId,
            digest,
            process.env.S3_MARKETING_BUCKET,
            key,
            shop.category,
          ],
        );
      } catch (err) {
        await s3Delete(key);
        throw err;
      }
      return res.status(201).json({ id });
    }),
  );
  for (const path of [own, admin]) {
    router.get(
      path + '/photos',
      handle(async (req, res) => {
        const adminView = path === admin;
        const { rows } = await db.query(
          `SELECT p.id,p.status,p.reason,p.object_key,s.name,t.name AS service,t.price
      FROM partner_photos p JOIN shops s ON s.id=p.shop_id LEFT JOIN partner_services t ON t.id=p.service_id
      WHERE ${adminView ? "p.status='pending'" : "p.owner_id=$1 AND p.shop_id=$2 AND p.status<>'deleted'"}
      ORDER BY p.created_at ${adminView ? 'ASC' : 'DESC'} LIMIT 100`,
          adminView ? [] : [req.owner!.sub, req.owner!.shopId],
        );
        return res.json(
          await Promise.all(
            rows.map(async ({ object_key, ...p }) => ({
              ...p,
              url: await s3PresignGet(object_key, 300),
            })),
          ),
        );
      }),
    );
  }
  router.post(
    admin + '/photos/:id',
    handle(async (req, res) => {
      const { status, reason } = req.body;
      if (
        !['approved', 'rejected'].includes(status) ||
        (status === 'rejected' &&
          (typeof reason !== 'string' || !reason.trim() || reason.length > 200))
      )
        return invalid(res);
      const result = await db.query(
        `UPDATE partner_photos p SET status=$1,reason=$2,reviewed_at=now() FROM owner_shops o
     WHERE p.id=$3 AND p.status='pending' AND o.owner_id=p.owner_id AND o.shop_id=p.shop_id AND o.unlinked_at IS NULL`,
        [status, status === 'rejected' ? reason.trim() : null, req.params.id],
      );
      return result.rowCount ? res.sendStatus(204) : missing(res);
    }),
  );
  router.delete(
    own + '/photos/:id',
    handle(async (req, res) => {
      const {
        rows: [p],
      } = await db.query(
        "UPDATE partner_photos SET status='deleted' WHERE id=$1 AND owner_id=$2 AND shop_id=$3 RETURNING object_key",
        [req.params.id, req.owner!.sub, req.owner!.shopId],
      );
      if (!p) return missing(res);
      await s3Delete(p.object_key);
      await db.query(
        "DELETE FROM partner_photos WHERE id=$1 AND status='deleted'",
        [req.params.id],
      );
      return res.sendStatus(204);
    }),
  );
  router.post(
    own + '/hide',
    handle(async (req, res) => {
      const { ids } = req.body;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 100 ||
        ids.some(
          (id) =>
            typeof id !== 'string' ||
            !id.startsWith(req.owner!.shopId + ':') ||
            id.length > 200,
        )
      )
        return invalid(res);
      await db.query(
        'INSERT INTO partner_hidden_photos(shop_id,photo_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',
        [req.owner!.shopId, ids],
      );
      return res.sendStatus(204);
    }),
  );
  return router;
}
