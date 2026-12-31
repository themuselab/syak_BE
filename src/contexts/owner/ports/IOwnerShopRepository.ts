export interface OwnerShop {
  shopId: string;
  name: string;
  address: string | null;
  imageUrl: string | null;
}

export interface IOwnerShopRepository {
  /** publicOnly: 앱의 사장님 모드처럼 공개 중인 파트너샵만 쓸 수 있는 경우 */
  list(ownerId: string, publicOnly: boolean): Promise<OwnerShop[]>;
  /** 마지막으로 본 매장을 바꾼다. 내 매장이 아니면 false */
  select(ownerId: string, shopId: string): Promise<boolean>;
}
