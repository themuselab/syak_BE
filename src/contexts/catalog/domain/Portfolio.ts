// Makeup shop records are retained, but their photos/category are no longer published.
export const PORTFOLIO_CATEGORIES = ['네일', '헤어', '반영구'] as const;
export type PortfolioCategory = typeof PORTFOLIO_CATEGORIES[number];
export interface PortfolioQuery {
  anchorShop?: string;
  wantedMinute?: number;
  maxPrice?: number;
  requireSlot?: boolean;
  collection?: 'all' | 'vacancy' | 'deal';
  category: string; region: string; search: string; shopId: string;
  sort: 'recommend' | 'latest'; interests: string[]; limit: number;
}
export interface PortfolioPosition { round: number; affinity: number; archivedAt: string; id: string }
export interface PortfolioRow extends PortfolioPosition {
  shopId: string; shopName: string; region: string; category: string;
  shopImageUrl?: string | null; shopMinPrice: number | null; isPartner: boolean; s3Bucket: string; s3Key: string;
  sourceUrl: string;
  matchTime?: string|null;
  offer?: {name:string|null;price:number|null;discount:number;time:string;date:string}|null;
  treatmentName?:string|null; treatmentPrice?:number|null;
  imageRevision?: string | null;
}
export interface PortfolioCard {
  id: string; shopId: string; shopName: string; region: string; category: string;
  imageUrl: string; thumbnailUrl?: string; sourceUrl: string; archivedAt: string;
  shopImageUrl?: string | null; shopMinPrice: number | null; isPartner: boolean;
  matchTime?: string|null;
  offer?: {name:string|null;price:number|null;discount:number;time:string;date:string}|null;
  treatmentName: string|null; treatmentPrice: number|null; tags: string[];
}
