import { PortfolioService } from './PortfolioService';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';
import { PortfolioQuery, PortfolioRow } from '../domain/Portfolio';

const query: PortfolioQuery={category:'',region:'',search:'',shopId:'',sort:'recommend',interests:['네일'],limit:1};
const row:PortfolioRow={id:'a'.repeat(32),shopId:'123',shopName:'샵',region:'강남구',category:'네일',
  shopMinPrice:10000,isPartner:true,s3Bucket:'approved',s3Key:`catalog-portfolios/instagram/123/${'a'.repeat(64)}.jpg`,
  sourceUrl:'https://www.instagram.com/p/example/',archivedAt:'2026-12-01T00:00:00.000001Z',round:1,affinity:3};
test('does not represent crawled events as launched SYAK hot deals', async()=>{
  const {service,repo}=fixture();
  expect(await service.list({...query,collection:'deal'})).toMatchObject({items:[],nextCursor:null});
  expect(repo.list).not.toHaveBeenCalled();
});
test('saved makeup interests are ignored without changing the stored profile', async()=>{
  const {service,repo}=fixture();
  repo.interests.mockResolvedValue(['메이크업','헤어']);
  await service.list(query,undefined,'user-a');
  expect(repo.list.mock.calls[0][0].interests).toEqual(['헤어']);
});
function fixture(){
  const repo:jest.Mocked<IPortfolioRepository>={list:jest.fn().mockResolvedValue([row,{...row,id:'b'.repeat(32)}]),find:jest.fn().mockResolvedValue(row),findMany:jest.fn().mockResolvedValue([row]),interests:jest.fn().mockResolvedValue(['헤어'])};
  const sign=jest.fn().mockResolvedValue('signed');
  return {repo,sign,service:new PortfolioService(repo,'test-secret','approved',sign)};
}
test('returns the shop representative image, never a reviewer avatar',async()=>{
  const {repo,service}=fixture();
  repo.find.mockResolvedValueOnce({...row,shopImageUrl:'https://ldb-phinf.pstatic.net/business.jpg'});
  expect((await service.detail(row.id)).shopImageUrl).toBe('https://ldb-phinf.pstatic.net/business.jpg');
  repo.find.mockResolvedValueOnce({...row,shopImageUrl:'https://phinf.pstatic.net/contact/avatar.jpg'});
  expect((await service.detail(row.id)).shopImageUrl).toBeNull();
});
test('coalesces simultaneous identical feed queries',async()=>{
  const {repo,service}=fixture();
  let resolve!: (rows: PortfolioRow[]) => void;
  repo.list.mockImplementation(()=>new Promise(r=>{resolve=r;}));
  const first=service.list(query);const second=service.list(query);
  await Promise.resolve();await Promise.resolve();
  expect(repo.list).toHaveBeenCalledTimes(1);
  resolve([row]);
  expect(await first).toEqual(await second);
});
test('paging freezes personal interests and timestamp, omits private keys and fabricated treatment data',async()=>{
  const {repo,service}=fixture();const first=await service.list(query,undefined,'user-a');
  expect(first.items[0]).not.toHaveProperty('s3Key');expect(first.items[0].treatmentPrice).toBeNull();
  expect(first.items[0].tags).toEqual([]);
  await service.list({...query,interests:['메이크업']},first.nextCursor!,'user-a');
  expect(repo.interests).toHaveBeenCalledTimes(1);
  expect(repo.list.mock.calls[1]).toEqual([{...query,interests:['헤어']},first.asOf,{round:1,affinity:3,archivedAt:row.archivedAt,id:row.id}]);
});
test('rejects tampered cursors and cross-user or changed-filter reuse',async()=>{
  const {service}=fixture();const {nextCursor}=await service.list(query,undefined,'user-a');
  await expect(service.list(query,nextCursor!+'x','user-a')).rejects.toMatchObject({statusCode:400});
  await expect(service.list(query,nextCursor!,'user-b')).rejects.toMatchObject({statusCode:400});
  await expect(service.list({...query,category:'헤어'},nextCursor!,'user-a')).rejects.toMatchObject({statusCode:400});
});
test('rechecks suppression for each media request and rejects foreign buckets',async()=>{
  const {repo,service,sign}=fixture();repo.find.mockResolvedValueOnce(null);
  await expect(service.image(row.id)).rejects.toMatchObject({statusCode:404});
  repo.find.mockResolvedValueOnce({...row,s3Bucket:'foreign'});
  await expect(service.image(row.id)).rejects.toMatchObject({statusCode:404});
  expect(sign).not.toHaveBeenCalled();
  await expect(service.image(row.id)).resolves.toBe('signed');
});
test('a cached ranking never restores a newly hidden shop',async()=>{
  const {repo,sign}=fixture();
  const cache={get:jest.fn().mockResolvedValue([row]),set:jest.fn(),del:jest.fn()};
  repo.findMany.mockResolvedValue([]);
  const service=new PortfolioService(repo,'test-secret','approved',sign,cache);
  expect((await service.list(query)).items).toEqual([]);
  expect(repo.list).not.toHaveBeenCalled();expect(repo.findMany).toHaveBeenCalledWith([row.id]);
});

test('thumbnail delivery rechecks eligibility even when derivative is cached', async()=>{
  const {repo,sign}=fixture();
  const thumbnails={get:jest.fn().mockResolvedValue(Buffer.from('webp'))};
  const service=new PortfolioService(repo,'test-secret','approved',sign,undefined,thumbnails,'https://images.example.com');
  expect((await service.detail(row.id)).thumbnailUrl).toBe(`https://images.example.com/api/v1/portfolios/${row.id}/thumbnail/480`);
  await service.thumbnail(row.id);
  repo.find.mockResolvedValueOnce(null);
  await expect(service.thumbnail(row.id)).rejects.toMatchObject({statusCode:404});
  expect(thumbnails.get).toHaveBeenCalledTimes(1);
});
