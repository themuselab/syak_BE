import { Request, Response, NextFunction } from 'express';
import { OwnerJwtTokenService } from '../../contexts/owner/infrastructure/OwnerJwtTokenService';
import { getRdsPool } from '../lib/database';
import { findMemberOwner, findOwnerContext } from '../../contexts/owner/infrastructure/ownerShops';
import { requireAuth } from './auth.middleware';
import { Errors } from '../errors/AppError';

export interface OwnerPayload {
  sub: string;
  shopId: string | null;
  /** x-syak-shop으로 요청한 매장이 내 매장이 아니다 */
  shopDenied?: boolean;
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
  // 화면이 보고 있는 매장. 없으면 마지막으로 본 매장을 쓴다.
  const requested = req.get('x-syak-shop') || null;
  async function resolve() {
    const db = getRdsPool();
    let find: (shopId: string | null) => ReturnType<typeof findOwnerContext>;
    let account;
    if (member) {
      if (!req.user || 'role' in req.user) throw Errors.ownerUnauthorized();
      const userId = req.user.sub;
      find = shopId => findMemberOwner(db, userId, shopId);
      account = await find(requested);
      if (!account && req.method === 'POST' && req.path === '/auth/member') {
        await db.query(
          `INSERT INTO owner_accounts(consumer_id,nickname,profile_image)
          SELECT id,nickname,profile_image FROM users WHERE id=$1
          ON CONFLICT(consumer_id) DO NOTHING`,
          [userId],
        );
        account = await find(null);
      }
    } else {
      const token = req.cookies?.syak_owner_access;
      if (!token) throw Errors.ownerUnauthorized();
      const payload = tokenService.verifyAccessToken(token);
      find = shopId => findOwnerContext(db, payload.sub, shopId);
      account = await find(requested);
    }
    if (!account) throw Errors.ownerUnauthorized();
    let shopDenied = !!requested && !account.shop_id;
    if (shopDenied && req.path.startsWith('/auth/')) {
      // 보던 매장의 연동이 풀렸으면 로그인 확인에서 남은 매장으로 옮긴다.
      account = (await find(null)) ?? account;
      shopDenied = false;
    }
    req.owner = { sub: account.id, shopId: account.shop_id, ...(shopDenied ? { shopDenied } : {}) };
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
  if (req.owner?.shopDenied) return next(Errors.shopNotMine());
  if (!req.owner?.shopId) {
    return next(
      Errors.validation({
        shopId: '샵 연결이 필요합니다. 인증코드를 먼저 입력해 주세요',
      }),
    );
  }
  next();
}
