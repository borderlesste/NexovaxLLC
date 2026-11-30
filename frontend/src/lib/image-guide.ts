'use client';
import { usePublicConfig } from './config';

/** Admin → Configuración → General → Catálogo: photo size guide for sellers (pixels). */
export interface ImageGuide { recommendedWidth: number; recommendedHeight: number; minWidth: number; minHeight: number }

export function useImageGuide(): ImageGuide | null {
  const g = usePublicConfig()?.imageGuide;
  return g && [g.recommendedWidth, g.recommendedHeight, g.minWidth, g.minHeight].every((n) => Number(n) > 0) ? g : null;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Width:height as small whole numbers (1500×1200 → "5:4"), else a decimal ("1.33:1"). */
export function ratioLabel(w: number, h: number) {
  const d = gcd(w, h);
  if (w / d <= 21 && h / d <= 21) return `${w / d}:${h / d}`;
  return `${(Math.round((w / h) * 100) / 100).toString()}:1`;
}

export const isLowRes = (g: ImageGuide, w: number, h: number) => w < g.minWidth || h < g.minHeight;

/** Proportion more than 15% away from the recommended one (the photo will show extra margins or crop). */
export const isOffRatio = (g: ImageGuide, w: number, h: number) =>
  Math.abs(w / h / (g.recommendedWidth / g.recommendedHeight) - 1) > 0.15;

/** Pixel size of an image file chosen for upload; null when the browser cannot read it. */
export async function fileImageSize(file: File): Promise<{ w: number; h: number } | null> {
  try {
    const b = await createImageBitmap(file);
    const size = { w: b.width, h: b.height };
    b.close();
    return size;
  } catch {
    return null;
  }
}

/** Admin → Configuración → General → Catálogo: WebP conversion before upload (null = off / not configured). */
export interface ImageCompression { enabled: boolean; maxSide: number; quality: number }

export function useImageCompression(): ImageCompression | null {
  const c = usePublicConfig()?.imageCompression;
  return c?.enabled && c.maxSide > 0 && c.quality > 0 ? c : null;
}

const COMPRESSIBLE = /^image\/(jpeg|png|webp|avif)$/;

/**
 * Converts a photo to WebP in the browser, scaled down so its longest side is at most `maxSide`
 * (never enlarged; EXIF orientation applied). Keeps the original when the browser cannot do it or the
 * result is not smaller, so a compression problem never blocks an upload.
 */
export async function compressImage(file: File, c: ImageCompression): Promise<File> {
  if (!COMPRESSIBLE.test(file.type)) return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, c.maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/webp', c.quality / 100));
    // Some browsers silently fall back to PNG when they cannot encode WebP.
    if (!blob || blob.type !== 'image/webp') return file;
    if (blob.size >= file.size && scale === 1) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: 'image/webp', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
