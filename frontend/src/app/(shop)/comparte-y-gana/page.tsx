import { Handshake, Info, Link2, Search, Share2, Wallet } from 'lucide-react';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { ServerErrorBox } from '@/components/ui/server-error';
import { ProductGrid, type ProductCardData } from '@/components/shop/product-card';
import { getServerLocale, getT } from '@/lib/i18n/server';
import { pageMetadata } from '@/lib/seo';
import { serverGet } from '@/lib/server-api';
import { ShareEarnActions } from './share-earn-actions';

export async function generateMetadata() {
  const t = await getT();
  return pageMetadata({
    title: t('Comparte y gana'),
    description: t('Comparte enlaces de productos de NEXOVAX y gana una comisión por cada compra. Sin costo, sin inventario y sin reclutar a nadie.'),
    path: '/comparte-y-gana',
  });
}

const STEPS = [
  [Search, 'Elige un producto', 'Busca productos con la etiqueta de comisión: son de tiendas con programa de afiliados activo.'],
  [Link2, 'Obtén tu enlace', 'En la página del producto pulsa «Obtener mi enlace». Necesitas una cuenta gratuita.'],
  [Share2, 'Compártelo', 'Por WhatsApp, redes sociales o donde quieras. Si alguien compra en esa tienda dentro del plazo, la venta es tuya.'],
  [Wallet, 'Cobra tu comisión', 'Queda pendiente hasta la entrega y el plazo de devolución; luego te la pagamos por PayPal, Wise, Payoneer, Zelle, Skrill o banco.'],
] as const;

const FACTS = [
  'Cada tienda decide su porcentaje y cuántos días vale tu enlace; lo ves en la página del producto antes de compartir.',
  'La comisión la paga la tienda, no el comprador: el precio es el mismo con o sin tu enlace.',
  'Si el pedido se cancela o se devuelve, la comisión se revierte.',
  'No puedes ganar comisión con productos de tu propia tienda.',
] as const;

type Listing = { items: ProductCardData[]; total: number };

/**
 * «Comparte y gana» (hero button, Admin → Portada): explains the store affiliate programs that already exist
 * (Vendedor → Afiliados) and lists the products that pay a commission, best rate first. Nothing here is
 * promised that the data does not back: the top rate comes from the first product of that listing.
 */
export default async function ShareAndEarnPage() {
  const t = await getT();
  const locale = await getServerLocale();
  const numLocale = ({ es: 'es-US', en: 'en-US', fr: 'fr-FR', ht: 'fr-HT', pt: 'pt-BR' } as const)[locale];
  const [list, help] = await Promise.all([
    serverGet<Listing>('/products?affiliate=true&sort=commission&pageSize=12', 60),
    serverGet<{ affiliates?: { payoutMinimum: number | null; currency: string } }>('/help', 60),
  ]);
  const minimum = help?.affiliates?.payoutMinimum;
  const items = list?.items ?? [];
  const top = items[0]?.affiliateRatePercent ?? null;
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-6 lg:px-8" data-share-earn>
      <Breadcrumbs items={[{ label: t('Comparte y gana') }]} />
      <section className="mt-4 rounded-3xl bg-gradient-to-r from-pink-50 to-brand-50 p-8 sm:p-10">
        <p className="inline-flex items-center gap-1.5 rounded-lg bg-white/70 px-2.5 py-1 text-xs font-semibold text-pink-700"><Handshake className="size-3.5" /> {t('Programa de afiliados')}</p>
        <h1 className="mt-3 text-3xl font-extrabold sm:text-4xl">{t('Comparte y gana')}</h1>
        <p className="mt-2 max-w-2xl text-lg text-muted" data-share-earn-lead>
          {top
            ? t('Gana hasta {r} % de comisión compartiendo enlaces de productos. Empiezas con $0: sin inventario, sin cuotas y sin reclutar a nadie.', { r: new Intl.NumberFormat(numLocale).format(top) })
            : t('Gana comisiones compartiendo enlaces de productos. Empiezas con $0: sin inventario, sin cuotas y sin reclutar a nadie.')}
        </p>
        <ShareEarnActions />
      </section>

      <section className="mt-8">
        <h2 className="text-2xl font-bold">{t('Cómo funciona')}</h2>
        <ol className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(([Icon, title, body], i) => (
            <li key={title} className="card p-5">
              <span className="flex size-10 items-center justify-center rounded-xl bg-pink-50 text-pink-700"><Icon className="size-5" /></span>
              <p className="mt-3 font-bold">{i + 1}. {t(title)}</p>
              <p className="mt-1 text-sm text-muted">{t(body)}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-8">
        <h2 className="text-2xl font-bold">{t('Productos que pagan comisión')}</h2>
        {items.length ? (
          <>
            <p className="mt-1 text-sm text-muted">{t('Mayor comisión primero. Abre uno y pulsa «Obtener mi enlace».')}</p>
            <div className="mt-4"><ProductGrid items={items} cols="lg:grid-cols-4" /></div>
          </>
        ) : !list ? (
          <div className="mt-3"><ServerErrorBox message="No pudimos cargar los productos que pagan comisión. Suele ser algo temporal." /></div>
        ) : (
          <p className="mt-2 rounded-xl bg-surface p-5 text-sm text-muted" data-share-earn-empty>
            {t('Por ahora ninguna tienda tiene el programa de afiliados activo. Vuelve pronto: en cuanto una tienda lo active, sus productos aparecerán aquí.')}
          </p>
        )}
      </section>

      <section className="mt-8 card p-6">
        <h2 className="text-xl font-bold">{t('Lo que debes saber')}</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {FACTS.map((f) => <li key={f} className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0 text-muted" /> {t(f)}</li>)}
          {!!minimum && <li className="flex gap-2" data-share-earn-minimum><Info className="mt-0.5 size-4 shrink-0 text-muted" /> {t('Te pagamos cuando juntas al menos {a} disponibles. Lo que no llega al mínimo no se pierde: se sigue acumulando.', { a: new Intl.NumberFormat(numLocale, { style: 'currency', currency: help!.affiliates!.currency }).format(minimum) })}</li>}
        </ul>
      </section>
    </div>
  );
}
