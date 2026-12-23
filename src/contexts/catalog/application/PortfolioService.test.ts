import { PortfolioService } from './PortfolioService';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';
import { PortfolioQuery, PortfolioRow } from '../domain/Portfolio';

const query: PortfolioQuery={category:'',region:'',search:'',shopId:'',sort:'recommend',interests:['네일'],limit:1};
const row:PortfolioRow={id:'a'.repeat(32),shopId:'123',shopName:'샵',region:'강남구',category:'네일',
  shopMinPrice:10000,isPartner:true,s3Bucket:'approved',s3Key:`catalog-portfolios/instagram/123/${'a'.repeat(64)}.jpg`,
  sourceUrl:'https://www.instagram.com/p/example/',archivedAt:'2026-12-01T00:00:00.000001Z',round:1,affinity:3};
test('vacancy asks for current owner offers on every load',async()=>{
  const {service,repo}=fixture();
  repo.list.mockResolvedValue([]);
  await service.list({...query,collection:'vacancy'});
  await service.list({...query,collection:'vacancy'});
  expect(repo.list).toHaveBeenCalledTimes(2);
  expect(repo.list.mock.calls[0][0].collection).toBe('vacancy');
});
test.each(['deal'] as const)('does not represent crawled data as launched owner offers: %s', async(collection)=>{
  const {service,repo}=fixture();
  repo.list.mockResolvedValue([]);
  expect(await service.list({...query,collection})).toMatchObject({items:[],nextCursor:null});
  expect(repo.list.mock.calls[0][0].collection).toBe('deal');
});
test('saved makeup interests are ignored without changing the stored profile', async()=>{
  const {service,repo}=fixture();
  repo.interests.mockResolvedValue(['메이크업','헤어']);
  await service.list(query,undefined,'user-a');
  expect(repo.list.mock.calls[0][0].interests).toEqual(['헤어']);
});
function fixture(){
  const repo:jest.Mocked<IPortfolioRepository>={list:jest.fn().mockResolvedValue([row,{...row,id:'b'.repeat(32)}]),dealShops:jest.fn().mockResolvedValue([]),find:jest.fn().mockResolvedValue(row),findMany:jest.fn().mockResolvedValue([row]),interests:jest.fn().mockResolvedValue(['헤어'])};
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

const sourceSha='a'.repeat(64), outputSha='c'.repeat(64);
const redactedRow:PortfolioRow={...row,id:`123:post:${sourceSha}`,imageRevision:outputSha,
  s3Key:`catalog-portfolios/redacted/123/${sourceSha}/${outputSha}.jpg`};

test('approved output keeps photo identity and supplies a revisioned thumbnail; legacy routes use current output',async()=>{
  const {repo,sign}=fixture();repo.find.mockResolvedValue(redactedRow);
  const thumbnails={get:jest.fn().mockResolvedValue(Buffer.from('redacted'))};
  const service=new PortfolioService(repo,'secret','approved',sign,undefined,thumbnails,'https://images.example.com');
  const card=await service.detail(redactedRow.id);
  expect(card.id).toBe(redactedRow.id);
  expect(card.thumbnailUrl).toBe(`https://images.example.com/api/v1/portfolios/${redactedRow.id}/thumbnail/480/${outputSha}`);
  await service.image(redactedRow.id);
  expect(sign).toHaveBeenCalledWith(redactedRow.s3Key);
  await service.thumbnail(redactedRow.id);
  await service.thumbnail(redactedRow.id,outputSha);
  expect(thumbnails.get.mock.calls).toEqual([[redactedRow.s3Key],[redactedRow.s3Key]]);
  await expect(service.thumbnail(redactedRow.id,'d'.repeat(64))).rejects.toMatchObject({statusCode:404});
  expect(thumbnails.get).toHaveBeenCalledTimes(2);
});

test('redaction source, shop, revision and lookup failures never fall back to the original',async()=>{
  const {repo,sign,service}=fixture();
  for(const bad of [
    {...redactedRow,s3Key:redactedRow.s3Key.replace('/123/','/456/')},
    {...redactedRow,s3Key:redactedRow.s3Key.replace(sourceSha,'b'.repeat(64))},
    {...redactedRow,imageRevision:'d'.repeat(64)},
    {...redactedRow,s3Key:row.s3Key},
  ]) {
    repo.find.mockResolvedValueOnce(bad);
    await expect(service.image(redactedRow.id)).rejects.toMatchObject({statusCode:404});
  }
  repo.find.mockRejectedValueOnce(new Error('DB unavailable'));
  await expect(service.image(redactedRow.id)).rejects.toThrow('DB unavailable');
  expect(sign).not.toHaveBeenCalled();
});

test('cached ranking immediately resolves a newly approved image revision',async()=>{
  const {repo,sign}=fixture();
  const cache={get:jest.fn().mockResolvedValue([{...redactedRow,s3Key:row.s3Key,imageRevision:null}]),set:jest.fn(),del:jest.fn()};
  repo.findMany.mockResolvedValue([redactedRow]);
  const service=new PortfolioService(repo,'secret','approved',sign,cache,{get:jest.fn()});
  expect((await service.list(query)).items[0].thumbnailUrl).toContain(`/480/${outputSha}`);
});
