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
