import { Request, Response, NextFunction } from 'express';
import { OwnerJwtTokenService } from '../../contexts/owner/infrastructure/OwnerJwtTokenService';
import { getRdsPool } from '../lib/database';
import { PUBLIC_SHOP_SQL } from '../catalog-exclusions';
import { requireAuth } from './auth.middleware';
import { Errors } from '../errors/AppError';

export interface OwnerPayload {
  sub: string;
  shopId: string | null;
}

declare global {
  namespace Express {
    interface Request {
      owner?: OwnerPayload;
    }
  }
}

const tokenService = new OwnerJwtTokenService();

export function requireOwnerAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.set('Cache-Control', 'private, no-store');
  const member = req.get('x-syak-member') === '1';
  async function resolve() {
    const db = getRdsPool();
    let account;
    if (member) {
      if (!req.user || 'role' in req.user) throw Errors.ownerUnauthorized();
      const userId = req.user.sub;
      if (req.method === 'POST' && req.path === '/auth/member') {
        await db.query(
          `INSERT INTO owner_accounts(consumer_id,nickname,profile_image)
          SELECT id,nickname,profile_image FROM users WHERE id=$1
          ON CONFLICT(consumer_id) DO NOTHING`,
          [userId],
        );
      }
      account = (
        await db.query(
          `SELECT o.id,s.id AS shop_id FROM owner_accounts o JOIN users u ON u.id=o.consumer_id
           LEFT JOIN (SELECT id FROM shops WHERE is_partner AND ${PUBLIC_SHOP_SQL}) s ON s.id=o.shop_id
           WHERE o.consumer_id=$1 AND u.status IS DISTINCT FROM 'banned'`,
          [userId],
        )
      ).rows[0];
    } else {
      const token = req.cookies?.syak_owner_access;
      if (!token) throw Errors.ownerUnauthorized();
      const payload = tokenService.verifyAccessToken(token);
      account = (
        await db.query('SELECT id,shop_id FROM owner_accounts WHERE id=$1 AND consumer_id IS NULL', [
          payload.sub,
        ])
      ).rows[0];
    }
    if (!account) throw Errors.ownerUnauthorized();
    req.owner = { sub: account.id, shopId: account.shop_id };
    next();
  }
  if (member) {
    const origin = req.get('origin');
    if (
      origin !== 'https://owner.themuselab.kr' &&
      !(
        process.env.NODE_ENV === 'development' &&
        /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin || '')
      )
    )
      return next(Errors.ownerUnauthorized());
    return requireAuth(req, res, (err) =>
      err ? next(err) : void resolve().catch(next),
    );
  }
  void resolve().catch(next);
}

export function requireLinkedShop(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!req.owner?.shopId) {
    return next(
      Errors.validation({
        shopId: '샵 연결이 필요합니다. 인증코드를 먼저 입력해 주세요',
      }),
    );
  }
  next();
}
