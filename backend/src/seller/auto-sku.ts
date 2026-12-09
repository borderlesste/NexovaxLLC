import { randomInt } from 'node:crypto';

/**
 * Automatic SKUs for variants the seller leaves without one: «ZAP-7K2Q» for a single-variant product,
 * «ZAP-7K2Q-NEG», «ZAP-7K2Q-BLA-40»… for its variants. The stem (3 letters of the product name + a
 * 4-character code) is shared by all the variants of a product; SellerService makes sure it is not
 * used by another product of the store and that every SKU is unique (uq_product_variants_seller_sku).
 */

/** Letters and digits only, no accents, upper case: «Ñandú» → «NANDU». */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').trim();

/** Without 0/O and 1/I, so a SKU read aloud or copied by hand is not mistaken. */
const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Three letters of the product name (its first word, or the first ones that have letters); «PRD» if none. */
export function skuPrefix(title: string): string {
  const words = plain(title).split(/\s+/).filter((w) => /[A-Z]/.test(w));
  const p = (words[0] ?? '').replace(/[0-9]/g, '').slice(0, 3);
  return p.length >= 2 ? p : 'PRD';
}

export function skuCode(): string {
  return Array.from({ length: 4 }, () => CODE[randomInt(CODE.length)]).join('');
}

/** One option value in a SKU: numbers whole (talla 38 → 38), one word → 3 letters, several → «AZUC» (Azul claro). */
export function skuValue(value: string): string {
  const v = plain(value);
  if (/^\d+$/.test(v.replace(/\s+/g, ''))) return v.replace(/\s+/g, '').slice(0, 6);
  const words = v.split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return words[0].slice(0, 3);
  return (words[0].slice(0, 3) + words.slice(1).map((w) => w[0]).join('')).slice(0, 6);
}

/** The variant part: its option values in order, joined with hyphens. */
export const skuSuffix = (values: string[]) => values.map(skuValue).filter(Boolean).join('-');

/** A stem made by this generator (so a product's later variants reuse it): «ZAP-7K2Q». */
export function ownStem(sku: string): string | null {
  const m = /^([A-Z]{2,3}-[A-Z0-9]{4})(?:-|$)/.exec(sku);
  return m ? m[1] : null;
}
