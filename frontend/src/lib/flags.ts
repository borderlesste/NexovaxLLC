'use client';
import { useEffect, useState } from 'react';

/** Flag emoji of a two-letter country code (regional indicator symbols): "US" → 🇺🇸. */
export const flagEmoji = (cc: string) =>
  /^[A-Za-z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65)) : '';

let supported: boolean | undefined;

/**
 * Whether this device draws flag emojis. Windows doesn't: it shows the two letters ("US"), which reads as a
 * glitch next to the country name, so there the flag is left out. Drawn once on a tiny canvas: a real flag
 * has colour, the letter fallback is black and white.
 */
function detect() {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 20;
    const x = c.getContext('2d', { willReadFrequently: true });
    if (!x) return false;
    x.textBaseline = 'top';
    x.font = '16px sans-serif';
    x.fillText(flagEmoji('US'), 0, 0);
    const d = x.getImageData(0, 0, 20, 20).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (Math.abs(d[i] - d[i + 1]) > 20 || Math.abs(d[i + 1] - d[i + 2]) > 20)) return true;
    return false;
  } catch {
    return false;
  }
}

/** False on the server and until checked, so the first render matches the server's (no flags). */
export function useFlagEmoji() {
  const [ok, setOk] = useState(supported ?? false);
  useEffect(() => {
    supported ??= detect();
    setOk(supported);
  }, []);
  return ok;
}
