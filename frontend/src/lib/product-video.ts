'use client';
import { post, upload } from './api';
import { usePublicConfig } from './config';
import { t } from './i18n';

/** Admin → Configuración → General → Catálogo → Video del producto. */
export interface ProductVideoLimits { enabled: boolean; maxSeconds: number; maxMb: number }
export interface ProductVideo { url: string; posterUrl: string | null; durationSeconds: number; width: number | null; height: number | null }

export const VIDEO_ACCEPT = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v';

export function useProductVideoLimits(): ProductVideoLimits | null {
  const v = usePublicConfig()?.productVideo;
  return v && Number(v.maxSeconds) > 0 && Number(v.maxMb) > 0 ? v : null;
}

/** «0:45», «1:05». */
export function videoDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Type of a chosen file; some systems leave `type` empty for .mov or .webm. */
export function videoType(file: File): 'video/mp4' | 'video/webm' | 'video/quicktime' | null {
  const ty = file.type.toLowerCase();
  if (ty === 'video/mp4' || ty === 'video/webm' || ty === 'video/quicktime') return ty;
  if (ty === 'video/x-m4v') return 'video/mp4';
  const ext = file.name.toLowerCase().split('.').pop();
  return ext === 'mp4' || ext === 'm4v' ? 'video/mp4' : ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : null;
}

interface VideoMeta { duration: number; width: number; height: number }

function loadVideo(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    const timer = window.setTimeout(() => reject(new Error('timeout')), 20_000);
    v.onloadedmetadata = () => {
      window.clearTimeout(timer);
      resolve(v);
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('unreadable'));
    };
    v.src = src;
  });
}

/** Reads duration and size, and takes the cover frame (WebP or JPEG) from about one second in. */
async function inspect(file: File): Promise<{ meta: VideoMeta; poster: Blob | null }> {
  const src = URL.createObjectURL(file);
  try {
    const v = await loadVideo(src).catch(() => {
      throw new Error(t('Este navegador no puede leer el video. Prueba con un MP4 (H.264).'));
    });
    const meta = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
    if (!Number.isFinite(meta.duration) || meta.duration <= 0) throw new Error(t('No se pudo leer la duración del video.'));
    let poster: Blob | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('timeout')), 15_000);
        v.onseeked = () => {
          window.clearTimeout(timer);
          resolve();
        };
        v.currentTime = Math.min(1, meta.duration / 2);
      });
      const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
      canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
      poster = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.85));
      if (!poster || poster.type !== 'image/webp') poster = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    } catch {
      poster = null; // the video still works without a cover; the player shows its first frame
    }
    return { meta, poster };
  } finally {
    URL.revokeObjectURL(src);
  }
}

/** Why a chosen file can't be the product video (checked again by the server), or null. */
export async function checkVideo(file: File, limits: ProductVideoLimits): Promise<string | null> {
  if (!videoType(file)) return t('Formato de video no permitido. Usa MP4, WebM o MOV.');
  if (file.size > limits.maxMb * 1024 * 1024) return t('El video supera {mb} MB.', { mb: limits.maxMb });
  return null;
}

/** PUT of the file straight to Storage (signed URL), reporting progress from 0 to 1. */
function putFile(url: string, file: File, type: string, onProgress: (p: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', type);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.setRequestHeader('cache-control', 'max-age=31536000');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(t('No se pudo subir el video. Inténtalo de nuevo.'))));
    xhr.onerror = () => reject(new Error(t('No se pudo subir el video. Revisa tu conexión e inténtalo de nuevo.')));
    xhr.onabort = () => reject(new Error(t('Subida cancelada.')));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/**
 * The whole upload: reads the video in the browser, asks the API where to put it, sends the file straight
 * to Storage (it never goes through our server) and confirms it with its cover frame.
 */
export async function uploadProductVideo(
  productId: string,
  file: File,
  limits: ProductVideoLimits,
  onProgress: (p: number) => void,
  signal?: AbortSignal,
): Promise<ProductVideo> {
  const problem = await checkVideo(file, limits);
  if (problem) throw new Error(problem);
  const type = videoType(file)!;
  const { meta, poster } = await inspect(file);
  if (meta.duration > limits.maxSeconds + 0.5) throw new Error(t('El video dura más de {s} segundos.', { s: limits.maxSeconds }));
  const start = await post<{ assetId: string; uploadUrl: string }>(`/seller/products/${productId}/video/upload`, {
    mimeType: type, sizeBytes: file.size, durationSeconds: Math.round(meta.duration * 1000) / 1000, fileName: file.name.slice(0, 200),
  });
  await putFile(start.uploadUrl, file, type, onProgress, signal);
  const form = new FormData();
  form.append('assetId', start.assetId);
  if (meta.width > 0) form.append('width', String(meta.width));
  if (meta.height > 0) form.append('height', String(meta.height));
  if (poster) form.append('poster', poster, poster.type === 'image/webp' ? 'poster.webp' : 'poster.jpg');
  return upload<ProductVideo>(`/seller/products/${productId}/video/complete`, form);
}
