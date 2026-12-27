'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Link2, Percent, Sparkles, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { get } from '@/lib/api';
import { shareUrl } from '@/lib/shares';
import type { EditorGoal } from '@/lib/stats-actions';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

/** Ids of the places of the editor a guide can lead to. */
export const EDITOR_SPOT = { price: 'editor-precio', media: 'editor-fotos', title: 'editor-titulo', short: 'editor-descripcion-corta', description: 'editor-descripcion', attributes: 'editor-atributos' } as const;

/** What the seller came to do, from `?ir=` (Estadísticas → Sugerencias). `close` also cleans the address, so a reload does not bring it back. */
export function useEditorGoal(): { goal: EditorGoal | null; close: () => void } {
  const v = useSearchParams().get('ir');
  return {
    goal: v === 'precio' || v === 'publicacion' ? v : null,
    close: () => window.history.replaceState(null, '', window.location.pathname),
  };
}

/**
 * Takes the seller to the price table once the product is on screen. Cards above it load on their own and push
 * it down, so it stays aligned for a moment, until the seller touches anything.
 */
export function useArriveAtPrice(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const align = () => document.getElementById(EDITOR_SPOT.price)?.scrollIntoView({ block: 'start' });
    const watch = new ResizeObserver(align);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, stop));
    };
    const timer = setTimeout(stop, 4000);
    events.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    align();
    watch.observe(document.body);
    return stop;
  }, [active]);
}

function goTo(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const field = el.matches('input, textarea');
  if (field) el.focus({ preventScroll: true });
  el.scrollIntoView({ block: field ? 'center' : 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function Box({ icon, title, onClose, children, ...rest }: { icon: React.ReactNode; title: string; onClose: () => void; children: React.ReactNode } & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  return (
    <section aria-label={title} className="rounded-xl border border-brand-200 bg-brand-50/60 p-4 text-sm" {...rest}>
      <div className="flex items-start gap-2">
        <span aria-hidden className="mt-0.5 text-brand-600 [&_svg]:size-4">{icon}</span>
        <h4 className="min-w-0 flex-1 font-bold text-ink">{title}</h4>
        <button type="button" onClick={onClose} aria-label={t('Cerrar')} className="-m-1 rounded-md p-1 text-muted hover:bg-white hover:text-ink"><X className="size-4" /></button>
      </div>
      {children}
    </section>
  );
}

/** «Cambiar precio u oferta»: the ways to lower the price, right above the price table. */
export function PriceGuide({ product, onClose }: { product: any; onClose: () => void }) {
  // Staff without the marketing area get a 403: the flash deal is simply not offered.
  const flash = useQuery({ queryKey: ['seller-flash-deals'], queryFn: () => get<any>('/seller/flash-deals'), retry: false }).data;
  const deal = flash?.items?.find((d: any) => d.productId === product.id && ['LIVE', 'SCHEDULED'].includes(d.state));
  const onSale = ['ACTIVE', 'OUT_OF_STOCK'].includes(product.status);
  const canFlash = product.status === 'ACTIVE' && !!flash?.rules && flash.rules.enabled !== false;
  if (deal)
    return (
      <Box icon={<Zap />} title={t('El precio está bloqueado por una oferta relámpago')} onClose={onClose} data-price-guide="locked">
        <p className="mt-2 text-ink/80">
          {deal.state === 'LIVE'
            ? t('Este producto tiene una oferta relámpago en curso (-{a} %). Podrás cambiar el precio cuando termine o si la terminas tú.', { a: deal.discountPercent })
            : t('Este producto tiene una oferta relámpago programada (-{a} %). Podrás cambiar el precio cuando termine o si la cancelas.', { a: deal.discountPercent })}
        </p>
        <Button asChild size="sm" variant="outline" className="mt-3"><Link href="/vendedor/ofertas-relampago"><Zap /> {t('Ver la oferta relámpago')}</Link></Button>
      </Box>
    );
  return (
    <Box icon={<Percent />} title={t('Cambia el precio o ponlo en oferta')} onClose={onClose} data-price-guide="open">
      <ul className="mt-2 list-disc space-y-1 pl-5 text-ink/80">
        <li><b>{t('Bajar el precio:')}</b> {t('cambia el valor de «Precio».')}</li>
        <li><b>{t('Ponerlo en oferta:')}</b> {t('escribe en «Precio anterior» el precio de antes y en «Precio» el nuevo, más bajo. El comprador verá el anterior tachado.')}</li>
        {canFlash && <li><b>{t('Oferta por tiempo limitado:')}</b> {t('crea una oferta relámpago; al terminar, el precio vuelve solo al normal.')}</li>}
      </ul>
      <p className="mt-2 text-xs text-muted">{t('Escribe el precio con sus centavos: para poner 80.00, teclea 8000.')}</p>
      {!product.taxClassPending && (onSale
        ? <p className="mt-1 text-xs text-muted">{t('Guarda con «Publicar»: si solo cambias el precio, se ve en la tienda al momento, sin pasar por revisión.')}</p>
        : product.status === 'PAUSED' && <p className="mt-1 text-xs text-muted">{t('Este producto está pausado: «Guardar borrador» guarda el precio sin volver a publicarlo.')}</p>)}
      {canFlash && (
        <Button asChild size="sm" variant="outline" className="mt-3"><Link href={`/vendedor/ofertas-relampago?producto=${product.id}`} target="_blank" data-price-guide-flash><Zap /> {t('Crear oferta relámpago')}</Link></Button>
      )}
    </Box>
  );
}

/** «Mejorar publicación»: how each part of the listing is today; each one leads to its field. */
export function ListingGuide({ product, form, photos, maxPhotos, attributes, moderation, onClose }: {
  product: any; form: { title: string; shortDescription: string; description: string }; photos: number; maxPhotos: number;
  attributes: { filled: number; total: number } | null; moderation: boolean; onClose: () => void;
}) {
  const live = ['ACTIVE', 'OUT_OF_STOCK'].includes(product.status);
  const chars = (n: number, max: number) => (n ? t('{a} de {b} caracteres', { a: n, b: max }) : null);
  const count = (n: number, max: number) => (n ? t('{a} de {b}', { a: n, b: max }) : null);
  const parts: [string, string, string | null][] = [
    [EDITOR_SPOT.media, t('Fotos'), count(photos, maxPhotos)],
    [EDITOR_SPOT.title, t('Título'), chars(form.title.trim().length, 140)],
    [EDITOR_SPOT.short, t('Descripción corta'), chars(form.shortDescription.trim().length, 300)],
    [EDITOR_SPOT.description, t('Descripción'), chars(form.description.trim().length, 5000)],
    ...(attributes ? [[EDITOR_SPOT.attributes, t('Atributos'), count(attributes.filled, attributes.total)] as [string, string, string | null]] : []),
  ];
  const copy = () => navigator.clipboard.writeText(shareUrl(product.slug)).then(() => toast.success(t('Enlace copiado.')), () => toast.error(t('No se pudo copiar el enlace.')));
  return (
    <Box icon={<Sparkles />} title={t('Mejora esta publicación')} onClose={onClose} data-listing-guide>
      <p className="mt-1 text-ink/80">{t('Así está hoy cada parte. Pulsa una para ir a ella.')}</p>
      <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {parts.map(([id, name, value]) => (
          <li key={id}>
            <button type="button" onClick={() => goTo(id)} className="flex w-full items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-left hover:border-brand-400" data-guide-part={id}>
              <span className="min-w-0 flex-1"><b>{name}</b><span className={cn('block text-xs', value ? 'text-muted' : 'font-semibold text-amber-700')}>{value ?? t('Falta')}</span></span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
            </button>
          </li>
        ))}
      </ul>
      {live && moderation && <p className="mt-3 text-xs font-medium text-amber-700">{t('Al cambiar fotos o textos, el producto pasa a revisión y deja de venderse hasta que se apruebe.')}</p>}
      {live && <Button size="sm" variant="outline" className="mt-3" onClick={copy} data-guide-copy><Link2 /> {t('Copiar enlace del producto')}</Button>}
    </Box>
  );
}
