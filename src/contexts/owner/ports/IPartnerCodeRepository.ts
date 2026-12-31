export interface ShopLinkState {
  shopId: string;
  name: string;
  address: string | null;
  category: string | null;
  imageUrl: string | null;
  isPartner: boolean;
  linked: boolean;
}

export type RedeemResult =
  | { ok: true; shopId: string; name: string; address: string | null }
  | { ok: false; reason: 'locked'; lockedUntil: Date }
  | { ok: false; reason: 'invalid'; remaining: number }
  | { ok: false; reason: 'already_mine'; shopId: string }
  | { ok: false; reason: 'expired' | 'used' | 'shop_taken' | 'owner_missing' };

export interface RedeemPolicy {
  maxFails: number;
  lockMinutes: number;
}

export interface IPartnerCodeRepository {
  exists(code: string): Promise<boolean>;
  findShop(shopId: string): Promise<ShopLinkState | null>;
  /** 같은 샵의 미사용 코드를 폐기하고 새 코드를 저장한다. */
  replaceForShop(code: string, shopId: string, expiresAt: Date, email: string | null): Promise<void>;
  recordMail(code: string, status: 'sent' | 'failed'): Promise<void>;
  /** 실패 횟수 확인, 코드 검증, 샵 연결, 사용 처리를 한 트랜잭션으로 수행한다. */
  redeem(ownerId: string, code: string, policy: RedeemPolicy): Promise<RedeemResult>;
}
