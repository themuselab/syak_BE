import {getRdsPool} from '../../../shared/lib/database';
import {Errors} from '../../../shared/errors/AppError';
import { Request, Response, NextFunction } from 'express';
import { GetOwnerSlotsUseCase } from '../application/GetOwnerSlotsUseCase';
import { RegisterAndNotifyUseCase } from '../application/RegisterAndNotifyUseCase';
import { UpdateOwnerSlotUseCase } from '../application/UpdateOwnerSlotUseCase';
import { DeleteOwnerSlotUseCase } from '../application/DeleteOwnerSlotUseCase';
import { ReserveOwnerSlotUseCase } from '../application/ReserveOwnerSlotUseCase';

async function verifyOffer(req:Request) {
  const {discountPct,servicePrice,serviceItems}=req.body;
  if(serviceItems!=null && (!Array.isArray(serviceItems)||serviceItems.some(x=>typeof x!=='string'||x.length>60)))
    throw Errors.validation({ serviceItems:'시술 항목을 확인해 주세요.' });
  if(!discountPct&&servicePrice==null)return;
  if(!Number.isInteger(servicePrice)||serviceItems?.length!==1)throw Errors.validation({servicePrice:'가격을 등록한 시술 한 개가 필요합니다.'});
  const found=await getRdsPool().query('SELECT 1 FROM partner_services WHERE owner_id=$1 AND shop_id=$2 AND name=$3 AND price=$4',[req.owner!.sub,req.owner!.shopId,serviceItems[0],servicePrice]);
  if(!found.rowCount)throw Errors.validation({servicePrice:'현재 등록된 시술 가격을 확인해 주세요.'});
}

export class OwnerSlotsController {
  constructor(
    private readonly getSlots:   GetOwnerSlotsUseCase,
    private readonly registerSlot: RegisterAndNotifyUseCase,
    private readonly updateSlot:  UpdateOwnerSlotUseCase,
    private readonly deleteSlot:  DeleteOwnerSlotUseCase,
    private readonly reserveSlot: ReserveOwnerSlotUseCase,
  ) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const slots = await this.getSlots.execute(req.owner!.shopId!);
      res.json({ slots });
    } catch (err) { next(err); }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await verifyOffer(req);
      const slot = await this.registerSlot.execute(
        req.owner!.shopId!,
        req.owner!.sub,
        {
          date: req.body.date,
          startTime: req.body.startTime,
          endTime: req.body.endTime ?? null,
          servicePrice: req.body.servicePrice, discountPct: req.body.discountPct,
          serviceItems: Array.isArray(req.body.serviceItems) ? req.body.serviceItems : [],
        },
        req.body.notify !== false, // 기본 true — 등록하고 알림 보내기
      );
      res.status(201).json(slot);
    } catch (err) { next(err); }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await verifyOffer(req);
      const slot = await this.updateSlot.execute(
        parseInt(req.params.slotId, 10),
        req.owner!.shopId!,
        {
          date: req.body.date,
          startTime: req.body.startTime,
          endTime: req.body.endTime,
          servicePrice: req.body.servicePrice, discountPct: req.body.discountPct,
          serviceItems: req.body.serviceItems,
        },
      );
      res.json(slot);
    } catch (err) { next(err); }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.deleteSlot.execute(parseInt(req.params.slotId, 10), req.owner!.shopId!);
      res.status(204).send();
    } catch (err) { next(err); }
  };

  reserve = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const slot = await this.reserveSlot.execute(
        parseInt(req.params.slotId, 10),
        req.owner!.shopId!,
        req.owner!.sub,
        { amount: req.body.amount ?? null, customer: req.body.customer ?? null },
      );
      res.json(slot);
    } catch (err) { next(err); }
  };
}
