import { randomInt } from 'crypto';
import { IPartnerCodeMailer } from '../ports/IPartnerCodeMailer';
import { IPartnerCodeRepository } from '../ports/IPartnerCodeRepository';
import { Errors } from '../../../shared/errors/AppError';
import { logger } from '../../../shared/logger';

// 혼동 방지 charset: 0/O/1/I 제외. 사장님 웹 입력칸도 같은 문자와 길이를 쓴다.
const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const EXPIRY_DAYS = 7;
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export interface IssuedPartnerCode {
  code: string;
  expiresAt: Date;
  shopId: string;
  shopName: string;
  /** 이메일을 넣지 않았으면 null. 발송에 실패해도 코드는 유효하다. */
  mail: 'sent' | 'failed' | null;
}

function generateCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CHARSET[randomInt(CHARSET.length)]).join('');
}

export class GeneratePartnerCodeUseCase {
  constructor(
    private readonly codeRepo: IPartnerCodeRepository,
    private readonly mailer: IPartnerCodeMailer,
  ) {}

  async execute(shopId: string, email?: string): Promise<IssuedPartnerCode> {
    if (!shopId) throw Errors.validation({ shopId: 'shopId가 필요합니다' });
    const to = email?.trim();
    if (to && (to.length > 254 || !EMAIL.test(to))) throw Errors.validation({ email: '이메일 주소를 확인해 주세요' });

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
    await this.codeRepo.replaceForShop(code, shopId, expiresAt, to || null);
    const issued = { code, expiresAt, shopId, shopName: shop.name };
    if (!to) return { ...issued, mail: null };

    // 발송 실패는 발급 실패가 아니다. 운영팀이 코드를 직접 전달할 수 있게 결과만 알린다.
    const mail = await this.mailer.send({ to, shopName: shop.name, code, expiresAt })
      .then(() => 'sent' as const, (err: Error) => {
        logger.error({ errName: err.name, shopId }, 'partner code mail failed');
        return 'failed' as const;
      });
    await this.codeRepo.recordMail(code, mail);
    return { ...issued, mail };
  }
}
