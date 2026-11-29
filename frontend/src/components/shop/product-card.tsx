'use client';
import Link from 'next/link';
import { Heart, ImageOff, ShoppingCart, Star, Store } from 'lucide-react';
import { useState } from 'react';
import { money, cn } from '@/lib/utils';
import { useToggleFavorite } from './hooks';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAddToCart } from './hooks';
import { t, getIntlLocale } from '@/lib/i18n';
import { usePublicConfig } from '@/lib/config';
import { AvailabilityLine } from './availability';
import { FlashCountdown } from './flash-countdown';

export interface ProductCardData {
  id: string;
  slug: string;
  title: string;
  price: string | null;
  compareAtPrice?: string | null;
  discountPercent?: number | null;
  imageUrl: string | null;
  rating: number;
  reviewCount: number;
  stock?: number;
  preorderAvailable?: boolean;
  affiliateCommissionEnabled?: boolean;
  /** Store's affiliate commission in percent (from its affiliate program). */
  affiliateRatePercent?: number | null;
  /** End of the store's running flash deal (countdown on the card). */
  flashEndsAt?: string | null;
  seller: { id: string; name: string; slug: string; verified?: boolean };
}

/** Widths the API resizes to (MEDIA_WIDTHS in backend/src/media/media.controller.ts). */
const MEDIA_WIDTHS = [160, 320, 480, 640, 960, 1280];
/** Product cards: 2 columns on phones up to 6 on wide screens. */
export const CARD_SIZES = '(min-width: 1280px) 15vw, (min-width: 1024px) 24vw, (min-width: 640px) 32vw, 48vw';

/**
 * Catalog image. Our own media (/api/media/<id>) gets a srcSet of resized copies so the browser downloads
 * only the size it shows; `sizes` says how wide it is displayed. `priority` is for the first, visible image.
 */
export type ImageFit = 'CONTAIN' | 'COVER';

/** Admin → Configuración → General → Catálogo: how product photos sit in product cards. Default: whole photo. */
export function useCardImageFit(): ImageFit {
  return usePublicConfig()?.cardImageFit === 'COVER' ? 'COVER' : 'CONTAIN';
}

/**
 * Product photo. Without `fit`, `className` decides (thumbnails: object-contain).
 * With `fit`, `className` sizes a frame: CONTAIN shows the whole photo, never cropped or stretched,
 * over a blurred copy of itself so the frame never looks empty; COVER fills the frame (may crop).
 */
export function ProductImage({ src, alt, className, sizes, priority, fit }: { src?: string | null; alt: string; className?: string; sizes?: string; priority?: boolean; fit?: ImageFit }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // Fixed-size thumbnails (size-10 … size-28) need only that many pixels; anything else is a card.
  const fixed = /(?:^|\s)size-(\d+)(?:\s|$)/.exec(className ?? '');
  sizes ??= fixed ? `${Number(fixed[1]) * 4}px` : CARD_SIZES;
  if (!src || src === failedSrc)
    return (
      <div className={cn('grid place-items-center bg-gradient-to-br from-brand-50 to-brand-100 text-brand-300', className)}>
        <ImageOff className="size-8" />
      </div>
    );
  const own = /^\/api\/media\/[0-9a-f-]{36}$/i.test(src);
  // Same URL and srcset for the backdrop, so the browser downloads the photo only once.
  const attrs = {
    src: own ? `${src}?w=640` : src,
    srcSet: own ? MEDIA_WIDTHS.map((w) => `${src}?w=${w} ${w}w`).join(', ') : undefined,
    sizes: own ? sizes : undefined,
    loading: priority ? ('eager' as const) : ('lazy' as const),
    decoding: 'async' as const,
  };
  const main = (cls: string) => (
    <img {...attrs} alt={alt} fetchPriority={priority ? 'high' : undefined} onError={() => setFailedSrc(src)} className={cls} />
  );
  if (!fit) return main(cn('object-contain', className));
  if (fit === 'COVER') return <div className={cn('overflow-hidden', className)}>{main('size-full object-cover')}</div>;
  return (
    <div className={cn('relative overflow-hidden bg-surface', className)}>
      <img {...attrs} alt="" aria-hidden="true" className="absolute inset-0 size-full scale-110 object-cover opacity-50 blur-xl" />
      {main('relative size-full object-contain')}
    </div>
  );
}

export function Stars({ value, count, countLabel, size = 'sm' }: { value: number; count?: number; countLabel?: string; size?: 'sm' | 'md' }) {
  const textClass = cn('text-muted', size === 'sm' ? 'text-xs' : 'text-sm');
  if (!value || count === 0) return <span className={textClass}>{t('Sin valoraciones')}</span>;

  return (
    <span className={cn('inline-flex items-center gap-1', textClass)}>
      <Star aria-hidden="true" className={cn('fill-amber-400 text-amber-400', size === 'sm' ? 'size-3.5' : 'size-4')} />
      <b className="font-semibold text-ink">{value.toFixed(1)}</b>
      {count !== undefined && <span>({count.toLocaleString(getIntlLocale())}{countLabel && ` ${countLabel}`})</span>}
    </span>
  );
}

export function ProductCard({ p, showAddToCart, isFavorite, hideSeller }: { p: ProductCardData; showAddToCart?: boolean; isFavorite?: boolean; /** Leave out the store name (e.g. home page; the product page shows the seller). */ hideSeller?: boolean }) {
  const { me } = useAuth();
  const canEarnCommission = p.affiliateCommissionEnabled === true && !me?.sellers.some((seller) => seller.id === p.seller.id);
  const fav = useToggleFavorite();
  const cart = useAddToCart();
  const [adding, setAdding] = useState(false);
  const quickAdd = async () => {
    setAdding(true);
    try {
      const d = await get(`/products/${p.slug}`);
      const v = d.variants.find((x: any) => x.stock > 0) ?? d.variants[0];
      if (d.variants.length > 1) {
        window.location.href = `/producto/${p.slug}`;
        return;
      }
      if (v) await cart.add(v.id, 1);
    } finally {
      setAdding(false);
    }
  };
  const fit = useCardImageFit();
  const out = p.stock !== undefined && p.stock <= 0;
  const upcoming = out && p.preorderAvailable;
  return (
    <div className="group card relative flex flex-col overflow-hidden p-2.5 transition hover:-translate-y-0.5 hover:shadow-lg">
      <button
        onClick={() => fav.toggle(p.id)}
        className="absolute right-4 top-4 z-10 grid size-8 place-items-center rounded-full bg-white/90 text-ink shadow-sm transition hover:text-brand-600"
        aria-label={t('Agregar a favoritos')}
      >
        <Heart className={cn('size-4', isFavorite && 'fill-brand-600 text-brand-600')} />
      </button>
      <Link href={`/producto/${p.slug}`} className="block">
        <div className="relative aspect-[5/4] overflow-hidden rounded-xl bg-surface">
          <ProductImage src={p.imageUrl} alt={p.title} fit={fit} className="size-full transition duration-300 group-hover:scale-105" />
          {p.discountPercent ? <span className="absolute left-2 top-2 rounded-md bg-brand-600 px-2 py-0.5 text-xs font-bold text-white">-{p.discountPercent}%</span> : null}
          {p.flashEndsAt && !out && <FlashCountdown endsAt={p.flashEndsAt} compact className="absolute bottom-2 left-2" />}
          {out && <span className={cn('absolute bottom-2 left-2 rounded-md px-2 py-0.5 text-xs font-semibold', upcoming ? 'bg-amber-100 text-amber-900' : 'bg-ink/80 text-white')}>
            {t(upcoming ? 'Próximamente en stock' : 'Agotado')}
          </span>}
        </div>
        <h3 className="mt-2 line-clamp-2 min-h-10 text-sm font-bold leading-5 text-ink">{p.title}</h3>
      </Link>
      {hideSeller ? (
        p.reviewCount > 0 && <div className="mt-1"><Stars value={p.rating} count={p.reviewCount} /></div>
      ) : (
        <div className="mt-1 flex items-center justify-between gap-2">
          <Link href={`/tienda/${p.seller.slug}`} className="flex min-w-0 items-center gap-1 text-xs text-muted hover:text-brand-700">
            <Store className="size-3.5 shrink-0" /> <span className="truncate">{p.seller.name}</span>
          </Link>
          {p.reviewCount > 0 && <span className="shrink-0"><Stars value={p.rating} count={p.reviewCount} /></span>}
        </div>
      )}
      <AvailabilityLine productId={p.id} className="mt-1" />
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="whitespace-nowrap text-lg font-extrabold">{p.price ? money(p.price) : '—'}</span>
        {p.compareAtPrice && Number(p.compareAtPrice) > Number(p.price) && <span className="whitespace-nowrap text-xs text-muted line-through">{money(p.compareAtPrice)}</span>}
      </div>
      {canEarnCommission && (
        <Badge tone="green" className="mt-1.5 self-start whitespace-normal">{p.affiliateRatePercent ? t('Gana {r}% de comisión al compartir', { r: p.affiliateRatePercent.toLocaleString(getIntlLocale()) }) : t('Gana comisión al compartir')}</Badge>
      )}
      {showAddToCart && (
        // mt-auto keeps the button on the card's bottom edge so buttons line up across a row.
        <div className="mt-auto pt-2">
          {upcoming ? (
            <Button asChild size="sm" className="w-full" variant="secondary"><Link href={`/producto/${p.slug}`}>{t('Ver preorden')}</Link></Button>
          ) : (
            <Button size="sm" className="w-full" onClick={quickAdd} loading={adding} disabled={out}>
              <ShoppingCart /> {out ? t('Agotado') : t('Añadir al carrito')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function ProductGrid({ items, showAddToCart, hideSeller, cols = 'lg:grid-cols-6', gap = 'gap-3 md:gap-4' }: { items: ProductCardData[]; showAddToCart?: boolean; hideSeller?: boolean; cols?: string; gap?: string }) {
  return (
    <div className={cn('grid grid-cols-2 sm:grid-cols-3', gap, cols)}>
      {items.map((p) => (
        <ProductCard key={p.id} p={p} showAddToCart={showAddToCart} hideSeller={hideSeller} />
      ))}
    </div>
  );
}
