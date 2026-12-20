'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { put, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { isColorOption } from '@/lib/variant-words';

type SavedVariant = { id: string; sku: string; status?: string; optionValues: Record<string, string> };
type SavedOption = { name: string; values: { label: string; swatch?: string | null }[] };
type SellerProduct = { media: { id: string; variantId: string | null }[]; slug: string };

/** The color option, named like the API names it (a color word or values with swatches). */
export const colorOptionName = (options: SavedOption[]) =>
  options.find((o) => isColorOption(o.name) || o.values.some((v) => v.swatch))?.name;

/**
 * Photos with no color, on a product sold in two or more colors: the store can't tell which color they
 * show, so moving through them keeps the last color chosen. Empty when the product has fewer than two colors.
 */
export function photosWithoutColor<M extends { id: string; variantId: string | null }>(media: M[], variants: SavedVariant[], options: SavedOption[]): M[] {
  const color = colorOptionName(options);
  if (!color) return [];
  const live = variants.filter((v) => !v.status || v.status === 'ACTIVE');
  const colors = new Set(live.map((v) => v.optionValues[color]).filter(Boolean));
  if (colors.size < 2) return [];
  const liveIds = new Set(live.map((v) => v.id));
  return media.filter((m) => !m.variantId || !liveIds.has(m.variantId));
}

/**
 * Which variants a photo belongs to. With a color option the seller picks a color: the store shows
 * the photo for every size of that color (it is saved on one live variant of the color). Without
 * one, the seller picks a single variant as before.
 */
export function MediaVariantSelect({ productId, mediaId, variantId, variants, options = [] }: {
  productId: string;
  mediaId: string;
  variantId: string | null;
  variants: SavedVariant[];
  options?: SavedOption[];
}) {
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (next: string) => put<SellerProduct>(`/seller/products/${productId}/media/${mediaId}/variant`, { variantId: next || null }),
    onSuccess: (saved) => {
      const photo = saved.media.find((m) => m.id === mediaId);
      if (photo) {
        qc.setQueryData<SellerProduct>(['seller-product', productId], (current) =>
          current ? { ...current, media: current.media.map((m) => m.id === mediaId ? { ...m, variantId: photo.variantId } : m) } : saved);
      }
      qc.invalidateQueries({ queryKey: ['product', saved.slug] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  if (!variantId && !variants.some((v) => Object.keys(v.optionValues).length)) return null;
  const linkedId = update.isPending ? update.variables : variantId ?? '';
  const select = 'mt-1 block w-full min-w-0 rounded border border-line bg-white py-1 text-ink';

  const color = colorOptionName(options);
  if (color) {
    const live = (v: SavedVariant) => !v.status || v.status === 'ACTIVE';
    // The variant a color's photo is saved on: its first live variant (the API only links live ones).
    const variantOf = (label: string) => variants.find((v) => v.optionValues[color] === label && live(v));
    const colors = (options.find((o) => o.name === color)?.values.map((v) => v.label) ?? []).filter((label) => variantOf(label));
    const current = variants.find((v) => v.id === linkedId)?.optionValues[color] ?? '';
    return (
      <label className="block bg-white p-1.5 text-xs">
        <span className="font-semibold">{t('Color de la foto')}</span>
        <select value={current} disabled={update.isPending} onChange={(e) => update.mutate(e.target.value ? variantOf(e.target.value)?.id ?? '' : '')}
          className={select} data-media-color>
          <option value="">{t('Todos los colores')}</option>
          {colors.map((label) => <option key={label} value={label}>{label}</option>)}
        </select>
      </label>
    );
  }
  return (
    <label className="block bg-white p-1.5 text-xs">
      <span className="font-semibold">{t('Variante de la foto')}</span>
      <select value={linkedId} disabled={update.isPending} onChange={(e) => update.mutate(e.target.value)} className={select}>
        <option value="">{t('Todas las variantes')}</option>
        {variants.map((v) => <option key={v.id} value={v.id}>{[...Object.values(v.optionValues), v.sku].filter(Boolean).join(' · ')}</option>)}
      </select>
    </label>
  );
}
