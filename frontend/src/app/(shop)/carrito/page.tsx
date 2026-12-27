'use client';
import { AvailabilityWarning, CartDestinationBanner } from '@/components/shop/availability';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Clock, Minus, Plus, ShoppingCart, Store, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, del, errorMessage, get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { guestCart, useGuestCart } from '@/lib/guest-cart';
import { fmtDateTime, money } from '@/lib/utils';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { Button } from '@/components/ui/button';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { ProductImage } from '@/components/shop/product-card';
import { Recommendations } from '@/components/shop/recommendations';
import { t } from '@/lib/i18n';
import { LocalEquivalent, RateLine } from '@/components/shop/local-price';

/** Why a line can't be bought as it is, in the visitor's language (the API's `issue` text is Spanish only). */
/** Warning for a cart line, from the API's `issueCode` (derived here too, for an API that predates it). */
function lineIssue(i: { issueCode?: 'UNAVAILABLE' | 'LOW_STOCK' | null; purchasable?: boolean; quantity: number; stock: number }) {
  const code = i.issueCode !== undefined ? i.issueCode : !i.purchasable ? 'UNAVAILABLE' : i.quantity > i.stock ? 'LOW_STOCK' : null;
  if (code === 'UNAVAILABLE') return t('Este producto ya no está disponible.');
  if (code === 'LOW_STOCK') return t('Solo quedan {n} unidades.', { n: i.stock });
  return null;
}

export default function CartPage() {
  const { session, loading } = useAuth();
  const qc = useQueryClient();
  const guest = !loading && !session;
  const lines = useGuestCart();
  const cart = useQuery({ queryKey: ['cart'], queryFn: () => get('/cart'), enabled: !!session });
  // Without an account the cart lives in this browser; the API prices it (stock, availability).
  const guestQ = useQuery({ queryKey: ['guest-cart', lines], queryFn: () => post('/cart/preview', { items: lines }), enabled: guest && lines.length > 0, placeholderData: (p) => p });
  const onDone = (c: any) => {
    qc.setQueryData(['cart'], c);
    qc.invalidateQueries({ queryKey: ['me'] });
  };
  // A pending payment locks the cart: reload it so the banner below offers to cancel that payment.
  const onError = (e: unknown) => {
    toast.error(errorMessage(e));
    if (e instanceof ApiError && e.code === 'CHECKOUT_PAYMENT_PENDING') qc.invalidateQueries({ queryKey: ['cart'] });
  };
  const updUser = useMutation({ mutationFn: (v: { id: string; quantity: number }) => put(`/cart/items/${v.id}`, { quantity: v.quantity }), onSuccess: onDone, onError });
  const remUser = useMutation({ mutationFn: (id: string) => del(`/cart/items/${id}`), onSuccess: onDone, onError });
  // Guest lines are keyed by variant id.
  const upd = guest ? { isPending: false, mutate: (v: { id: string; quantity: number }) => guestCart.set(v.id, v.quantity) } : updUser;
  const rem = guest ? { mutate: (id: string) => guestCart.remove(id) } : remUser;
  const cancelPay = useMutation({
    mutationFn: (checkoutId: string) => post(`/checkout/${checkoutId}/cancel`),
    onSuccess: (r: any) => {
      qc.invalidateQueries({ queryKey: ['cart'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      if (r?.status === 'PAID') toast.success(t('Ese pago ya se había completado: tu pedido está confirmado.'));
      else if (r?.status === 'CANCELLED') toast.success(t('Pago cancelado. Ya puedes modificar tu carrito.'));
      else toast.error(t('El pago se está procesando y no se puede cancelar. Espera su confirmación.'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (loading) return <PageLoader />;
  if ((guest ? guestQ.isLoading && lines.length > 0 : cart.isLoading)) return <PageLoader />;
  const source = guest ? guestQ : cart;
  if (queryFailed(source) && (!guest || lines.length > 0))
    return (
      <div className="mx-auto max-w-[1200px] px-4 py-6 lg:px-8">
        <Breadcrumbs items={[{ label: t('Carrito') }]} />
        <h1 className="mt-4 text-3xl font-extrabold">{t('Tu carrito')}</h1>
        <QueryError q={source} className="mt-6" />
      </div>
    );
  const c = guest ? (lines.length ? guestQ.data : { groups: [], itemCount: 0, subtotal: '0.00' }) : cart.data;
  const hasIssues = c?.groups.some((g: any) => g.items.some((i: any) => lineIssue(i)));
  const pp = c?.pendingPayment;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 lg:px-8">
      <Breadcrumbs items={[{ label: t('Carrito') }]} />
      <h1 className="mt-4 text-3xl font-extrabold">{t('Tu carrito')}</h1>
      {!!c?.groups.length && <CartDestinationBanner lines={c.groups.flatMap((g: any) => g.items.map((i: any) => ({ productId: i.productId, variantId: i.variantId })))} />}
      {pp && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center" data-pending-payment>
          <Clock className="size-5 shrink-0" />
          <div className="flex-1">
            <p className="font-semibold">{pp.bankTransfer ? t('Tienes una transferencia bancaria pendiente por {a}.', { a: money(pp.amount) }) : t('Tienes un pago pendiente por {a}.', { a: money(pp.amount) })}</p>
            <p className="mt-0.5">
              {pp.cancellable
                ? pp.bankTransfer
                  ? t('Tu carrito está reservado para ese pago. Si aún no enviaste la transferencia, cancélala para modificar el carrito.')
                  : t('Tu carrito está reservado para ese pago. Complétalo o cancélalo para modificar el carrito.')
                : t('El pago se está procesando. Podrás modificar el carrito cuando se confirme.')}
              {pp.cancellable && pp.expiresAt && <> {t('Reservado hasta: {a}', { a: fmtDateTime(pp.expiresAt) })}</>}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link href={`/checkout/confirmacion/${pp.checkoutId}`}>{t('Ver pago')}</Link></Button>
            {pp.cancellable && (
              <Button size="sm" disabled={cancelPay.isPending} onClick={() => cancelPay.mutate(pp.checkoutId)}>{t('Cancelar pago')}</Button>
            )}
          </div>
        </div>
      )}
      {!c?.groups.length ? (
        <div className="card mt-6"><Empty icon={<ShoppingCart />} title={t('Tu carrito está vacío')} description={t('Explora el catálogo y agrega productos de tus tiendas favoritas.')} action={<Button asChild><Link href="/catalogo">{t('Explorar productos')}</Link></Button>} /></div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_360px]">
          <div className="space-y-4">
            {c.groups.map((g: any) => (
              <div key={g.sellerId} className="card">
                <div className="flex items-center gap-2 border-b border-line px-5 py-3">
                  <Store className="size-4 text-brand-600" />
                  <Link href={`/tienda/${g.sellerSlug}`} className="font-bold hover:text-brand-700">{g.sellerName}</Link>
                </div>
                <ul className="divide-y divide-line">
                  {g.items.map((i: any) => (
                    <li key={i.id} className="flex gap-4 p-5">
                      <Link href={`/producto/${i.slug}`} className="shrink-0"><ProductImage src={i.imageUrl} alt={i.title} className="size-24 rounded-xl bg-surface" /></Link>
                      <div className="min-w-0 flex-1">
                        <Link href={`/producto/${i.slug}`} className="line-clamp-2 font-semibold hover:text-brand-700">{i.title}</Link>
                        <p className="mt-0.5 text-sm text-muted">{Object.entries(i.attributes ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || i.sku}</p>
                        {lineIssue(i) && <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3.5" /> {lineIssue(i)}</p>}
                        <AvailabilityWarning productId={i.productId} variantId={i.variantId} />
                        <div className="mt-3 flex flex-wrap items-center gap-4">
                          <div className="inline-flex items-center rounded-lg border border-line">
                            <button className="grid size-9 place-items-center disabled:opacity-40" disabled={i.quantity <= 1 || upd.isPending} onClick={() => upd.mutate({ id: i.id, quantity: i.quantity - 1 })} aria-label={t('Menos')}><Minus className="size-4" /></button>
                            <span className="w-9 text-center text-sm font-semibold">{i.quantity}</span>
                            <button className="grid size-9 place-items-center disabled:opacity-40" disabled={i.quantity >= i.stock || upd.isPending} onClick={() => upd.mutate({ id: i.id, quantity: i.quantity + 1 })} aria-label={t('Más')}><Plus className="size-4" /></button>
                          </div>
                          <button className="inline-flex items-center gap-1 text-sm text-red-600 hover:underline" onClick={() => rem.mutate(i.id)}><Trash2 className="size-4" /> {t('Eliminar')}</button>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-extrabold">{money(i.lineTotal)}</p>
                        <LocalEquivalent amount={i.lineTotal} />
                        <p className="text-xs text-muted">{money(i.unitPrice)} c/u</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="card h-fit p-5 lg:sticky lg:top-24">
            <h2 className="text-lg font-bold">{t('Resumen')}</h2>
            <div className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted">{t('Productos (')}{c.itemCount})</span><b>{money(c.subtotal)}</b></div>
              <div className="flex justify-between"><span className="text-muted">{t('Envío e impuestos')}</span><span className="text-muted">{t('Se calculan en el pago')}</span></div>
            </div>
            <div className="mt-4 flex justify-between border-t border-line pt-4 text-lg font-extrabold"><span>{t('Subtotal')}</span><span className="text-right">{money(c.subtotal)}<LocalEquivalent amount={c.subtotal} /></span></div>
            <RateLine className="mt-1 text-right" />
            {guest ? (
              <>
                <Button size="lg" className="mt-5 w-full" asChild disabled={hasIssues}>
                  <Link href="/auth/iniciar-sesion?next=/checkout">{t('Inicia sesión para pagar')}{' '}<ArrowRight /></Link>
                </Button>
                <p className="mt-2 text-center text-xs text-muted">
                  {t('Tu carrito se guarda en este navegador y pasa a tu cuenta al iniciar sesión.')}{' '}
                  <Link href="/auth/registrarse?next=/checkout" className="font-semibold text-brand-700">{t('Crear cuenta')}</Link>
                </p>
              </>
            ) : (
              <Button size="lg" className="mt-5 w-full" asChild disabled={hasIssues || !!pp}>
                <Link href="/checkout">{t('Continuar al pago')}{' '}<ArrowRight /></Link>
              </Button>
            )}
            {hasIssues && <p className="mt-2 text-xs text-amber-700">{t('Corrige los productos marcados antes de continuar.')}</p>}
            <Link href="/catalogo" className="mt-3 block text-center text-sm font-semibold text-brand-700">{t('Seguir comprando')}</Link>
          </div>
        </div>
      )}
      {!!c?.groups.length && <Recommendations context="cart" limit={6} className="mt-10" />}
    </div>
  );
}
