import { Router, RequestHandler, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import type { Pool } from 'pg';
import sharp from 'sharp';
import { requireAdminAuth } from '../shared/middleware/admin-auth.middleware';

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res).catch(next);
  };
const fields =
  'id,title,subtitle,category,position,enabled,CASE WHEN artwork IS NOT NULL THEN revision END AS image';
const order = ' ORDER BY position, created_at DESC';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function decodeImage(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 4200000 ||
    !/^data:image\/(jpeg|png|webp);base64,/.test(value)
  )
    throw Error();
  const image = sharp(Buffer.from(value.split(',')[1], 'base64'), {
    limitInputPixels: 20000000,
  });
  const { format } = await image.metadata();
  if (!['jpeg', 'png', 'webp'].includes(format || '')) throw Error();
  return image
    .rotate()
    .resize(960, 600, { fit: 'cover' })
    .webp({ quality: 84 })
    .toBuffer();
}

export function searchBanners(db: Pool) {
  const router = Router();
  const path = '/search-banners';
  const admin = '/admin' + path;
  router.use(admin, requireAdminAuth, (_, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get(
    path,
    wrap(async (_, res) => {
      const list = await db.query(
        'SELECT ' + fields + ' FROM search_banners WHERE enabled' + order,
      );
      res.set('Cache-Control', 'public, max-age=30').json(list.rows);
    }),
  );
  router.get(
    admin,
    wrap(async (_, res) => {
      res.json(
        (await db.query('SELECT ' + fields + ' FROM search_banners' + order))
          .rows,
      );
    }),
  );
  const artwork = (live: boolean) =>
    wrap(async (req, res) => {
      if (!uuid.test(req.params.revision)) return res.sendStatus(404);
      const result = await db.query(
        'SELECT artwork FROM search_banners WHERE revision=$1' +
          (live ? ' AND enabled' : ''),
        [req.params.revision],
      );
      if (!result.rows[0]?.artwork) return res.sendStatus(404);
      if (live) res.set('Cache-Control', 'public, max-age=3600');
      res.type('image/webp').send(Buffer.from(result.rows[0].artwork));
    });
  router.get(path + '/:revision', artwork(true));
  router.get(admin + '/:revision', artwork(false));
  const save = wrap(async (req, res) => {
    const { title, subtitle, category, position, enabled, artwork } =
      req.body ?? {};
    const id = req.params.id;
    if (
      (id && !uuid.test(id)) ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 50 ||
      typeof subtitle !== 'string' ||
      subtitle.length > 80 ||
      !['네일', '헤어', '반영구'].includes(category) ||
      !Number.isInteger(position) ||
      position < 0 ||
      position > 9999 ||
      typeof enabled !== 'boolean'
    )
      return res.status(400).json({ message: '배너 입력값을 확인해 주세요.' });
    let bytes = null;
    if (artwork !== undefined && artwork !== null) {
      try {
        bytes = await decodeImage(artwork);
      } catch {
        return res
          .status(400)
          .json({ message: '3MB 이하의 PNG, JPEG, WebP 사진을 사용하세요.' });
      }
    }
    const values = [
      id || randomUUID(),
      title.trim(),
      subtitle.trim(),
      category,
      position,
      enabled,
      bytes,
      randomUUID(),
    ];
    const result = id
      ? await db.query(
          'UPDATE search_banners SET title=$2,subtitle=$3,category=$4,position=$5,enabled=$6,artwork=CASE WHEN $9 THEN artwork ELSE $7::bytea END,revision=$8 WHERE id=$1',
          [...values, artwork === undefined],
        )
      : await db.query(
          'INSERT INTO search_banners (id,title,subtitle,category,position,enabled,artwork,revision) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          values,
        );
    if (!result.rowCount) return res.sendStatus(404);
    res.sendStatus(204);
  });
  router.post(admin, save);
  router.put(admin + '/:id', save);
  router.delete(
    admin + '/:id',
    wrap(async (req, res) => {
      if (!uuid.test(req.params.id)) return res.sendStatus(400);
      await db.query('DELETE FROM search_banners WHERE id=$1', [req.params.id]);
      res.sendStatus(204);
    }),
  );
  return router;
}
