import { IOwnerRepository } from '../ports/IOwnerRepository';
import { IPartnerCodeRepository } from '../ports/IPartnerCodeRepository';
import { IOwnerTokenService } from '../ports/IOwnerTokenService';
import { OwnerToken } from '../domain/Owner';
import { Errors } from '../../../shared/errors/AppError';

const POLICY = { maxFails: 5, lockMinutes: 10 };

export class LinkShopByCodeUseCase {
  constructor(
    private readonly ownerRepo: IOwnerRepository,
    private readonly codeRepo: IPartnerCodeRepository,
    private readonly tokenService: IOwnerTokenService,
  ) {}

  async execute(ownerId: string, code: string): Promise<{ token: OwnerToken; shop: { shopId: string; name: string; address: string | null } }> {
    const result = await this.codeRepo.redeem(ownerId, code.trim().toUpperCase(), POLICY);
    if (!result.ok) {
      switch (result.reason) {
        case 'locked':         throw Errors.partnerCodeLocked({ lockedUntil: result.lockedUntil.toISOString() });
        case 'invalid':        throw Errors.partnerCodeInvalid({ remaining: result.remaining });
        case 'expired':        throw Errors.partnerCodeExpired();
        case 'used':           throw Errors.partnerCodeUsed();
        case 'already_mine':   throw Errors.shopAlreadyMine({ shopId: result.shopId });
        case 'shop_taken':     throw Errors.shopTaken();
        case 'owner_missing':  throw Errors.ownerNotFound();
      }
    }

    // shopId 포함 토큰 재발급
    await this.ownerRepo.deleteAllRefreshTokens(ownerId);
    const token = this.tokenService.issueTokens(ownerId, result.shopId);
    await this.ownerRepo.saveRefreshToken(ownerId, token.refreshToken, this.tokenService.getRefreshExpiry());

    return { token, shop: { shopId: result.shopId, name: result.name, address: result.address } };
  }
}
