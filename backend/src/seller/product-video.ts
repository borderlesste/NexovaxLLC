import { mediaUrl } from '../catalog/catalog.sql';

/**
 * Product video rules shared by the service and its tests (pure functions, no I/O).
 * One video per product; formats every current browser plays: MP4 (H.264), WebM and MOV (iPhone).
 */
export const PRODUCT_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const;
export type ProductVideoType = (typeof PRODUCT_VIDEO_TYPES)[number];
export const PRODUCT_VIDEO_EXT: Record<ProductVideoType, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

/** The browser rounds durations; a clip announced at the limit may read a few tenths over it. */
export const DURATION_TOLERANCE_SECONDS = 0.5;

/** Box types an MP4/MOV file can start with (ISO base media / QuickTime). */
const ISO_FIRST_BOXES = new Set(['ftyp', 'wide', 'free', 'skip', 'mdat', 'moov', 'pnot']);

/**
 * Real container of a file from its first bytes: 'iso' for MP4/MOV (both play from the same container
 * family), 'webm' for WebM/Matroska, null for anything else (an image or document renamed to .mp4).
 */
export function sniffVideo(head: Buffer | null | undefined): 'iso' | 'webm' | null {
  if (!head || head.length < 12) return null;
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  const box = head.subarray(4, 8).toString('latin1');
  return ISO_FIRST_BOXES.has(box) ? 'iso' : null;
}

/** Whether the declared type matches the real container. */
export function containerMatches(type: ProductVideoType, container: 'iso' | 'webm' | null) {
  if (!container) return false;
  return type === 'video/webm' ? container === 'webm' : container === 'iso';
}

/** Why a video the seller wants to upload is refused, or null when it fits the marketplace limits. */
export function videoProblem(
  input: { mimeType: string; sizeBytes: number; durationSeconds: number },
  limits: { maxSeconds: number; maxMb: number },
): { code: string; message: string } | null {
  if (!(PRODUCT_VIDEO_TYPES as readonly string[]).includes(input.mimeType))
    return { code: 'VIDEO_FORMAT', message: 'Formato de video no permitido. Usa MP4, WebM o MOV.' };
  if (!(input.sizeBytes > 0)) return { code: 'VIDEO_EMPTY', message: 'El video está vacío.' };
  if (input.sizeBytes > limits.maxMb * 1024 * 1024)
    return { code: 'VIDEO_TOO_LARGE', message: `El video supera ${limits.maxMb} MB.` };
  if (!(input.durationSeconds > 0)) return { code: 'VIDEO_DURATION', message: 'No se pudo leer la duración del video.' };
  if (input.durationSeconds > limits.maxSeconds + DURATION_TOLERANCE_SECONDS)
    return { code: 'VIDEO_TOO_LONG', message: `El video dura más de ${limits.maxSeconds} segundos.` };
  return null;
}

export interface ProductVideo {
  url: string;
  posterUrl: string | null;
  durationSeconds: number;
  width: number | null;
  height: number | null;
}

export const toProductVideo = (r: any): ProductVideo | null =>
  r
    ? {
        url: mediaUrl(r.asset_id),
        posterUrl: r.poster_asset_id ? mediaUrl(r.poster_asset_id) : null,
        durationSeconds: Number(r.duration_seconds),
        width: r.width_pixels ?? null,
        height: r.height_pixels ?? null,
      }
    : null;

