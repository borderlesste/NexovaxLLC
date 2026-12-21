'use client';
import { useEffect, useRef, useState } from 'react';
import * as RDialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Heart, Maximize2, Play, X } from 'lucide-react';
import { useToggleFavorite } from '@/components/shop/hooks';
import { ProductImage } from '@/components/shop/product-card';
import { ShareButton } from '@/components/shop/share-button';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { videoDuration, type ProductVideo } from '@/lib/product-video';

type Photo = { url: string; alt?: string | null; variantId?: string | null };

/**
 * Horizontal swipe on touch screens: calls `onSwipe(+1)` (finger to the left → next) or `onSwipe(-1)`. Vertical
 * movement and pinches are left to the browser (scroll and zoom). `swiped()` is true right after a swipe, so the
 * tap handler on the same element can ignore the click some browsers still fire.
 */
function useSwipe(onSwipe: (step: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const last = useRef(0);
  return {
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        start.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
      },
      onTouchEnd: (e: React.TouchEvent) => {
        const s0 = start.current;
        start.current = null;
        if (!s0 || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - s0.x;
        const dy = e.changedTouches[0].clientY - s0.y;
        if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        last.current = Date.now();
        onSwipe(dx < 0 ? 1 : -1);
      },
      onTouchCancel: () => { start.current = null; },
    },
    swiped: () => Date.now() - last.current < 400,
  };
}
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
  // The full-screen viewer only walks the photos (the video plays in the gallery).
  const movePhoto = (step: number) => {
    if (images.length < 2) return;
    show(images[(index + step + images.length) % images.length].url);
  };
  const mainSwipe = useSwipe((step) => (multiple ? move(step) : undefined));
  const viewerSwipe = useSwipe(movePhoto);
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
          // Tap the photo to open it full screen; swipe sideways to change photo.
          <button type="button" onClick={() => { if (current && !mainSwipe.swiped()) setZoom(true); }} {...mainSwipe.handlers}
            aria-label={t('Ver la foto en pantalla completa')} className="block w-full cursor-zoom-in touch-pan-y" data-gallery-main>
            <ProductImage src={current?.url} alt={current?.alt || title} sizes="(min-width: 1400px) 680px, (min-width: 1024px) 50vw, 100vw" priority fit={fit} className="aspect-[5/4] w-full" />
          </button>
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
      <RDialog.Root open={zoom && !!current} onOpenChange={setZoom}>
        <RDialog.Portal>
          <RDialog.Overlay className="fixed inset-0 z-[100] bg-black" />
          <RDialog.Content aria-describedby={undefined} onKeyDown={(e) => { if (e.key === 'ArrowRight') movePhoto(1); else if (e.key === 'ArrowLeft') movePhoto(-1); }} className="fixed inset-0 z-[101] flex flex-col text-white outline-none" data-photo-viewer>
            <RDialog.Title className="sr-only">{title}</RDialog.Title>
            <div className="flex items-center justify-between gap-3 px-3 py-2 sm:px-5">
              <span aria-live="polite" className="text-sm font-semibold">{images.length > 1 ? position(index) : ''}</span>
              <RDialog.Close aria-label={t('Cerrar')} className="grid size-11 place-items-center rounded-full bg-white/15 hover:bg-white/25">
                <X className="size-6" />
              </RDialog.Close>
            </div>
            <div className="relative min-h-0 flex-1 touch-pan-y select-none" {...viewerSwipe.handlers}>
              {current && <img key={current.url} src={current.url} alt={current.alt || title} className="absolute inset-0 m-auto max-h-full max-w-full object-contain" draggable={false} />}
              {images.length > 1 && (
                <div className="pointer-events-none absolute inset-x-2 top-1/2 hidden -translate-y-1/2 justify-between sm:flex">
                  <button type="button" onClick={() => movePhoto(-1)} aria-label={t('Foto anterior')} className="pointer-events-auto grid size-12 place-items-center rounded-full bg-white/15 hover:bg-white/25"><ChevronLeft className="size-6" /></button>
                  <button type="button" onClick={() => movePhoto(1)} aria-label={t('Foto siguiente')} className="pointer-events-auto grid size-12 place-items-center rounded-full bg-white/15 hover:bg-white/25"><ChevronRight className="size-6" /></button>
                </div>
              )}
            </div>
            {images.length > 1 && (
              <div className="flex justify-center gap-2 overflow-x-auto px-3 py-3">
                {images.map((im, i) => (
                  <button type="button" key={im.url} onClick={() => show(im.url)} aria-label={position(i)} aria-pressed={i === index}
                    className={cn('size-12 shrink-0 overflow-hidden rounded-lg border-2 bg-white', i === index ? 'border-white' : 'border-transparent opacity-60')}>
                    <img src={im.url} alt="" loading="lazy" className="size-full object-contain" />
                  </button>
                ))}
              </div>
            )}
          </RDialog.Content>
        </RDialog.Portal>
      </RDialog.Root>
    </section>
  );
}
