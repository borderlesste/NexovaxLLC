'use client';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Heart, Maximize2, Play } from 'lucide-react';
import { useToggleFavorite } from '@/components/shop/hooks';
import { ProductImage } from '@/components/shop/product-card';
import { ShareButton } from '@/components/shop/share-button';
import { Dialog } from '@/components/ui/misc';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { videoDuration, type ProductVideo } from '@/lib/product-video';

type Photo = { url: string; alt?: string | null; variantId?: string | null };
type GalleryProduct = { id: string; slug: string; title: string; images: Photo[]; video?: ProductVideo | null; isFavorite?: boolean };

/**
 * `photoUrl` is the photo on screen: the one the shopper moved to, else the photo of the selected color.
 * Every move (arrows, thumbnails, zoom) goes through `onShow`, so the page can select the photo's color.
 */
export function ProductGallery({ product, photoUrl, onShow }: {
  product: GalleryProduct;
  photoUrl?: string;
  onShow: (url: string) => void;
}) {
  const { images, title } = product;
  const video = product.video ?? null;
  const [zoom, setZoom] = useState(false);
  // The video is the last item of the gallery; it only downloads when the shopper taps it.
  const [onVideo, setOnVideo] = useState(!images.length && !!video);
  // Choosing a color on the page shows its photo, also while the video is on screen.
  const lastPhoto = useRef(photoUrl);
  useEffect(() => {
    if (photoUrl !== lastPhoto.current && images.length) setOnVideo(false);
    lastPhoto.current = photoUrl;
  }, [photoUrl, images.length]);
  // The product page always shows the whole photo (collar, soles, straps…); the «cover» crop is only for cards.
  const fit = 'CONTAIN' as const;
  const fav = useToggleFavorite();

  const current = images.find((im) => im.url === photoUrl) ?? images[0];
  const index = current ? images.indexOf(current) : 0;
  const multiple = images.length + (video ? 1 : 0) > 1;
  const show = (url: string) => {
    setOnVideo(false);
    onShow(url);
  };
  // Arrows walk the photos and then the video (when there is one), and wrap around.
  const move = (step: number) => {
    const total = images.length + (video ? 1 : 0);
    const next = ((onVideo ? images.length : index) + step + total) % total;
    if (video && next === images.length) {
      setZoom(false);
      setOnVideo(true);
    }
    else show(images[next].url);
  };
  const position = (i: number) => t('Foto {i} de {n}', { i: i + 1, n: images.length });
  const arrows = multiple && (
    <div className="pointer-events-none absolute inset-x-2 top-1/2 flex -translate-y-1/2 justify-between">
      <button type="button" onClick={() => move(-1)} aria-label={t('Foto anterior')} className="pointer-events-auto grid size-10 place-items-center rounded-full border border-black/10 bg-white/95 text-ink shadow hover:bg-white">
        <ChevronLeft aria-hidden className="size-5" />
      </button>
      <button type="button" onClick={() => move(1)} aria-label={t('Foto siguiente')} className="pointer-events-auto grid size-10 place-items-center rounded-full border border-black/10 bg-white/95 text-ink shadow hover:bg-white">
        <ChevronRight aria-hidden className="size-5" />
      </button>
    </div>
  );

  return (
    <section aria-label={t('Fotos del producto')} className="min-w-0">
      <div className="card relative overflow-hidden bg-surface">
        {onVideo && video ? (
          <video key={video.url} src={video.url} poster={video.posterUrl ?? undefined} controls autoPlay playsInline preload="none"
            aria-label={t('Video del producto')} className="aspect-[5/4] w-full bg-black object-contain" data-product-video />
        ) : (
          <ProductImage src={current?.url} alt={current?.alt || title} sizes="(min-width: 1400px) 680px, (min-width: 1024px) 50vw, 100vw" priority fit={fit} className="aspect-[5/4] w-full" />
        )}
        <div className="absolute right-3 top-3 flex gap-2">
          <button type="button" onClick={() => fav.toggle(product.id)} aria-pressed={!!product.isFavorite} aria-label={t('Favorito')} className="grid size-10 place-items-center rounded-full bg-white shadow">
            <Heart className={cn('size-5', product.isFavorite && 'fill-brand-600 text-brand-600')} />
          </button>
          <ShareButton product={product} iconOnly className="size-10" />
        </div>
        {arrows}
        {multiple && !onVideo && images.length > 0 && <span aria-live="polite" aria-atomic="true" className="absolute bottom-3 left-3 rounded-full bg-black/65 px-2.5 py-1 text-xs font-semibold text-white">{position(index)}</span>}
        {current && !onVideo && (
          <button type="button" onClick={() => setZoom(true)} aria-label={t('Ampliar')} className="absolute bottom-3 right-3 grid size-10 place-items-center rounded-full bg-white shadow">
            <Maximize2 className="size-4" />
          </button>
        )}
      </div>
      {multiple && (
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {images.map((im, i) => (
            <button type="button" key={im.url} onClick={() => show(im.url)} aria-label={position(i)} aria-pressed={!onVideo && i === index} className={cn('size-14 shrink-0 overflow-hidden rounded-lg border-2 sm:size-16', !onVideo && i === index ? 'border-brand-600' : 'border-line')}>
              <ProductImage src={im.url} alt="" sizes="64px" fit={fit} className="size-full" />
            </button>
          ))}
          {video && (
            <button type="button" onClick={() => setOnVideo(true)} aria-label={t('Ver video ({d})', { d: videoDuration(video.durationSeconds) })} aria-pressed={onVideo}
              className={cn('relative size-14 shrink-0 overflow-hidden rounded-lg border-2 bg-black sm:size-16', onVideo ? 'border-brand-600' : 'border-line')} data-video-thumb>
              {video.posterUrl && <img src={video.posterUrl} alt="" loading="lazy" className="size-full object-cover opacity-80" />}
              <span className="absolute inset-0 grid place-items-center"><span className="grid size-7 place-items-center rounded-full bg-white/90 text-ink shadow"><Play aria-hidden className="ml-0.5 size-3.5 fill-current" /></span></span>
              <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">{videoDuration(video.durationSeconds)}</span>
            </button>
          )}
        </div>
      )}
      <Dialog open={zoom} onOpenChange={setZoom} title={title} size="xl">
        <div className="relative">
          <ProductImage src={current?.url} alt={current?.alt || title} sizes="100vw" className="mx-auto h-[65vh] w-full object-contain" />
          {arrows}
        </div>
        {multiple && <p aria-live="polite" className="mt-1 text-center text-sm text-muted">{position(index)}</p>}
      </Dialog>
    </section>
  );
}
