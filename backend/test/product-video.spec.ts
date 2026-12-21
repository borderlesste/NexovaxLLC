jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { config } from '../src/config';
import { MediaController } from '../src/media/media.controller';
import { containerMatches, sniffVideo, toProductVideo, videoProblem } from '../src/seller/product-video';
import { ProductVideoService } from '../src/seller/product-video.service';
import { normalizeProductVideo, invalidProductVideo, PRODUCT_VIDEO_DEFAULTS } from '../src/settings/settings.service';

const mp4Head = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(52)]);
const movHead = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(52)]);
const webmHead = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60)]);
const pngHead = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(56)]);

describe('product video rules', () => {
  it('recognizes the real container from the first bytes', () => {
    expect(sniffVideo(mp4Head)).toBe('iso');
    expect(sniffVideo(movHead)).toBe('iso');
    expect(sniffVideo(webmHead)).toBe('webm');
    expect(sniffVideo(pngHead)).toBeNull();
    expect(sniffVideo(Buffer.alloc(4))).toBeNull();
    expect(sniffVideo(null)).toBeNull();
  });

  it('a file renamed to another video type is refused', () => {
    expect(containerMatches('video/mp4', 'iso')).toBe(true);
    expect(containerMatches('video/quicktime', 'iso')).toBe(true);
    expect(containerMatches('video/webm', 'webm')).toBe(true);
    expect(containerMatches('video/webm', 'iso')).toBe(false);
    expect(containerMatches('video/mp4', 'webm')).toBe(false);
    expect(containerMatches('video/mp4', null)).toBe(false);
  });

  it('checks format, size and duration against the admin limits', () => {
    const limits = { maxSeconds: 60, maxMb: 50 };
    const ok = { mimeType: 'video/mp4', sizeBytes: 10 * 1024 * 1024, durationSeconds: 30 };
    expect(videoProblem(ok, limits)).toBeNull();
    expect(videoProblem({ ...ok, mimeType: 'video/x-msvideo' }, limits)?.code).toBe('VIDEO_FORMAT');
    expect(videoProblem({ ...ok, sizeBytes: 0 }, limits)?.code).toBe('VIDEO_EMPTY');
    expect(videoProblem({ ...ok, sizeBytes: 50 * 1024 * 1024 + 1 }, limits)?.code).toBe('VIDEO_TOO_LARGE');
    expect(videoProblem({ ...ok, durationSeconds: 0 }, limits)?.code).toBe('VIDEO_DURATION');
    expect(videoProblem({ ...ok, durationSeconds: 60.4 }, limits)).toBeNull();
    expect(videoProblem({ ...ok, durationSeconds: 61 }, limits)?.code).toBe('VIDEO_TOO_LONG');
  });

  it('settings fall back to the defaults and reject values out of range', () => {
    expect(normalizeProductVideo(undefined)).toEqual(PRODUCT_VIDEO_DEFAULTS);
    expect(normalizeProductVideo({ enabled: false, maxSeconds: 90, maxMb: 500 })).toEqual({ enabled: false, maxSeconds: 90, maxMb: PRODUCT_VIDEO_DEFAULTS.maxMb });
    expect(invalidProductVideo({ enabled: true, maxSeconds: 60, maxMb: 50 })).toBeNull();
    expect(invalidProductVideo({ enabled: true, maxSeconds: 2, maxMb: 50 })).toMatch(/duración/);
    expect(invalidProductVideo({ enabled: true, maxSeconds: 60, maxMb: 101 })).toMatch(/tamaño/);
    expect(invalidProductVideo({ enabled: 'yes', maxSeconds: 60, maxMb: 50 })).toMatch(/inválido/);
  });

  it('maps the stored row to the public shape', () => {
    expect(toProductVideo(null)).toBeNull();
    expect(toProductVideo({ asset_id: 'a1', poster_asset_id: 'p1', duration_seconds: '12.50', width_pixels: 1080, height_pixels: 1920 })).toEqual({
      url: '/api/media/a1', posterUrl: '/api/media/p1', durationSeconds: 12.5, width: 1080, height: 1920,
    });
  });
});

describe('ProductVideoService', () => {
  const seller = '20000000-0000-4000-8000-000000000001';
  const product = '30000000-0000-4000-8000-000000000001';
  const user: any = { id: '40000000-0000-4000-8000-000000000001' };
  const key = `${seller}/products/${product}/video/v.mp4`;

  function setup(opts: { enabled?: boolean; head?: Buffer; size?: number; prev?: any } = {}) {
    const calls: string[] = [];
    const db: any = {
      one: jest.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes('from public.products')) return { id: product, status: 'ACTIVE' };
        if (sql.includes('insert into public.assets')) return { id: 'new-asset' };
        if (sql.includes("status = 'PENDING_UPLOAD' and storage_key like"))
          return { id: 'new-asset', storage_key: key, mime_type: 'video/mp4', duration_seconds: '20' };
        if (sql.includes('select asset_id, poster_asset_id from public.nx_product_videos')) return opts.prev ?? null;
        if (sql.includes('select * from public.nx_product_videos')) return { asset_id: 'new-asset', poster_asset_id: 'poster', duration_seconds: '20' };
        if (sql.includes("status = 'DELETED'")) return { storage_key: 'old-key' };
        return null;
      }),
      many: jest.fn(async () => []),
      exec: jest.fn(async (sql: string) => {
        calls.push(sql);
        return 1;
      }),
      tx: jest.fn(async (fn: any) => fn({})),
    };
    const settings: any = { get: jest.fn(async () => ({ video: { enabled: opts.enabled ?? true, maxSeconds: 60, maxMb: 50 } })) };
    const storage: any = {
      videoUploadUrl: jest.fn(async () => 'https://storage.example/upload?token=t'),
      videoInfo: jest.fn(async () => ({ size: opts.size ?? 1024 * 1024, contentType: 'video/mp4' })),
      videoHead: jest.fn(async () => opts.head ?? mp4Head),
      removeObjects: jest.fn(async () => undefined),
      uploadSellerImage: jest.fn(async () => 'poster'),
    };
    const sellerSvc: any = { mediaChanged: jest.fn(async () => undefined) };
    return { svc: new ProductVideoService(db, settings, storage, sellerSvc), db, storage, sellerSvc, calls };
  }

  it('refuses to start when videos are turned off', async () => {
    const { svc } = setup({ enabled: false });
    await expect(svc.start(user, seller, product, { mimeType: 'video/mp4', sizeBytes: 1000, durationSeconds: 10 })).rejects.toMatchObject({ status: 403 });
  });

  it('refuses a file over the size limit before issuing an upload URL', async () => {
    const { svc, storage } = setup();
    await expect(svc.start(user, seller, product, { mimeType: 'video/mp4', sizeBytes: 60 * 1024 * 1024, durationSeconds: 10 })).rejects.toMatchObject({ status: 400 });
    expect(storage.videoUploadUrl).not.toHaveBeenCalled();
  });

  it('issues a signed upload URL under the store folder', async () => {
    const { svc, storage } = setup();
    const r = await svc.start(user, seller, product, { mimeType: 'video/quicktime', sizeBytes: 1000, durationSeconds: 10, fileName: 'clip.mov' });
    expect(r).toMatchObject({ assetId: 'new-asset', uploadUrl: 'https://storage.example/upload?token=t' });
    expect(storage.videoUploadUrl.mock.calls[0][0]).toMatch(new RegExp(`^${seller}/products/${product}/video/[0-9a-f-]+\\.mov$`));
  });

  it('deletes an upload whose real content is not a video', async () => {
    const { svc, storage } = setup({ head: pngHead });
    await expect(svc.complete(user, seller, product, { assetId: 'new-asset' })).rejects.toMatchObject({ status: 400 });
    expect(storage.removeObjects).toHaveBeenCalledWith(config.videoBucket, [key]);
  });

  it('deletes an upload bigger than announced and over the limit', async () => {
    const { svc, storage } = setup({ size: 80 * 1024 * 1024 });
    await expect(svc.complete(user, seller, product, { assetId: 'new-asset' })).rejects.toMatchObject({ status: 400 });
    expect(storage.removeObjects).toHaveBeenCalledWith(config.videoBucket, [key]);
  });

  it('links a valid upload, replaces the previous video and sends the product to review when required', async () => {
    const { svc, storage, sellerSvc } = setup({ prev: { asset_id: 'old-asset', poster_asset_id: 'old-poster' } });
    const video = await svc.complete(user, seller, product, { assetId: 'new-asset', width: 1080, height: 1920 }, { buffer: Buffer.alloc(1) } as any);
    expect(video).toMatchObject({ url: '/api/media/new-asset', posterUrl: '/api/media/poster' });
    expect(storage.uploadSellerImage).toHaveBeenCalled();
    expect(sellerSvc.mediaChanged).toHaveBeenCalledWith({}, product, user.id);
    expect(storage.removeObjects).toHaveBeenCalledWith(config.videoBucket, ['old-key']);
  });
});

describe('media route for product videos', () => {
  it('redirects to a short-lived signed URL instead of streaming the file', async () => {
    const db: any = { one: jest.fn(async () => ({ storage_bucket: config.videoBucket, storage_key: 'k.mp4', mime_type: 'video/mp4', visibility: 'PUBLIC', owner_seller_id: 's', status: 'READY' })) };
    const storage: any = { videoSignedUrl: jest.fn(async () => 'https://storage.example/k.mp4?token=x'), download: jest.fn() };
    const res: any = { setHeader: jest.fn(), redirect: jest.fn() };
    await new MediaController(db, storage).get('10000000-0000-4000-8000-000000000009', res);
    expect(res.redirect).toHaveBeenCalledWith(302, 'https://storage.example/k.mp4?token=x');
    expect(storage.download).not.toHaveBeenCalled();
  });
});
