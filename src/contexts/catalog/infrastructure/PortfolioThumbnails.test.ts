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
