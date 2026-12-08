import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';

// Decode only two images at a time: requests must not multiply native RAM usage.
sharp.concurrency(1);
sharp.cache({ memory: 8, files: 0, items: 16 });
const MAX_INPUT = 16 * 1024 * 1024;
const MAX_CACHE = 16 * 1024 * 1024;
export interface ThumbnailStore {
  read(key: string): Promise<Buffer | null>;
  write(key: string, body: Buffer): Promise<void>;
}

export class PortfolioThumbnails {
  private pending = new Map<string, Promise<Buffer>>();
  private memory = new Map<string, Buffer>();
  private bytes = 0;
  private active = 0;
  private waiting: Array<() => void> = [];
  private converting = 0;
  private conversions: Array<() => void> = [];
  constructor(private store: ThumbnailStore) {}

  get(original: string): Promise<Buffer> {
    const plain=/^catalog-portfolios\/instagram\/\d+\/[a-f0-9]{64}\.jpg$/.test(original);
    const redacted=/^catalog-portfolios\/redacted\/\d+\/[a-f0-9]{64}\/[a-f0-9]{64}\.jpg$/.test(original);
    if (!plain&&!redacted) return Promise.reject(new Error('Invalid portfolio key'));
    const key = plain
      ? original.replace('catalog-portfolios/instagram/', 'catalog-portfolio-thumbnails/v1/').replace('.jpg', '-480.webp')
      : original.replace('catalog-portfolios/redacted/', 'catalog-portfolio-thumbnails/redacted/v1/').replace('.jpg', '-480.webp');
    const cached = this.memory.get(key);
    if (cached) { this.memory.delete(key); this.memory.set(key, cached); return Promise.resolve(cached); }
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= 96) return Promise.reject(new Error('Thumbnail queue full'));
    const work = this.load(key, original).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  private async load(key: string, original: string): Promise<Buffer> {
    // Cached 10–30 KB derivatives need no decoder. Do not queue them behind CPU work.
    if (this.active >= 8) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      let body = await this.store.read(key);
      if (!body) {
        if (this.converting >= 2) await new Promise<void>(resolve => this.conversions.push(resolve));
        else this.converting++;
        try {
          const source = await this.store.read(original);
          if (!source || source.length > MAX_INPUT) throw new Error('Portfolio source unavailable or too large');
          body = await sharp(source, { limitInputPixels: 40_000_000, sequentialRead: true })
            .rotate().resize({ width: 480, height: 720, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 76, effort: 3 }).timeout({ seconds: 10 }).toBuffer();
          await this.store.write(key, body);
        } finally {
          const next = this.conversions.shift();
          if (next) next(); else this.converting--;
        }
      }
      if (body.length <= MAX_CACHE) {
        while (this.bytes + body.length > MAX_CACHE && this.memory.size) {
          const oldest = this.memory.keys().next().value!;
          this.bytes -= this.memory.get(oldest)!.length; this.memory.delete(oldest);
        }
        this.memory.set(key, body); this.bytes += body.length;
      }
      return body;
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    }
  }
}

export function s3ThumbnailStore(bucket: string): ThumbnailStore {
  const client = new S3Client({ region: process.env.AWS_DEFAULT_REGION || 'ap-northeast-2', maxAttempts: 2 });
  return {
    async read(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(10000) });
        if (!result.Body) return null;
        if ((result.ContentLength ?? 0) > MAX_INPUT) { (result.Body as any).destroy?.(); throw new Error('Image exceeds input limit'); }
        const chunks: Buffer[] = []; let bytes = 0;
        for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
          bytes += chunk.length;
          if (bytes > MAX_INPUT) { (result.Body as any).destroy?.(); throw new Error('Image exceeds input limit'); }
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      } catch (error: any) {
        if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async write(key, body) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'image/webp', CacheControl: 'public, max-age=300' }), { abortSignal: AbortSignal.timeout(10000) });
    },
  };
}
