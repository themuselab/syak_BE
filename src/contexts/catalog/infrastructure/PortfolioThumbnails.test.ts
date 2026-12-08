import sharp from 'sharp';
import { PortfolioThumbnails, ThumbnailStore } from './PortfolioThumbnails';
const key = `catalog-portfolios/instagram/123/${'a'.repeat(64)}.jpg`;
test('creates a small proportional WebP once, persists it and coalesces concurrent requests', async () => {
  const source = await sharp({ create: { width: 2000, height: 3000, channels: 3, background: '#ed4b7c' } }).jpeg().toBuffer();
  const store: jest.Mocked<ThumbnailStore> = { read: jest.fn(async k => k === key ? source : null), write: jest.fn() };
  const thumbs = new PortfolioThumbnails(store);
  const [a, b] = await Promise.all([thumbs.get(key), thumbs.get(key)]);
  expect(a).toBe(b); expect(store.write).toHaveBeenCalledTimes(1);
  expect(await sharp(a).metadata()).toMatchObject({ format: 'webp', width: 480, height: 720 });
  expect(a.length).toBeLessThan(source.length);
  expect(await thumbs.get(key)).toBe(a); expect(store.read).toHaveBeenCalledTimes(2);
});
test('uses the persistent derivative after process restart without reading the original', async () => {
  const saved = Buffer.from('persisted');
  const store = { read: jest.fn().mockResolvedValue(saved), write: jest.fn() };
  expect(await new PortfolioThumbnails(store).get(key)).toBe(saved);
  expect(store.read).toHaveBeenCalledTimes(1); expect(store.write).not.toHaveBeenCalled();
});
test('invalid paths never reach storage, and failures can be retried', async () => {
  const store = { read: jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(Buffer.from('saved')), write: jest.fn() };
  const thumbs = new PortfolioThumbnails(store);
  await expect(thumbs.get('../private')).rejects.toThrow('Invalid'); expect(store.read).not.toHaveBeenCalled();
  await expect(thumbs.get(key)).rejects.toThrow('unavailable');
  await expect(thumbs.get(key)).resolves.toEqual(Buffer.from('saved'));
});

test('cached reads run concurrently while original decoding stays limited to two', async () => {
  const source=await sharp({create:{width:10,height:10,channels:3,background:'#fff'}}).jpeg().toBuffer();
  let active=0, max=0, derivativeReads=0;
  const store:ThumbnailStore={
    async read(k){
      if(k.includes('thumbnails')){derivativeReads++;return null;}
      active++;max=Math.max(max,active);
      await new Promise(r=>setTimeout(r,5));active--;return source;
    },async write(){}
  };
  const thumbs=new PortfolioThumbnails(store);
  const work=Array.from({length:8},(_,i)=>thumbs.get(key.replace('123/',`${100+i}/`)));
  await Promise.resolve();
  expect(derivativeReads).toBe(8);
  await Promise.all(work);
  expect(max).toBe(2);
});

test('approved revisions use a distinct cache key and never reuse the old face thumbnail',async()=>{
  const sourceSha='a'.repeat(64),outputSha='b'.repeat(64);
  const approved=`catalog-portfolios/redacted/123/${sourceSha}/${outputSha}.jpg`;
  const derivative=`catalog-portfolio-thumbnails/redacted/v1/123/${sourceSha}/${outputSha}-480.webp`;
  const store={read:jest.fn(async (k:string)=>Buffer.from(k===derivative?'approved':'old-face')),write:jest.fn()};
  const thumbs=new PortfolioThumbnails(store);
  expect((await thumbs.get(key)).toString()).toBe('old-face');
  expect((await thumbs.get(approved)).toString()).toBe('approved');
  expect(store.read).toHaveBeenLastCalledWith(derivative);
  await expect(thumbs.get(approved.replace(outputSha,'../bad'))).rejects.toThrow('Invalid');
  expect(store.read).toHaveBeenCalledTimes(2);
});
