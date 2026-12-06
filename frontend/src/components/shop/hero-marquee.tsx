import Link from 'next/link';
import { ProductImage } from '@/components/shop/product-card';
import { cn } from '@/lib/utils';

type HeroProduct = { id: string; slug: string; title: string; imageUrl?: string | null };

/** Seconds each product takes to cross its own width: slow enough to recognise it. */
const SECONDS_PER_ITEM = 3.2;
/** One half of the loop needs enough photos to be wider than the hero (up to ~1900 px screens), or a gap would show. */
const MIN_PER_HALF = 12;

/**
 * Hero product strip: the photos slide to the left in a loop, without frame or background. Photos with a white
 * background lose it against the hero's light gradient: the strip as a whole is multiplied onto what is behind it
 * (on each photo the blend would see only the moving track, which has no background). Transparent PNGs show as
 * they are. Pauses on hover/focus and stays still for visitors who ask for reduced motion.
 * Place it straight on a light background: a wrapper that starts a stacking context (z-index, opacity, transform,
 * filter) would hide that background from the blend.
 */
export function HeroMarquee({ items, className, imageClassName = 'size-32 sm:size-36' }: { items: HeroProduct[]; className?: string; imageClassName?: string }) {
  const photos = items.filter((p) => p.imageUrl);
  if (!photos.length) return null;
  const half: HeroProduct[] = [];
  while (half.length < Math.max(MIN_PER_HALF, photos.length)) half.push(...photos);
  const duration = `${Math.round(half.length * SECONDS_PER_ITEM)}s`;
  return (
    <div className={cn('hero-marquee overflow-hidden mix-blend-multiply', className)} data-hero-marquee>
      <ul className="hero-marquee-track flex w-max items-center" style={{ '--hero-marquee-duration': duration } as React.CSSProperties}>
        {[...half, ...half].map((p, i) => (
          // The second half repeats the first for the loop: hidden from screen readers and from the tab order.
          <li key={`${p.id}-${i}`} className="shrink-0 px-1 sm:px-2" aria-hidden={i >= photos.length || undefined}>
            <Link href={`/producto/${p.slug}`} title={p.title} tabIndex={i >= photos.length ? -1 : undefined} className="block cursor-pointer rounded-lg transition-transform duration-300 hover:-translate-y-1 focus-visible:outline-2 focus-visible:outline-brand-600">
              <ProductImage src={p.imageUrl} alt={i >= photos.length ? '' : p.title} className={cn('object-contain', imageClassName)} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
