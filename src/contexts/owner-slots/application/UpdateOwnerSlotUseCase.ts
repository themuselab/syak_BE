import { IOwnerSlotRepository } from '../ports/IOwnerSlotRepository';
import { UpdateSlotDto, OwnerSlot } from '../domain/OwnerSlot';
import { Errors } from '../../../shared/errors/AppError';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export class UpdateOwnerSlotUseCase {
  constructor(private readonly repo: IOwnerSlotRepository) {}

  async execute(slotId: number, shopId: string, dto: UpdateSlotDto): Promise<OwnerSlot> {
    const slot = await this.repo.findById(slotId);
    if (!slot) throw Errors.slotNotFound();
    if (slot.shopId !== shopId) throw Errors.slotForbidden();

    if (dto.date && !DATE_RE.test(dto.date)) {
      throw Errors.validation({ date: '날짜 형식이 올바르지 않습니다 (YYYY-MM-DD)' });
    }
    if (dto.startTime && !TIME_RE.test(dto.startTime)) {
      throw Errors.validation({ startTime: '시간 형식이 올바르지 않습니다 (HH:mm)' });
    }
    if (dto.endTime && !TIME_RE.test(dto.endTime)) {
      throw Errors.validation({ endTime: '종료 시간 형식이 올바르지 않습니다 (HH:mm)' });
    }
    const price=dto.servicePrice,discount=dto.discountPct??0;
    if ((price!=null&&(!Number.isInteger(price)||price<1||price>100000000))||!Number.isInteger(discount)||discount<0||discount>99||
        (discount>0&&(!price||dto.serviceItems?.length!==1||!dto.serviceItems[0]?.trim()))){
      throw Errors.validation({discount:'할인은 가격이 있는 시술 하나에만 적용할 수 있습니다.'});
    }
    if (slot.status==='reserved'||slot.status==='expired')throw Errors.validation({status:'마감된 시간은 수정할 수 없습니다.'});
    const end=dto.endTime===undefined?slot.endTime:dto.endTime;
    if(end&&end<=(dto.startTime??slot.startTime))throw Errors.validation({endTime:'종료 시간은 시작 시간보다 늦어야 합니다.'});
    const patch: UpdateSlotDto = { ...dto };
    if(dto.serviceItems!==undefined && dto.discountPct===undefined)patch.discountPct=0;
    if(dto.serviceItems!==undefined && dto.servicePrice===undefined)patch.servicePrice=null;
    if(dto.servicePrice===null)patch.discountPct=0;
    if (dto.serviceItems !== undefined) {
      patch.serviceItems = dto.serviceItems.map(s => s.trim()).filter(Boolean).slice(0, 12);
    }
    return this.repo.update(slotId, patch);
  }
}
