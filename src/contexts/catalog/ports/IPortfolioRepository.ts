import { PortfolioQuery, PortfolioPosition, PortfolioRow } from '../domain/Portfolio';
export interface IPortfolioRepository {
  interests(userId: string): Promise<string[]>;
  list(query: PortfolioQuery, asOf: string, after?: PortfolioPosition): Promise<PortfolioRow[]>;
  dealShops(): Promise<{ region: string | null; count: number }[]>;
  find(id: string): Promise<PortfolioRow | null>;
  findMany(ids: string[]): Promise<PortfolioRow[]>;
}
