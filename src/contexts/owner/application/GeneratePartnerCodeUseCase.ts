import { randomInt } from 'crypto';
import { IPartnerCodeRepository } from '../ports/IPartnerCodeRepository';
import { Errors } from '../../../shared/errors/AppError';

// 혼동 방지 charset: 0/O/1/I 제외. 사장님 웹 입력칸도 같은 문자와 길이를 쓴다.
const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const EXPIRY_DAYS = 7;

function generateCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CHARSET[randomInt(CHARSET.length)]).join('');
}

export class GeneratePartnerCodeUseCase {
  constructor(private readonly codeRepo: IPartnerCodeRepository) {}

  async execute(shopId: string): Promise<{ code: string; expiresAt: Date; shopId: string; shopName: string }> {
    if (!shopId) throw Errors.validation({ shopId: 'shopId가 필요합니다' });

    const shop = await this.codeRepo.findShop(shopId);
    if (!shop) throw Errors.shopNotFound({ shopId });
    if (!shop.isPartner) throw Errors.shopNotPartner({ shopId });
    if (shop.linked) throw Errors.shopTaken({ shopId });

    let code = generateCode();
    for (let attempts = 0; await this.codeRepo.exists(code); attempts++) {
      if (attempts >= 10) throw Errors.internal();
      code = generateCode();
    }

    const expiresAt = new Date(Date.now() + EXPIRY_DAYS * 86_400_000);
    await this.codeRepo.replaceForShop(code, shopId, expiresAt);
    return { code, expiresAt, shopId, shopName: shop.name };
  }
}
