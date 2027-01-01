'use client';
import { useAuth } from '@/lib/auth';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle, Check, Clock, Copy, CreditCard, Download, FileText, Headphones, MapPin, MessageSquare, Package, PackageCheck, Phone, RefreshCw, RotateCcw, Star, Store, Tag, Truck, User, Zap,
} from 'lucide-react';
import { countryName, t } from '@/lib/i18n';
import { cityLine } from '@/components/shop/geo-fields';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { paymentLabel } from '@/lib/moncash';
import { cn, fmtDate, fmtDateTime, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { Dialog, Empty } from '@/components/ui/misc';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { ProductImage } from '@/components/shop/product-card';
import { CancellationPanel, CancelPurchaseDialog } from './cancellation';
import { OrderIssuesCard } from './order-issues';
import { HubOrderPackage, isHubOrder } from '@/components/hubs/hub-order-package';
import { OrderLocalEquivalent } from '@/components/shop/local-price';

type Role = 'customer' | 'seller' | 'admin';

const STEP_ICONS: Record<string, typeof Check> = { CONFIRMED: Check, PREPARING: Package, SHIPPED: Truck, OUT_FOR_DELIVERY: Truck, DELIVERED: PackageCheck };
/** Store pickup: once shipped, what the seller registered (a carrier or label shipment is not a pickup); before, the buyer's choice. */
export const isStorePickup = (so: any) => (so?.shipments?.length ? so.shipments.every((s: any) => s.storePickup) : so?.shippingMethod?.code === 'PICKUP');
/** One line with the store's address: street (only sent for pickup), city, region and country. */
const pickupPlace = (o: any) => [o?.line1, o?.line2, cityLine(o ?? {})].filter(Boolean).join(' · ');
/** State of an order collected at the store: it never travels. */
const pickupTracking = (s: any) => (s.trackingStatus === 'DELIVERED' ? t('Retirado') : s.trackingStatus === 'RETURNED' ? t('No se retiró') : ['IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(s.trackingStatus) ? t('Listo para retirar') : undefined);
/** State of a parcel that goes through a Hub: nobody drives it to the buyer. */
const hubTracking = (s: string) => ({ IN_TRANSIT: t('En camino al Hub'), OUT_FOR_DELIVERY: t('Listo para retirar'), DELIVERED: t('Retirado en el Hub'), EXCEPTION: t('Incidencia con el paquete'), RETURNED: t('Devuelto a la tienda') })[s];
/** «Sentence · place · date»: a sentence followed by something else loses its final period. */
const joinDetail = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).map((p, i, all) => (i < all.length - 1 ? p!.replace(/\.$/, '') : p)).join(' · ');
/** A store part with an open or approved cancellation must not be prepared or shipped. */
const blocked = (so: any) => !!so.cancellation && ['REQUESTED', 'APPROVED', 'REFUNDED'].includes(so.cancellation.status);

export function OrderDetailView({ order, role, onChanged }: { order: any; role: Role; onChanged: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { can, sellerCan } = useAuth();
  const [shipFor, setShipFor] = useState<any>(null);
  const [trackFor, setTrackFor] = useState<any>(null);
  const [pickupFor, setPickupFor] = useState<any>(null);
  const [reviewFor, setReviewFor] = useState<any>(null);
  const [cancelFor, setCancelFor] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const first = order.sellerOrders[0]?.items[0];
  const allShipments = order.sellerOrders.flatMap((so: any) => so.shipments.map((s: any) => ({ ...s, seller: so.seller })));
  const events = allShipments
    .flatMap((s: any) => s.events.map((e: any) => ({ ...e, seller: s.seller.name })))
    .sort((a: any, b: any) => +new Date(b.at) - +new Date(a.at));
  // A notice of the carrier is not a movement of the package.
  const lastEvent = events.find((e: any) => !e.notice) ?? events[0];
  const pickupOrders = order.sellerOrders.filter(isStorePickup);
  const allPickup = pickupOrders.length > 0 && pickupOrders.length === order.sellerOrders.length;
  const hubOrders = order.sellerOrders.filter(isHubOrder);
  // Nothing travels to the buyer's address: every store part is collected at the store or at a Hub.
  const noDelivery = order.sellerOrders.length > 0 && pickupOrders.length + hubOrders.length === order.sellerOrders.length;
  const noPickupPlace = role === 'customer' ? t('La tienda te indicará la dirección.') : '—';

  const act = async (key: string, fn: () => Promise<any>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      onChanged();
      qc.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const contactSeller = async (so: any) => {
    try {
      const r = await post('/conversations', { orderId: order.id, sellerId: so.seller.id, message: t('Hola, tengo una consulta sobre mi pedido {n}.', { n: order.number }) });
      router.push(`/cuenta/mensajes?c=${r.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success(t('Copiado.')));

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-5">
        {/* summary */}
        <div className="card grid grid-cols-1 gap-5 p-5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="flex gap-4">
            <ProductImage src={first?.imageUrl} alt={first?.title ?? ''} className="size-28 shrink-0 rounded-2xl bg-surface" />
            <div className="min-w-0 space-y-1.5 text-sm">
              <p className="text-xl font-extrabold">{first?.title ?? t('Pedido')}{order.sellerOrders.reduce((a: number, s: any) => a + s.items.length, 0) > 1 ? t(' y más') : ''}</p>
              {role === 'customer' && <p className="inline-flex items-center gap-2 rounded-lg bg-brand-50 px-2 py-1 font-bold text-brand-700">{t('Pedido:')}{' '}{order.number} <button onClick={() => copy(order.number)} aria-label={t('Copiar')}><Copy className="size-4" /></button></p>}
              <p className="flex items-center gap-2"><Store className="size-4 text-muted" /> {t('Vendedor:')}{' '}<span className="font-semibold text-brand-700">{order.sellerOrders.map((s: any) => s.seller.name).join(', ')}</span></p>
              <p className="flex items-center gap-2"><User className="size-4 text-muted" /> {t('Comprador:')}{' '}{order.customer.name}</p>
              <p className="flex items-center gap-2"><Clock className="size-4 text-muted" /> {t('Fecha de compra:')}{' '}{fmtDateTime(order.placedAt)}</p>
            </div>
          </div>
          <div className="space-y-2 border-line text-sm md:border-l md:pl-5">
            {order.sellerOrders.map((so: any) => (
              <p key={so.id} className="flex items-center gap-2"><Truck className="size-4 text-muted" /> {t('Método de envío:')}{' '}<b>{t(so.shippingMethod.name ?? '—')}</b>{order.sellerOrders.length > 1 ? ` (${so.seller.name})` : ''}</p>
            ))}
            {pickupOrders.map((so: any) => (
              <p key={`pickup-${so.id}`} className="flex items-start gap-2"><Store className="mt-0.5 size-4 shrink-0 text-muted" /><span>{t('Retiro en tienda:')}{order.sellerOrders.length > 1 ? ` (${so.seller.name})` : ''}<br /><span className="text-muted">{so.origin ? pickupPlace(so.origin) : noPickupPlace}</span></span></p>
            ))}
            {order.shippingAddress && !noDelivery && (
              <p className="flex items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0 text-muted" /><span>{t('Dirección de entrega:')}<br /><span className="text-muted">{order.shippingAddress.line1}{order.shippingAddress.line2 ? `, ${order.shippingAddress.line2}` : ''} · {cityLine(order.shippingAddress)}</span></span></p>
            )}
            <p className="flex items-center gap-2"><CreditCard className="size-4 text-muted" /> {t('Pago:')}{' '}<b>{paymentLabel(order.payment)}</b></p>
            <p className="flex items-center gap-2">{t('Estado:')}{' '}<StatusBadge status={order.lifecycleStatus === 'CANCELLED' ? 'CANCELLED' : order.status === 'PAID' ? 'PAID' : order.fulfillmentStatus === 'DELIVERED' ? 'DELIVERED' : order.fulfillmentStatus} /></p>
          </div>
        </div>

        {/* progress */}
        <div className="card bg-brand-50/40 px-2 py-4 sm:p-5">
          <ol className="flex items-start justify-between">
            {order.timeline.steps.map((s: any, i: number) => {
              const Icon = STEP_ICONS[s.code] ?? Check;
              const current = order.timeline.current === s.code;
              return (
                <li key={s.code} className="relative flex min-w-0 flex-1 flex-col items-center text-center">
                  {i > 0 && <span className={cn('absolute right-1/2 top-4 h-0.5 w-full sm:top-6', s.done ? 'bg-brand-600' : 'bg-line')} />}
                  <span className={cn('relative z-10 grid size-8 place-items-center rounded-full border-2 sm:size-12', current ? 'border-brand-600 bg-brand-600 text-white ring-4 ring-brand-100' : s.done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-line bg-white text-muted')}>
                    {s.done && !current ? <Check className="size-4 sm:size-5" /> : <Icon className="size-4 sm:size-5" />}
                  </span>
                  <span className={cn('mt-2 break-words px-0.5 text-[11px] font-semibold leading-tight sm:text-sm', current && 'rounded-lg bg-brand-100 px-1 text-brand-700 sm:px-2')}>{t(s.label)}</span>
                  {s.at && <span className="hidden text-[11px] text-muted sm:block">{fmtDateTime(s.at)}</span>}
                </li>
              );
            })}
          </ol>
        </div>

        {/* items per seller */}
        {order.sellerOrders.map((so: any) => (
          <div key={so.id} className="card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <p className="flex items-center gap-2 font-bold"><Store className="size-4 text-brand-600" /> {so.seller.name} <span className="text-sm font-normal text-muted">· {so.number}</span></p>
                <p className="text-xs text-muted">{t(so.shippingMethod.name ?? '')} {so.shippingMethod.estimatedDays ? `· ${t('{n} días hábiles', { n: so.shippingMethod.estimatedDays })}` : ''}{so.origin ? ` · ${t('Despacha desde {place}', { place: [so.origin.city, countryName(so.origin.countryCode)].filter(Boolean).join(', ') })}` : ''}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={so.fulfillmentStatus} label={so.pickupWaiting && so.fulfillmentStatus === 'SHIPPED' ? t('Listo para retirar') : undefined} />
                {so.cancellation && ['REQUESTED', 'APPROVED'].includes(so.cancellation.status) && <StatusBadge status={so.cancellation.status === 'REQUESTED' ? 'CANCEL_REQUESTED' : 'CANCELLING'} />}
                {role === 'seller' && so.fulfillmentStatus === 'UNFULFILLED' && order.paymentStatus === 'PAID' && !blocked(so) && (
                  <Button size="sm" loading={busy === `prep-${so.id}`} onClick={() => act(`prep-${so.id}`, () => post(`/seller/seller-orders/${so.id}/prepare`), t('Pedido marcado en preparación.'))}><Package /> {t('Marcar en preparación')}</Button>
                )}
                {role === 'seller' && ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(so.fulfillmentStatus) && !blocked(so) && !isHubOrder(so) && (
                  <Button size="sm" onClick={() => setShipFor(so)}>{isStorePickup(so) ? <><PackageCheck /> {t('Listo para retirar')}</> : <><Truck /> {t('Registrar envío')}</>}</Button>
                )}
                {so.canCancel && (role !== 'admin' || can('orders.cancel')) && (
                  <Button size="sm" variant="outline" className="text-red-600" onClick={() => setCancelFor(so)} data-cancel-open>{t('Cancelar compra')}</Button>
                )}
                {/* The invoice shows the commission: administrators always; a store only while the breakdown switch is on (the others open the ones sent to them in Finanzas → Facturas). */}
                {order.paidAt && (role === 'admin' ? can('finance') : role === 'seller' && so.totals.commission !== undefined && sellerCan('FINANCE')) && (
                  <Button size="sm" variant="outline" asChild><Link href={`${role === 'admin' ? '/admin/facturacion' : '/vendedor/finanzas/facturas'}/pedido/${so.id}`} data-order-invoice-link><FileText /> {t('Factura')}</Link></Button>
                )}
                {role === 'customer' && <Button size="sm" variant="outline" onClick={() => contactSeller(so)}><MessageSquare /> {t('Contactar vendedor')}</Button>}
                {role === 'customer' && so.items.some((i: any) => i.delivered > 0) && (
                  <Button size="sm" variant="outline" asChild><Link href={`/cuenta/devoluciones/nueva?pedido=${order.id}&tienda=${so.id}`} data-request-return><RotateCcw /> {t('Solicitar devolución')}</Link></Button>
                )}
              </div>
            </div>
            <CancellationPanel role={role} order={order} so={so} onChanged={onChanged} />
            <HubOrderPackage role={role} so={so} blocked={blocked(so)} onChanged={onChanged} />
            <ul className="divide-y divide-line">
              {so.items.map((i: any) => (
                <li key={i.id} className="flex items-center gap-4 px-5 py-4">
                  <ProductImage src={i.imageUrl} alt={i.title} className="size-16 shrink-0 rounded-xl bg-surface" />
                  <div className="min-w-0 flex-1 text-sm">
                    <Link href={`/producto/${i.slug}`} className="font-semibold hover:text-brand-700">{i.title}</Link>
                    <p className="text-muted">{Object.entries(i.attributes ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || i.sku} {t('· Cant.')}{' '}{i.quantity}</p>
                    {role !== 'customer' && <p className="text-xs text-muted">{t('SKU')}{' '}{i.sku} {t('· preparado')}{' '}{i.fulfilled}/{i.quantity} {t('· enviado')}{' '}{i.shipped} {t('· entregado')}{' '}{i.delivered}</p>}
                  </div>
                  <div className="text-right text-sm">
                    <p className="font-bold">{money(i.lineTotal, order.currency)}</p>
                    {role === 'customer' && i.delivered > 0 && (
                      <button onClick={() => setReviewFor(i)} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-700"><Star className="size-3.5" /> {i.reviewed ? t('Editar opinión') : t('Opinar')}</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {so.shipments.map((s: any) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-surface/60 px-5 py-3 text-sm">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Truck className="size-4 text-brand-600" /> <b>{t(s.service || s.carrier || '')}</b> · {s.viaHub ? t('Código de la caja') : t('Guía')} <b>{s.trackingNumber}</b>
                  <StatusBadge status={s.trackingStatus} label={s.viaHub ? hubTracking(s.trackingStatus) : s.storePickup ? pickupTracking(s) : undefined} />
                  {s.storePickup && s.pickedUpAt && (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700" data-picked-up>
                      <PackageCheck className="size-3" /> {t('Retirado por el comprador el {d}', { d: fmtDateTime(s.pickedUpAt) })}
                    </span>
                  )}
                  {role === 'customer' && s.pickupCode && (
                    <span className="inline-flex flex-wrap items-center gap-x-2 rounded-lg border border-brand-200 bg-brand-50 px-2 py-1 text-xs" data-pickup-code>
                      {t('Código de retiro')} <b className="font-mono text-base tracking-[0.2em] text-brand-700">{s.pickupCode}</b>
                      <span className="text-muted">{t('Muéstralo en la tienda al retirar tu pedido.')}</span>
                    </span>
                  )}
                  {s.pickupDeadline && <PickupDeadline role={role} at={s.pickupDeadline} />}
                  {s.automaticTracking && <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700"><Zap className="size-3" /> {t('Rastreo automático')}</span>}
                  {s.trackingUrl && (
                    <a href={s.trackingUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-700 underline"
                      title={s.trackingUrlExternal ? t('Enlace externo proporcionado por la tienda') : undefined}>
                      {t('Rastrear en la transportadora')}{s.trackingUrlExternal && s.trackingHost ? ` (${t('sitio externo')}: ${s.trackingHost})` : ''}
                    </a>
                  )}
                  {s.label?.url && (
                    <a href={s.label.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-700 underline">
                      <Download className="size-3.5" /> {t('Etiqueta')}{s.label.test ? ` (${t('prueba')})` : ''}
                    </a>
                  )}
                  {s.label?.invoiceUrl && <a href={s.label.invoiceUrl} target="_blank" rel="noreferrer" className="text-brand-700 underline">{t('Factura comercial')}</a>}
                  {s.label?.cost && role !== 'customer' && <span className="text-xs text-muted">{t('Costo de etiqueta')}: {money(s.label.cost, s.label.currency)}</span>}
                </span>
                <span className="flex gap-2">
                  {s.automaticTracking && s.trackingStatus !== 'DELIVERED' && (role !== 'admin' || can('orders.tracking')) && (
                    <Button size="sm" variant="outline" loading={busy === `sync-${s.id}`}
                      onClick={() => act(`sync-${s.id}`, () => post(`${role === 'customer' ? '/orders' : role === 'admin' ? '/admin' : '/seller'}/shipments/${s.id}/refresh-tracking`), t('Seguimiento actualizado.'))}>
                      <RefreshCw /> {t('Actualizar rastreo')}
                    </Button>
                  )}
                  {role === 'customer' && s.shippedAt && !s.automaticTracking && !s.viaHub && !['DELIVERED', 'RETURNED'].includes(s.trackingStatus) && !['DELIVERED', 'RETURNED'].includes(s.status) && (
                    <Button size="sm" variant="outline" loading={busy === `confirm-${s.id}`}
                      onClick={() => act(`confirm-${s.id}`, () => post(`/orders/shipments/${s.id}/confirm-delivery`), t('Entrega confirmada.'))}>
                      <PackageCheck /> {t('Confirmar recepción')}
                    </Button>
                  )}
                  {(role === 'seller' || (role === 'admin' && can('orders.tracking'))) && s.canExtendPickup && (
                    <Button size="sm" variant="outline" loading={busy === `extend-${s.id}`} data-extend-pickup
                      onClick={() => act(`extend-${s.id}`, () => post(`/${role}/shipments/${s.id}/extend-pickup`), t('Le diste más tiempo al comprador y se lo avisamos.'))}>
                      <Clock /> {t('Dar más tiempo')}
                    </Button>
                  )}
                  {(role === 'seller' || (role === 'admin' && can('orders.tracking'))) && s.canConfirmPickup && (
                    <Button size="sm" onClick={() => setPickupFor(s)} data-confirm-pickup>
                      <PackageCheck /> {t('Confirmar retiro')}
                    </Button>
                  )}
                  {(role === 'seller' || (role === 'admin' && can('orders.tracking'))) && s.shippedAt && !s.automaticTracking && !s.viaHub && !['DELIVERED', 'RETURNED'].includes(s.trackingStatus) && !['DELIVERED', 'RETURNED'].includes(s.status) && (
                    <Button size="sm" variant="outline" onClick={() => setTrackFor(s)}>{t('Actualizar seguimiento')}</Button>
                  )}
                </span>
              </div>
            ))}
            <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 border-t border-line px-5 py-3 text-sm">
              <span className="text-muted">{t('Productos')}{' '}<b className="text-ink">{money(so.totals.subtotal, order.currency)}</b></span>
              {Number(so.totals.discount) > 0 && <span className="text-muted" data-so-discount>{t('Cupón')}{so.coupon ? ` ${so.coupon}` : ''}{' '}<b className="text-emerald-700">-{money(so.totals.discount, order.currency)}</b></span>}
              <span className="text-muted">{t('Envío')}{' '}<b className="text-ink">{money(so.totals.shipping, order.currency)}</b></span>
              <span className="text-muted">{order.tax?.name ?? t('Impuestos')} <b className="text-ink">{money(so.totals.tax, order.currency)}</b></span>
              {so.totals.commission !== undefined && <span className="text-muted">{t('Comisión')}{' '}<b className="text-red-600">-{money(so.totals.commission, order.currency)}</b></span>}
              {so.totals.affiliate !== undefined && Number(so.totals.affiliate) > 0 && <span className="text-muted" data-so-affiliate>{t('Comisión de afiliado')}{' '}<b className="text-red-600">-{money(so.totals.affiliate, order.currency)}</b></span>}
              {so.totals.sellerNet !== undefined && <span className="text-muted">{t('Neto vendedor')}{' '}<b className="text-emerald-700">{money(so.totals.sellerNet, order.currency)}</b></span>}
              <span className="font-bold">{t('Total')}{' '}{money(so.totals.total, order.currency)}</span>
            </div>
          </div>
        ))}

        {/* events */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          <OrderHistory order={order} events={events} />
          {!allPickup && <RouteCard order={order} to={hubOrders[0] === order.sellerOrders[0] && hubOrders[0]?.hub ? hubOrders[0].hub.hub : order.shippingAddress} lastEvent={lastEvent} />}
        </div>
      </div>

      {/* side */}
      <aside className="space-y-4">
        <div className="card p-5">
          <p className="flex items-center gap-2 text-lg font-bold"><Truck className="size-5 text-brand-600" /> {t('Datos del envío')}</p>
          <dl className="mt-3 space-y-3 text-sm">
            {allShipments.length ? allShipments.map((s: any) => s.storePickup ? (
              <div key={s.id} className="space-y-1">
                <div className="flex justify-between gap-3"><dt className="text-muted">{t('Entrega')}</dt><dd className="text-right font-semibold">{t('Retiro en tienda')}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">{t('Retirado')}</dt><dd className="text-right font-semibold">{s.pickedUpAt ? fmtDateTime(s.pickedUpAt) : t('Pendiente')}</dd></div>
                {s.pickupDeadline && <div className="flex justify-between gap-3"><dt className="text-muted">{t('Retirar hasta')}</dt><dd className="text-right font-semibold">{fmtDate(s.pickupDeadline)}</dd></div>}
              </div>
            ) : (
              <div key={s.id} className="space-y-1">
                <div className="flex justify-between gap-3"><dt className="text-muted">{s.viaHub ? t('Retiro en un Hub') : t('Transportista')}</dt><dd className="text-right font-semibold">{t(s.service || s.carrier || '')}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">{s.viaHub ? t('Código de la caja') : t('Número de guía')}</dt><dd className="flex items-center gap-1 font-semibold">{s.trackingNumber} <button onClick={() => copy(s.trackingNumber)} aria-label={t('Copiar')}><Copy className="size-3.5" /></button></dd></div>
              </div>
            )) : <p className="text-muted">{allPickup ? t('La tienda aún no ha preparado el pedido para retiro.') : t('El vendedor aún no ha despachado el pedido.')}</p>}
            {pickupOrders.map((so: any) => (
              <div key={`pickup-side-${so.id}`}><dt className="text-muted">{t('Dirección de retiro')}{order.sellerOrders.length > 1 ? ` (${so.seller.name})` : ''}</dt><dd className="font-semibold">{so.seller.name}<br />{so.origin ? <span className="font-normal text-muted">{pickupPlace(so.origin)}</span> : <span className="font-normal text-muted">{noPickupPlace}</span>}
                {so.origin?.hours && <span className="mt-1 block font-normal text-muted" data-pickup-hours>{t('Horario')}: {so.origin.hours}</span>}
                {so.origin?.instructions && <span className="mt-1 block whitespace-pre-line font-normal text-muted" data-pickup-instructions>{so.origin.instructions}</span>}</dd></div>
            ))}
            {order.shippingAddress && !noDelivery && (
              <>
                <div><dt className="text-muted">{t('Dirección de entrega')}</dt><dd className="font-semibold">{order.shippingAddress.recipientName}<br />{order.shippingAddress.line1}{order.shippingAddress.line2 ? `, ${order.shippingAddress.line2}` : ''}<br /><span className="font-normal text-muted">{cityLine(order.shippingAddress)}</span></dd></div>
                {order.shippingAddress.phone && <div className="flex items-center gap-2"><Phone className="size-4 text-muted" /> {order.shippingAddress.phone}</div>}
              </>
            )}
          </dl>
          {role === 'customer' && <Button className="mt-4 w-full" asChild><Link href={`/ayuda/reportar?pedido=${order.number}&tipo=SHIPPING`}><Headphones /> {t('Contactar soporte')}</Link></Button>}
        </div>
        <div className="card p-5">
          <p className="text-lg font-bold">{t('Resumen de pago')}</p>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between"><dt>{t('Productos')}</dt><dd>{money(order.totals.subtotal, order.currency)}</dd></div>
            {Number(order.totals.discount) > 0 && <div className="flex justify-between text-emerald-700" data-order-discount><dt>{t('Descuento por cupón')}</dt><dd>-{money(order.totals.discount, order.currency)}</dd></div>}
            <div className="flex justify-between"><dt>{t('Envío')}</dt><dd>{money(order.totals.shipping, order.currency)}</dd></div>
            <div className="flex justify-between"><dt>{order.tax?.name ?? t('Impuestos')}{order.tax?.rate ? ` (${+(order.tax.rate * 100).toFixed(2)} %)` : ''}</dt><dd>{money(order.totals.tax, order.currency)}</dd></div>
            {order.totals.commission !== undefined && <div className="flex justify-between text-muted"><dt>{t('Comisión plataforma')}</dt><dd>{money(order.totals.commission, order.currency)}</dd></div>}
            {order.totals.affiliate !== undefined && Number(order.totals.affiliate) > 0 && <div className="flex justify-between text-muted"><dt>{t('Comisión de afiliado')}</dt><dd>{money(order.totals.affiliate, order.currency)}</dd></div>}
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold"><dt>{t('Total')}</dt><dd>{money(order.totals.total, order.currency)}</dd></div>
          </dl>
          {role === 'customer' && <OrderLocalEquivalent fx={order.localEquivalent} className="mt-2" />}
          {role === 'customer' && <Button variant="outline" className="mt-4 w-full" asChild><Link href={`/cuenta/pedidos/${order.id}/recibo`} data-receipt-link><FileText /> {t('Ver recibo de compra')}</Link></Button>}
        </div>
        <OrderIssuesCard order={order} role={role} onContactSeller={contactSeller} />
      </aside>

      {shipFor && <ShipDialog so={shipFor} onClose={() => setShipFor(null)} onDone={() => { setShipFor(null); onChanged(); }} />}
      {cancelFor && <CancelPurchaseDialog role={role} order={order} so={cancelFor} onClose={() => setCancelFor(null)} onDone={() => { setCancelFor(null); onChanged(); qc.invalidateQueries(); }} />}
      {pickupFor && <PickupDialog shipment={pickupFor} role={role} onClose={() => setPickupFor(null)} onDone={() => { setPickupFor(null); onChanged(); }} />}
      {trackFor && <TrackingDialog shipment={trackFor} role={role} onClose={() => setTrackFor(null)} onDone={() => { setTrackFor(null); onChanged(); }} />}
      {reviewFor && <ReviewDialog item={reviewFor} onClose={() => setReviewFor(null)} onDone={() => { setReviewFor(null); onChanged(); }} />}
    </div>
  );
}

/** Until when an order waits at the store, or that its time is over and what can be done. */
function PickupDeadline({ role, at }: { role: Role; at: string }) {
  const late = new Date(at) <= new Date();
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold', late ? 'bg-amber-50 text-amber-800' : 'bg-surface text-muted')} data-pickup-deadline={late ? 'late' : 'open'}>
      <Clock className="size-3" /> {late ? t('El plazo para retirar terminó el {d}', { d: fmtDate(at) }) : t('Retirar hasta el {d}', { d: fmtDate(at) })}
      {late && <span className="font-normal">{role === 'customer' ? t('Escríbele a la tienda si todavía lo quieres.') : t('Dale más tiempo al comprador o cancela la compra.')}</span>}
    </span>
  );
}

function ShipDialog({ so, onClose, onDone }: { so: any; onClose: () => void; onDone: () => void }) {
  const sellerFree = so.shippingMethod.sellerArrangedFree;
  const viaShippo = !sellerFree && so.shippingMethod.provider === 'SHIPPO';
  const [mode, setMode] = useState<'LABEL' | 'MANUAL'>(viaShippo ? 'LABEL' : 'MANUAL');
  const [carriers, setCarriers] = useState<any[]>([]);
  const [f, setF] = useState({ carrierCode: !sellerFree && so.shippingMethod.code === 'PICKUP' ? 'PICKUP' : '', carrierName: '', trackingNumber: '', trackingUrl: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  useEffect(() => {
    get('/seller/carriers').then((c) => {
      const available = sellerFree ? c.filter((carrier: { code: string }) => carrier.code !== 'PICKUP') : c;
      setCarriers(available);
      setF((s) => ({ ...s, carrierCode: s.carrierCode || available[0]?.code || '' }));
    }).catch(() => undefined);
  }, [sellerFree]);
  const pickup = mode === 'MANUAL' && f.carrierCode === 'PICKUP';
  const internal = ['OWN_DELIVERY', 'PICKUP'].includes(f.carrierCode);
  const submit = async () => {
    setBusy(true);
    try {
      const body = mode === 'LABEL'
        ? { mode }
        : { mode, carrierCode: f.carrierCode, carrierName: f.carrierName || undefined, trackingNumber: f.trackingNumber || undefined, trackingUrl: f.trackingUrl || undefined };
      const r = await post(`/seller/seller-orders/${so.id}/ship`, body);
      if (mode === 'LABEL') {
        setResult(r.shipments?.[0] ?? null);
        toast.success(t('Etiqueta comprada. El cliente fue notificado.'));
      } else {
        toast.success(f.carrierCode === 'PICKUP' ? t('Pedido listo para retirar. El cliente recibió la dirección y su código.') : t('Envío registrado. El cliente fue notificado.'));
        onDone();
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (result)
    return (
      <Dialog open onOpenChange={(o) => !o && onDone()} title={t('Etiqueta lista')} description={`${so.number} · ${result.carrier} ${result.service}`}
        footer={<Button onClick={onDone}>{t('Listo')}</Button>}>
        <div className="space-y-3 text-sm">
          <p>{t('Guía')}: <b>{result.trackingNumber}</b></p>
          <p>{t('Costo de etiqueta')}: <b>{money(result.cost, result.currency)}</b></p>
          {result.labelUrl && <Button asChild className="w-full"><a href={result.labelUrl} target="_blank" rel="noreferrer"><Download /> {t('Descargar etiqueta (PDF)')}</a></Button>}
          <p className="text-muted">{t('Imprime la etiqueta, pégala en el paquete y entrégalo a la transportadora. El rastreo se actualizará automáticamente.')}</p>
        </div>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={pickup ? t('Listo para retirar') : t('Registrar envío')} description={`${so.number} · ${t(so.shippingMethod.name ?? '')}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={submit} loading={busy}>{mode === 'LABEL' ? <><Tag /> {t('Comprar etiqueta')}</> : pickup ? <><PackageCheck /> {t('Avisar al comprador')}</> : <><Truck /> {t('Confirmar despacho')}</>}</Button></>}>
      <div className="grid gap-4">
        {viaShippo && (
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-surface p-1 text-sm font-semibold">
            {(['LABEL', 'MANUAL'] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)} className={cn('rounded-lg px-3 py-2', mode === m ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}>
                {m === 'LABEL' ? t('Etiqueta con Shippo') : t('Guía manual')}
              </button>
            ))}
          </div>
        )}
        {mode === 'LABEL' ? (
          <div className="space-y-2 rounded-xl bg-brand-50 p-4 text-sm text-brand-900">
            <p><b>{so.shippingMethod.name}</b></p>
            <p>{t('Compraremos la etiqueta del servicio que pagó el cliente con la cuenta de envíos del marketplace. Se generará el número de guía y el rastreo será automático.')}</p>
          </div>
        ) : (
          <>
            {sellerFree && <p className="text-sm text-muted">{t('Tu tienda cubre el costo del envío. Registra aquí la guía que compraste o los datos de tu entrega propia.')}</p>}
            <Field label={t('Transportadora')} required>
              <Select value={f.carrierCode} onChange={(e) => setF({ ...f, carrierCode: e.target.value })}>
                {carriers.map((c) => <option key={c.code} value={c.code}>{t(c.name)}</option>)}
              </Select>
            </Field>
            {pickup ? <p className="rounded-xl bg-brand-50 p-4 text-sm text-brand-900">{t('Confirma solo cuando el pedido ya esté preparado en la tienda. El comprador recibirá la dirección, el plazo para recogerlo y su código de retiro.')}</p> : <>
            {f.carrierCode === 'OTHER' && <Field label={t('Nombre de la transportadora')} required><Input rule="businessName" value={f.carrierName} onChange={(e) => setF({ ...f, carrierName: e.target.value })} /></Field>}
            <Field label={t('Número de guía')} required={!internal} hint={internal ? t('(opcional: generamos una referencia interna)') : undefined}>
              <Input rule="trackingNumber" value={f.trackingNumber} onChange={(e) => setF({ ...f, trackingNumber: e.target.value })} placeholder={t('1Z999AA10123456784')} />
            </Field>
            {['OTHER', 'SERVIENTREGA', 'VIMENCA'].includes(f.carrierCode) && <Field label={t('Enlace de rastreo')} hint={t('(opcional, solo https)')}><Input value={f.trackingUrl} onChange={(e) => setF({ ...f, trackingUrl: e.target.value })} placeholder={t('https://…')} /></Field>}
            </>}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Order history from the API plus the carrier events of every shipment, newest first; the older ones open with «Ver todo». */
function OrderHistory({ order, events }: { order: any; events: any[] }) {
  const [all, setAll] = useState(false);
  const limit = useSellerStatsRows().orderEventRows;
  const rows = [
    ...(order.history ?? []).map((h: any) => ({ ...h, detail: h.amount ? money(h.amount, h.currency) : h.detail ? t(h.detail) : null })),
    ...events.map((e: any) => ({ code: e.status, label: e.label, detail: joinDetail(e.detail ? t(e.detail) : null, e.city, order.sellerOrders.length > 1 ? e.seller : null), at: e.at, tone: ['EXCEPTION', 'FAILURE', 'RETURNED'].includes(e.status) ? 'warn' : e.status === 'DELIVERED' ? 'ok' : 'info' })),
  ].sort((x: any, y: any) => +new Date(y.at) - +new Date(x.at));
  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 text-lg font-bold"><Clock className="size-5 text-brand-600" /> {t('Historial de eventos')}</p>
      {!rows.length && <p className="mt-4 text-sm text-muted">{t('Todavía no hay eventos.')}</p>}
      {rows.length > 0 && (
        <ol id="order-history" className="relative mt-4 space-y-4 border-l-2 border-line pl-5" data-order-history>
          {(all ? rows : rows.slice(0, limit)).map((e: any, i: number) => (
            <li key={`${e.code}-${i}`} className="relative text-sm">
              <span className={cn('absolute -left-[27px] top-0.5 grid size-5 place-items-center rounded-full text-white', e.tone === 'warn' ? 'bg-amber-500' : e.tone === 'ok' ? 'bg-emerald-500' : 'bg-brand-600', i === 0 && 'ring-4 ring-brand-100')}>
                {e.tone === 'warn' ? <AlertCircle className="size-3" /> : <Check className="size-3" />}
              </span>
              <p className="font-bold">{t(e.label)}</p>
              {e.detail && <p className="text-muted">{e.detail}</p>}
              <p className="text-xs text-muted">{fmtDateTime(e.at)}</p>
            </li>
          ))}
        </ol>
      )}
      {rows.length > limit && (
        <Button size="sm" variant="outline" className="mt-4 w-full" aria-expanded={all} aria-controls="order-history" onClick={() => setAll(!all)} data-history-toggle>
          {all ? t('Ver menos') : `${t('Ver todo')} (${rows.length})`}
        </Button>
      )}
    </div>
  );
}

/** Real shipment route: origin → destination with the latest carrier event (replaces a decorative map). */
function RouteCard({ order, to, lastEvent }: { order: any; to: any; lastEvent: any }) {
  const so = order.sellerOrders[0];
  const sh = so?.shipments?.[0];
  const from = sh?.from?.countryCode ? sh.from : so?.origin;
  const steps = order.timeline.steps;
  const doneCount = steps.filter((s: any) => s.done).length;
  const progress = Math.max(0.06, Math.min(1, (doneCount - 1) / (steps.length - 1)));
  const place = (p: any) => [p?.city, countryName(p?.countryCode)].filter(Boolean).join(', ');
  const cancelled = ['CANCELLED', 'REFUNDED'].includes(order.status) || order.lifecycleStatus === 'CANCELLED';
  const prepared = order.sellerOrders.some((x: any) => ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(x.fulfillmentStatus));
  // What the package is doing now, from the carrier when there is a shipment, otherwise from the order.
  const state = lastEvent
    ? { title: t(lastEvent.label), detail: joinDetail(lastEvent.detail ? t(lastEvent.detail) : null, lastEvent.city, fmtDateTime(lastEvent.at)) }
    : cancelled
      ? { title: t('Pedido cancelado'), detail: t('Este pedido no se enviará.') }
      : !order.paidAt
        ? { title: t('Esperando pago'), detail: t('El envío empieza cuando se confirme el pago.') }
        : prepared
          ? so?.hub ? { title: t('Listo para enviar al Hub'), detail: t('La tienda preparó el pedido. Verás aquí cuando salga hacia el Hub y cuando llegue.') } : { title: t('Listo para despacho'), detail: t('La tienda preparó el pedido. Verás aquí los eventos de la transportadora cuando lo entregue.') }
          : { title: t('Esperando que la tienda prepare el pedido'), detail: t('Verás aquí los eventos de la transportadora cuando se despache.') };
  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 text-lg font-bold"><MapPin className="size-5 text-brand-600" /> {t('Ruta del paquete')}</p>
      <div className="mt-5 flex items-center gap-3">
        <div className="min-w-0 text-sm">
          <p className="text-xs font-semibold uppercase text-muted">{t('Origen')}</p>
          <p className="font-bold">{from ? place(from) : '—'}</p>
        </div>
        <div className="relative mx-2 h-2 flex-1 rounded-full bg-line">
          <span className={cn('absolute inset-y-0 left-0 rounded-full transition-all', cancelled ? 'bg-gray-300' : 'bg-brand-600')} style={{ width: `${(cancelled ? 0.06 : progress) * 100}%` }} />
          <span className={cn('absolute -top-2.5 grid size-7 -translate-x-1/2 place-items-center rounded-full bg-white shadow ring-2', cancelled ? 'ring-gray-300' : 'ring-brand-600')} style={{ left: `${(cancelled ? 0.06 : progress) * 100}%` }}>
            <Truck className={cn('size-4', cancelled ? 'text-gray-400' : 'text-brand-600')} />
          </span>
        </div>
        <div className="min-w-0 text-right text-sm">
          <p className="text-xs font-semibold uppercase text-muted">{t('Destino')}</p>
          <p className="font-bold">{to ? place(to) : '—'}</p>
        </div>
      </div>
      <div className={cn('mt-5 flex items-center gap-3 rounded-xl p-3 text-sm', cancelled && !lastEvent ? 'bg-surface' : 'bg-brand-50')}>
        <Truck className={cn('size-6 shrink-0', cancelled && !lastEvent ? 'text-muted' : 'text-brand-600')} />
        <div>
          <b>{state.title}</b>
          <p className="text-muted">{state.detail}</p>
        </div>
      </div>
    </div>
  );
}

/** Store pickup: the seller enters the code the buyer shows at the store (staff confirm without it). */
function PickupDialog({ shipment, role, onClose, onDone }: { shipment: any; role: Role; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const needsCode = role === 'seller';
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/${role === 'admin' ? 'admin' : 'seller'}/shipments/${shipment.id}/picked-up`, needsCode ? { code } : {});
      toast.success(t('Retiro confirmado. El pedido quedó como entregado.'));
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title={t('Confirmar retiro en tienda')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={submit} loading={busy} disabled={needsCode && code.replace(/\D/g, '').length !== 6}>{t('Confirmar retiro')}</Button></>}>
      <div className="grid gap-4">
        <p className="text-sm text-muted">
          {needsCode
            ? t('Pide al comprador el código de retiro que aparece en su pedido. Al confirmarlo, el pedido queda como entregado.')
            : t('Confirma que el comprador retiró el pedido en la tienda. El pedido quedará como entregado.')}
        </p>
        {needsCode && (
          <Field label={t('Código de retiro')} required>
            <Input inputMode="numeric" autoComplete="off" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' && code.replace(/\D/g, '').length === 6) submit(); }} placeholder="123456" className="font-mono tracking-[0.3em]" />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function TrackingDialog({ shipment, role, onClose, onDone }: { shipment: any; role: Role; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ status: shipment.trackingStatus === 'IN_TRANSIT' ? 'OUT_FOR_DELIVERY' : 'IN_TRANSIT', detail: '', city: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/${role === 'admin' ? 'admin' : 'seller'}/shipments/${shipment.id}/tracking`, { ...f, detail: f.detail || undefined, city: f.city || undefined });
      toast.success(t('Seguimiento actualizado.'));
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Actualizar seguimiento')} description={t('Guía {a}', { a: shipment.trackingNumber })}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={submit} loading={busy}>{t('Guardar evento')}</Button></>}>
      <div className="grid gap-4">
        <Field label={t('Nuevo estado')} required>
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="IN_TRANSIT">{t('En tránsito')}</option><option value="OUT_FOR_DELIVERY">{t('Salió a entrega')}</option><option value="EXCEPTION">{t('Incidencia')}</option>
          </Select>
        </Field>
        <Field label={t('Detalle')}><Textarea rows={2} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} placeholder={t('Ej. El paquete llegó al centro de distribución.')} /></Field>
        <Field label={t('Ciudad')}><Input rule="placeName" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}

function ReviewDialog({ item, onClose, onDone }: { item: any; onClose: () => void; onDone: () => void }) {
  const [rating, setRating] = useState(5);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/orders/items/${item.id}/review`, { rating, title: title || undefined, body: body || undefined });
      toast.success(t('¡Gracias por tu opinión!'));
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Opinar sobre el producto')} description={item.title}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={submit} loading={busy}>{t('Publicar opinión')}</Button></>}>
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => <button key={n} onClick={() => setRating(n)} aria-label={`${n} estrellas`}><Star className={cn('size-8', n <= rating ? 'fill-amber-400 text-amber-400' : 'text-gray-300')} /></button>)}
      </div>
      <Field label={t('Título')} className="mt-4"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} /></Field>
      <Field label={t('Tu opinión')} className="mt-3"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} /></Field>
    </Dialog>
  );
}

export function OrderNotFound() {
  return <div className="card"><Empty title={t('Pedido no encontrado')} /></div>;
}
