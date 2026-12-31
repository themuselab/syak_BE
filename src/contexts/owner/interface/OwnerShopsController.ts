import { Request, Response, NextFunction } from 'express';
import { IOwnerShopRepository } from '../ports/IOwnerShopRepository';
import { Errors } from '../../../shared/errors/AppError';

const isMember = (req: Request) => req.get('x-syak-member') === '1';

export class OwnerShopsController {
  constructor(private readonly shops: IOwnerShopRepository) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ shops: await this.shops.list(req.owner!.sub, isMember(req)), currentShopId: req.owner!.shopId });
    } catch (err) { next(err); }
  };

  select = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { shopId } = req.params;
      const mine = await this.shops.list(req.owner!.sub, isMember(req));
      if (!mine.some(shop => shop.shopId === shopId) || !(await this.shops.select(req.owner!.sub, shopId)))
        throw Errors.shopNotMine();
      res.json({ shopId });
    } catch (err) { next(err); }
  };
}
