import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { config } from '../config';
import type { RequestUser } from '../auth/auth';
import { containerMatches, PRODUCT_VIDEO_EXT, ProductVideo, ProductVideoType, sniffVideo, toProductVideo, videoProblem } from './product-video';
import { SellerService } from './seller.service';

/**
 * One video per product. The file never passes through the API: the seller's browser asks for a signed
 * upload URL (`start`), PUTs the file straight to the private nx-product-videos bucket, then `complete`
 * checks what Storage really received (size and real format from its first bytes) and links it to the
 * product with its cover frame. Replacing or removing a video deletes the old file from Storage.
 * Limits: setting catalog.listing.video (Admin → Configuración → General → Catálogo).
 */
/** Abandoned uploads (signed URLs last 2 hours) are removed after this many hours. */
const ABANDONED_AFTER_HOURS = 3;

@Injectable()
export class ProductVideoService {
  private readonly logger = new Logger(ProductVideoService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly storage: SupabaseAdminService,
    private readonly seller: SellerService,
  ) {}

  private async limits() {
    const v = (await this.settings.get('catalog.listing')).video;
    if (!v.enabled) throw forbidden('Los videos de producto están desactivados en este momento.');
    return v;
  }

  private async ownProduct(sellerId: string, productId: string, c?: PoolClient, lock = false) {
    const p = await this.db.one(
      `select id, status from public.products where id = $1 and seller_id = $2${lock ? ' for update' : ''}`,
      [productId, sellerId],
      c,
    );
    if (!p) throw notFound('Producto');
    if (p.status === 'ARCHIVED') throw conflict('PRODUCT_ARCHIVED', 'El producto está archivado.');
    return p;
  }

  private prefix(sellerId: string, productId: string) {
    return `${sellerId}/products/${productId}/video/`;
  }

  async get(productId: string): Promise<ProductVideo | null> {
    return toProductVideo(await this.db.one(`select * from public.nx_product_videos where product_id = $1`, [productId]));
  }

  /** Step 1: checks the declared file against the limits and returns where the browser uploads it. */
  async start(
    user: RequestUser,
    sellerId: string,
    productId: string,
    input: { mimeType: string; sizeBytes: number; durationSeconds: number; fileName?: string | null },
  ) {
    const limits = await this.limits();
    const problem = videoProblem(input, limits);
    if (problem) throw badRequest(problem.code, problem.message);
    await this.ownProduct(sellerId, productId);
    // An earlier attempt of the same product that never finished is dropped (one upload at a time).
    await this.dropPending(sellerId, productId);
    const type = input.mimeType as ProductVideoType;
    const key = `${this.prefix(sellerId, productId)}${randomUUID()}.${PRODUCT_VIDEO_EXT[type]}`;
    const asset = await this.db.one<{ id: string }>(
      `insert into public.assets (uploaded_by_user_id, owner_seller_id, storage_provider, storage_bucket, storage_key,
                                  original_filename, mime_type, size_bytes, duration_seconds, visibility, status)
       values ($1,$2,'SUPABASE',$3,$4,$5,$6,$7,$8,'PUBLIC','PENDING_UPLOAD') returning id`,
      [user.id, sellerId, config.videoBucket, key, input.fileName?.slice(0, 200) || null, type, Math.round(input.sizeBytes), input.durationSeconds],
    );
    const uploadUrl = await this.storage.videoUploadUrl(key);
    return { assetId: asset!.id, uploadUrl, mimeType: type, maxBytes: limits.maxMb * 1024 * 1024 };
  }

  /** Step 2: the browser finished the upload; checks the stored file and makes it the product's video. */
  async complete(
    user: RequestUser,
    sellerId: string,
    productId: string,
    input: { assetId: string; width?: number | null; height?: number | null },
    poster?: Express.Multer.File,
  ): Promise<ProductVideo> {
    const limits = await this.limits();
    await this.ownProduct(sellerId, productId);
    const asset = await this.db.one(
      `select id, storage_key, mime_type, duration_seconds from public.assets
        where id = $1 and owner_seller_id = $2 and storage_bucket = $3 and status = 'PENDING_UPLOAD' and storage_key like $4`,
      [input.assetId, sellerId, config.videoBucket, `${this.prefix(sellerId, productId)}%`],
    );
    if (!asset) throw notFound('Archivo');
    const reject = async (code: string, message: string) => {
      await this.discard(asset.id, asset.storage_key);
      return badRequest(code, message);
    };
    const info = await this.storage.videoInfo(asset.storage_key);
    if (!info) throw badRequest('VIDEO_NOT_UPLOADED', 'El video no terminó de subirse. Inténtalo de nuevo.');
    const problem = videoProblem({ mimeType: asset.mime_type, sizeBytes: info.size, durationSeconds: Number(asset.duration_seconds) }, limits);
    if (problem) throw await reject(problem.code, problem.message);
    if (!containerMatches(asset.mime_type, sniffVideo(await this.storage.videoHead(asset.storage_key))))
      throw await reject('VIDEO_FORMAT', 'El archivo no es un video MP4, WebM o MOV válido.');

    const posterId = poster ? await this.storage.uploadSellerImage(sellerId, user.id, poster, `products/${productId}/video`, 'PUBLIC') : null;
    const dim = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 && (n as number) <= 10_000 ? (n as number) : null);
    const old = await this.db.tx(async (c) => {
      await this.ownProduct(sellerId, productId, c, true);
      const prev = await this.db.one(`select asset_id, poster_asset_id from public.nx_product_videos where product_id = $1`, [productId], c);
      const ready = await this.db.exec(
        `update public.assets set status = 'READY', size_bytes = $2, uploaded_at = now(), ready_at = now(), width_pixels = $3, height_pixels = $4
          where id = $1 and status = 'PENDING_UPLOAD'`,
        [asset.id, info.size, dim(input.width), dim(input.height)],
        c,
      );
      if (!ready) throw conflict('VIDEO_ALREADY_SAVED', 'Este video ya fue guardado.');
      await this.db.exec(
        `insert into public.nx_product_videos (product_id, seller_id, asset_id, poster_asset_id, duration_seconds, width_pixels, height_pixels, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (product_id) do update set asset_id = excluded.asset_id, poster_asset_id = excluded.poster_asset_id,
           duration_seconds = excluded.duration_seconds, width_pixels = excluded.width_pixels, height_pixels = excluded.height_pixels,
           created_by = excluded.created_by, updated_at = now()`,
        [productId, sellerId, asset.id, posterId, asset.duration_seconds, dim(input.width), dim(input.height), user.id],
        c,
      );
      if (prev) await this.retire(c, prev);
      await this.seller.mediaChanged(c, productId, user.id);
      return prev;
    });
    if (old) await this.removeFile(old.asset_id);
    return (await this.get(productId))!;
  }

  async remove(user: RequestUser, sellerId: string, productId: string) {
    const old = await this.db.tx(async (c) => {
      await this.ownProduct(sellerId, productId, c, true);
      const prev = await this.db.one(`delete from public.nx_product_videos where product_id = $1 returning asset_id, poster_asset_id`, [productId], c);
      if (!prev) throw notFound('Archivo');
      await this.retire(c, prev);
      await this.seller.mediaChanged(c, productId, user.id);
      return prev;
    });
    await this.removeFile(old.asset_id);
    return { ok: true };
  }

  /** Hourly: uploads started but never completed are deleted from Storage. */
  async purgeAbandoned(): Promise<number> {
    const rows = await this.db.many(
      `select id, storage_key from public.assets
        where storage_bucket = $1 and status = 'PENDING_UPLOAD' and created_at < now() - make_interval(hours => $2)
        order by created_at limit 200`,
      [config.videoBucket, ABANDONED_AFTER_HOURS],
    );
    for (const r of rows) await this.discard(r.id, r.storage_key);
    return rows.length;
  }

  private async dropPending(sellerId: string, productId: string) {
    const rows = await this.db.many(
      `select id, storage_key from public.assets
        where owner_seller_id = $1 and storage_bucket = $2 and status = 'PENDING_UPLOAD' and storage_key like $3`,
      [sellerId, config.videoBucket, `${this.prefix(sellerId, productId)}%`],
    );
    for (const r of rows) await this.discard(r.id, r.storage_key);
  }

  /** An upload that is not kept: the file (if any) leaves Storage and the record is closed. */
  private async discard(assetId: string, key: string) {
    await this.storage.removeObjects(config.videoBucket, [key]);
    await this.db.exec(
      `update public.assets set status = 'DELETED', deleted_at = now(), uploaded_at = coalesce(uploaded_at, now()) where id = $1 and status <> 'DELETED'`,
      [assetId],
    );
  }

  /** The replaced or removed video and its cover stop being served. */
  private async retire(c: PoolClient, prev: { asset_id: string; poster_asset_id: string | null }) {
    await this.db.exec(
      `update public.assets set status = 'DELETED', deleted_at = now() where id = any($1::uuid[]) and status = 'READY'
          and not exists (select 1 from public.nx_product_videos v where v.asset_id = assets.id or v.poster_asset_id = assets.id)`,
      [[prev.asset_id, prev.poster_asset_id].filter(Boolean)],
      c,
    );
  }

  private async removeFile(assetId: string) {
    const a = await this.db.one(`select storage_key from public.assets where id = $1 and storage_bucket = $2 and status = 'DELETED'`, [assetId, config.videoBucket]);
    if (a) await this.storage.removeObjects(config.videoBucket, [a.storage_key]).catch((e) => this.logger.warn(`video remove: ${e?.message}`));
  }
}
