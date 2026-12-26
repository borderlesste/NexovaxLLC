'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ga } from '@/lib/ga';
import { toast } from 'sonner';
import {
  Zap, Building2, Check, ChevronLeft, CreditCard, Headphones, Home, Landmark, Lock, MapPin, PackageCheck, Pencil, Plus, ShieldCheck, ShoppingBag, Smartphone, Store, Truck, Wallet,
} from 'lucide-react';
import { ApiError, errorMessage, get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { gourdes } from '@/lib/moncash';
import { cn, fmtDate, money, num, uid } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Checkbox, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { ProductImage } from '@/components/shop/product-card';
import { AddressDialog, type Address } from '@/components/shop/address-form';
import { PaypalPay, StripeBoundary, StripeCardForm, StripePayButton, type PlacedCheckout } from '@/components/checkout/online-payments';
import { cityLine } from '@/components/shop/geo-fields';
import { AddressCountryNotice } from '@/components/shop/availability';
import { usePublicConfig } from '@/lib/config';
import { countryName, t } from '@/lib/i18n';
import { ChargeNotice, LocalEquivalent } from '@/components/shop/local-price';
import { HubPicker } from '@/components/hubs/hub-picker';
import { PickupPointPicker, usePickupDistances } from '@/components/checkout/pickup-points';

function Steps({ current }: { current: number }) {
  const steps = [t('Carrito'), t('Envío'), t('Pago'), t('Confirmación')];
  return (
    <ol className="flex items-center">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center">
          <div className="flex flex-col items-center gap-1">
            <span className={cn('grid size-9 place-items-center rounded-full border-2 text-sm font-bold', i < current ? 'border-brand-600 bg-brand-600 text-white' : i === current ? 'border-brand-600 bg-brand-600 text-white' : 'border-line bg-white text-muted')}>
              {i < current ? <Check className="size-4" /> : i + 1}
            </span>
            <span className={cn('text-xs font-semibold', i <= current ? 'text-brand-700' : 'text-muted')}>{s}</span>
          </div>
          {i < steps.length - 1 && <span className={cn('mx-2 mb-5 h-0.5 w-7 sm:w-20', i < current ? 'bg-brand-600' : 'bg-line')} />}
        </li>
      ))}
    </ol>
  );
}

const PAY_ICONS: Record<string, any> = { CARD: CreditCard, PAYPAL: Wallet, MONCASH: Smartphone, BANK_TRANSFER: Landmark, CASH_ON_DELIVERY: PackageCheck };

interface PaymentDetails {
  paymentMethod: 'CARD' | 'PAYPAL' | 'MONCASH' | 'BANK_TRANSFER';
  /** MonCash: gourdes the buyer saw. */
  quotedCharge?: number;
  idempotencyKey: string;
  card?: { number: string; expMonth: number; expYear: number; cvc: string; name: string };
  savedCardId?: string;
  saveCard?: boolean;
}

export default function CheckoutPage() {
  const { session, loading, me } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [shipping, setShipping] = useState<Record<string, string>>({});
  const [addressId, setAddressId] = useState<string>('');
  const [addrDialog, setAddrDialog] = useState<{ open: boolean; address?: Address | null }>({ open: false });
  const [method, setMethod] = useState<PaymentDetails['paymentMethod']>('CARD');
  const [card, setCard] = useState({ number: '', exp: '', cvc: '', name: '' });
  const [placing, setPlacing] = useState(false);
  const [idem] = useState(() => uid());
  const [codes, setCodes] = useState<string[]>([]);
  const [codeInput, setCodeInput] = useState('');

  useEffect(() => {
    if (!loading && !session) router.replace('/auth/iniciar-sesion?next=/checkout');
  }, [loading, session, router]);

  const addresses = useQuery({ queryKey: ['addresses'], queryFn: () => get<Address[]>('/me/addresses'), enabled: !!session });
  useEffect(() => {
    if (!addresses.isSuccess || addresses.fetchStatus !== 'idle' || addresses.data.some((a) => a.id === addressId)) return;
    setAddressId((addresses.data.find((a) => a.isDefaultShipping) ?? addresses.data[0])?.id ?? '');
  }, [addresses.data, addresses.fetchStatus, addresses.isSuccess, addressId]);
  const cfg = usePublicConfig();
  const quote = useQuery({
    queryKey: ['checkout-quote', addressId, shipping, codes],
    queryFn: () => post('/checkout/quote', { shipping, addressId: addressId || undefined, coupons: codes }),
    enabled: !!session && addresses.isSuccess,
    placeholderData: (prev) => prev,
  });
  const q = quote.data;
  const near = usePickupDistances(q?.groups, addressId);
  const destBlocked = !!q?.groups?.some((g: any) => g.destinationBlocked?.length);
  // Codes the server did not accept are reported once and dropped.
  useEffect(() => {
    const bad = (q?.couponErrors ?? []).filter((e: any) => codes.includes(e.code));
    if (!bad.length) return;
    bad.forEach((e: any) => toast.error(`${e.code}: ${t(e.message)}`));
    setCodes((c) => c.filter((x) => !bad.some((e: any) => e.code === x)));
  }, [q?.couponErrors]); // eslint-disable-line react-hooks/exhaustive-deps
  // The chosen method stopped being possible (a purchase collected at a Hub, MonCash outside Haiti): back to the card.
  useEffect(() => {
    if (!q) return;
    const now = q.paymentMethods.find((m: any) => m.code === method);
    if (!now?.available && q.paymentMethods.some((m: any) => m.code === 'CARD' && m.available)) setMethod('CARD');
  }, [q, method]);
  const applied: string[] = (q?.coupons ?? []).map((c: any) => c.code);
  const applyCode = () => {
    const code = codeInput.trim().toUpperCase();
    if (!code) return;
    if (!codes.includes(code)) setCodes([...codes, code]);
    setCodeInput('');
  };
  const items = useMemo(() => q?.groups.flatMap((g: any) => g.items) ?? [], [q]);
  // GA4 begin_checkout, once per visit to the checkout (only with analytics consent).
  const gaSent = useRef(false);
  useEffect(() => {
    if (gaSent.current || !q?.groups?.length) return;
    gaSent.current = true;
    ga.beginCheckout(q.currency, q.groups.flatMap((g: any) => g.items.map((i: any) => ({
      item_id: i.productId, item_name: i.title, price: ga.num(i.unitPrice), quantity: i.quantity, affiliation: g.sellerName, item_variant: i.variantTitle ?? undefined,
    }))), ga.num(q.subtotal));
  }, [q]);
  const selectedFor = (g: any): string | null => {
    const requested = shipping[g.sellerId];
    if (g.shippingOptions.some((o: any) => o.code === requested)) return requested;
    return g.shippingOptions.find((o: any) => o.code === g.selectedShipping)?.code ?? null;
  };
  const stripeCards = q?.paymentMethods?.some((m: any) => m.code === 'CARD' && m.provider === 'STRIPE');
  const savedCards = useQuery({ queryKey: ['cards'], queryFn: () => get<{ enabled: boolean; cards: any[] }>('/me/cards'), enabled: !!session && !!stripeCards });
  const usableCards = (savedCards.data?.cards ?? []).filter((c: any) => !c.expired);
  const [cardChoice, setCardChoice] = useState<string | null>(null);
  const [saveStripe, setSaveStripe] = useState(false);
  const shippingSelection = q ? Object.fromEntries(q.groups.map((g: any) => [g.sellerId, selectedFor(g)])) : {};
  const addressVersion = quote.isSuccess && !quote.isPlaceholderData && quote.fetchStatus === 'idle'
    && addresses.isSuccess && addresses.fetchStatus === 'idle' && addresses.data.some((a) => a.id === addressId)
    && q?.addressId === addressId && typeof q.addressVersion === 'string' ? q.addressVersion : null;
  const selectedCodes = Object.values(shippingSelection);
  const shippingAvailable = !destBlocked && selectedCodes.length > 0 && selectedCodes.every(Boolean);
  // Only places to collect at (Hubs or addresses of the store) are left: the buyer has to say which one.
  const choosePlace = !shippingAvailable && !destBlocked && !!q?.groups?.length && q.groups.every((g: any) => selectedFor(g) || g.shippingOptions.some((o: any) => o.hub || o.point));
  const onlyHubs = choosePlace && !q.groups.some((g: any) => !selectedFor(g) && g.shippingOptions.some((o: any) => o.point));
  const choosePlaceText = onlyHubs ? t('Elige el Hub donde retirarás tu pedido.') : t('Elige el punto donde retirarás tu pedido.');
  const canPlace = !!addressVersion && shippingAvailable;
  const resetKey = q ? JSON.stringify([addressId, q.addressVersion, shippingSelection, q.total, applied]) : '';
  const readyPlacementKey = useRef<string | null>(null);
  // A provider can defer the placement callback while the buyer changes checkout inputs.
  useLayoutEffect(() => {
    readyPlacementKey.current = canPlace ? resetKey : null;
  }, [canPlace, quote.dataUpdatedAt, resetKey]);

  const refreshAddressesAndQuote = () => {
    readyPlacementKey.current = null;
    void qc.invalidateQueries({ queryKey: ['addresses'] });
    void qc.invalidateQueries({ queryKey: ['checkout-quote'] });
  };

  const checkoutError = addresses.error ?? quote.error;
  if (loading || !session || (!q && !checkoutError)) return <PageLoader />;
  if (me && !me.roles.includes('CUSTOMER'))
    return (
      <div className="mx-auto max-w-3xl px-4 py-16"><div className="card"><Empty icon={<ShoppingBag />} title={t('Tu cuenta no tiene permiso para comprar')} description={t('El equipo del marketplace desactivó las compras de esta cuenta. Si crees que es un error, contacta a soporte.')} action={<Button asChild><Link href="/ayuda">{t('Contactar a soporte')}</Link></Button>} /></div></div>
    );
  if (!q && checkoutError instanceof ApiError && checkoutError.code === 'CART_EMPTY')
    return (
      <div className="mx-auto max-w-3xl px-4 py-16"><div className="card"><Empty icon={<ShoppingBag />} title={t('Tu carrito está vacío')} description={t('Agrega productos antes de finalizar la compra.')} action={<Button asChild><Link href="/catalogo">{t('Explorar productos')}</Link></Button>} /></div></div>
    );
  if (!q)
    return <div className="mx-auto max-w-3xl px-4 py-16"><ErrorBox message={errorMessage(checkoutError)} onRetry={refreshAddressesAndQuote} /></div>;

  const addressChanging = quote.isPlaceholderData && q.addressId !== addressId;
  const pickupOnly = shippingAvailable && selectedCodes.every((code) => code === 'PICKUP' || code?.startsWith('PICKUP:'));
  let shippingSummary = money(q.shipping, q.currency);
  if (quote.isPlaceholderData) shippingSummary = t('Cargando…');
  else if (q.needsAddress) shippingSummary = t('Agrega tu dirección');
  else if (!checkoutError && choosePlace) shippingSummary = onlyHubs ? t('Elige un Hub') : t('Elige un punto de retiro');
  else if (checkoutError || !shippingAvailable) shippingSummary = t('No disponible');
  else if (Number(q.shipping) === 0) shippingSummary = t('Gratis');

  const cardMethod = q?.paymentMethods.find((m: any) => m.code === 'CARD');
  const chosenCard = cardChoice === 'new' ? null : usableCards.find((c: any) => c.id === cardChoice) ?? (cardChoice === null ? usableCards.find((c: any) => c.isDefault) ?? usableCards[0] : null);
  const stripeKey: string | null = cardMethod?.provider === 'STRIPE' ? cardMethod.publishableKey ?? null : null;
  const paypalMethod = q?.paymentMethods.find((m: any) => m.code === 'PAYPAL' && m.available);
  const moncash = method === 'MONCASH' ? q?.paymentMethods.find((m: any) => m.code === 'MONCASH' && m.available) : undefined;

  const QUOTE_CHANGED = ['CHECKOUT_ADDRESS_CHANGED', 'CHECKOUT_TOTAL_CHANGED', 'SHIPPING_ORIGIN_CHANGED', 'SHIPPING_OPTION_UNAVAILABLE', 'DESTINATION_UNAVAILABLE', 'CART_CHANGED', 'HUB_FULL', 'PICKUP_POINT_UNAVAILABLE'];
  const submitCheckout = async (payment: PaymentDetails) => {
    if (!addressId) throw new Error(t('Selecciona una dirección de envío.'));
    if (choosePlace) throw new Error(choosePlaceText);
    if (!shippingAvailable) throw new Error(t('No hay métodos de envío disponibles para esta dirección.'));
    if (!addressVersion || readyPlacementKey.current !== resetKey) throw new Error(t('Cargando…'));
    try {
      // The total the buyer accepted goes with the order: the API refuses it if the amount changed.
      return await post<PlacedCheckout>('/checkout/place', { addressId, addressVersion, shipping: shippingSelection, coupons: applied, quotedTotal: q.total, ...payment });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && QUOTE_CHANGED.includes(e.code)) refreshAddressesAndQuote();
      throw e;
    }
  };

  /** Creates the order's checkout + payment with the provider; the browser then completes the payment. */
  const placeOnline = (paymentMethod: 'CARD' | 'PAYPAL') =>
    submitCheckout({
      paymentMethod, idempotencyKey: uid(),
      ...(paymentMethod === 'CARD' ? (chosenCard ? { savedCardId: chosenCard.id } : saveStripe ? { saveCard: true } : {}) : {}),
    });
  const onPaid = (checkoutId: string) => {
    qc.invalidateQueries({ queryKey: ['cart'] });
    qc.invalidateQueries({ queryKey: ['me'] });
    router.push(`/checkout/confirmacion/${checkoutId}`);
  };

  const place = async () => {
    if (!addressId) return toast.error(t('Selecciona una dirección de envío.'));
    let cardPayload;
    if (method === 'CARD') {
      const [mm, yy] = card.exp.split('/').map((s) => s.trim());
      if (!card.number || !mm || !yy || !card.cvc || !card.name) return toast.error(t('Completa los datos de la tarjeta.'));
      cardPayload = { number: card.number.replace(/\s/g, ''), expMonth: Number(mm), expYear: Number(yy), cvc: card.cvc, name: card.name };
    }
    setPlacing(true);
    try {
      const r = await submitCheckout({ paymentMethod: method, card: cardPayload, idempotencyKey: idem });
      onPaid(r.checkoutId);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPlacing(false);
    }
  };

  /** Creates the payment and takes the buyer to MonCash. They come back to /checkout/moncash. */
  const payWithMoncash = async () => {
    setPlacing(true);
    try {
      const r = await submitCheckout({ paymentMethod: 'MONCASH', idempotencyKey: uid(), quotedCharge: moncash?.charge?.amount });
      const url = r.paymentAction?.provider === 'MONCASH' ? r.paymentAction.payUrl : null;
      if (url) window.location.assign(url);
      else router.push('/checkout/moncash');
    } catch (e) {
      toast.error(errorMessage(e));
      setPlacing(false);
    }
  };

  const fmtCard = (v: string) => v.replace(/\D/g, '').slice(0, 19).replace(/(\d{4})(?=\d)/g, '$1 ');
  return (
    <StripeBoundary publishableKey={stripeKey} amount={q.total} currency={q.currency} saveCard={!chosenCard && saveStripe}>
    <div className="mx-auto max-w-[1400px] px-4 py-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-6">
        <div className="flex items-center gap-8">
          <Link href="/carrito" className="hidden items-center gap-1 text-sm font-semibold sm:flex"><ChevronLeft className="size-4" /> {t('Volver al carrito')}</Link>
          <div>
            <h1 className="text-3xl font-extrabold">{t('Finalizar compra')}</h1>
            <p className="text-sm text-muted">{t('Completa los pasos para realizar tu pedido de forma segura.')}</p>
          </div>
        </div>
        <Steps current={method ? 2 : 1} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_440px]">
        <div className="space-y-5">
          {/* address */}
          <section className="card p-5">
            <div className="mb-4 flex items-start gap-3">
              <MapPin className="mt-0.5 size-6 text-brand-600" />
              <div><h2 className="text-lg font-bold">{t('Dirección de envío')}</h2><p className="text-sm text-muted">{t('Indica dónde deseas recibir tu pedido.')}</p></div>
            </div>
            <div className="space-y-3">
              {(addresses.data ?? []).map((a) => (
                <label key={a.id} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-4', addressId === a.id ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
                  <input type="radio" checked={addressId === a.id} onChange={() => setAddressId(a.id)} className="mt-1 size-4 accent-brand-600" />
                  {a.label === 'Trabajo' ? <Building2 className="mt-0.5 size-5 shrink-0" /> : <Home className="mt-0.5 size-5 shrink-0" />}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-bold">{a.label ?? t('Dirección')} · {a.recipientName}</p>
                    <p className="text-muted">{a.line1}{a.line2 ? `, ${a.line2}` : ''}</p>
                    <p className="text-muted">{cityLine(a)}</p>
                  </div>
                  {a.isDefaultShipping && <span className="rounded-md bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand-700">{t('Predeterminada')}</span>}
                  <button type="button" onClick={(e) => { e.preventDefault(); setAddrDialog({ open: true, address: a }); }} className="text-muted hover:text-brand-700" aria-label={t('Editar')}><Pencil className="size-4" /></button>
                </label>
              ))}
              <button onClick={() => setAddrDialog({ open: true, address: null })} className="flex w-full items-center gap-2 rounded-xl border border-dashed border-brand-300 px-4 py-3 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                <Plus className="size-4" /> {t('Agregar nueva dirección')}
              </button>
            </div>
          </section>

          {/* shipping */}
          <section className="card p-5">
            <div className="mb-4 flex items-start gap-3">
              <Truck className="mt-0.5 size-6 text-brand-600" />
              <div><h2 className="text-lg font-bold">{t('Método de envío')}</h2><p className="text-sm text-muted">{t('Elige cómo deseas recibir tu pedido')}{q.groups.length > 1 ? t(' de cada tienda') : ''}.</p></div>
            </div>
            {!addressChanging && !q.needsAddress && <AddressCountryNotice addressCountry={q.destinationCountry} />}
            {addressChanging ? <p className="text-sm text-muted" role="status">{t('Cargando…')}</p> : q.needsAddress ? (
              <p className="flex items-center gap-2 rounded-xl bg-surface px-4 py-3 text-sm text-muted" data-shipping-needs-address><MapPin className="size-4 shrink-0 text-brand-600" /> {t('Agrega tu dirección para calcular el envío.')}</p>
            ) : (
            <div className="space-y-5">
              {q.groups.map((g: any) => (
                <div key={g.sellerId}>
                  {q.groups.length > 1 && <p className="mb-2 flex items-center gap-1.5 text-sm font-bold"><Store className="size-4 text-brand-600" /> {g.sellerName}</p>}
                  {g.liveRates && !g.destinationBlocked?.length && <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><Zap className="size-3.5" /> {t('Tarifas en vivo de transportadoras')}</p>}
                  {!!g.destinationBlocked?.length && (
                    <div className="mb-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800" data-destination-blocked>
                      <p className="font-semibold">{t('No se envían a {c}:', { c: countryName(q.destinationCountry) || q.destinationCountry })}</p>
                      <ul className="mt-1 list-disc pl-5">
                        {g.destinationBlocked.map((b: any) => <li key={b.productId}>{g.items.find((i: any) => i.productId === b.productId)?.title ?? ''}</li>)}
                      </ul>
                      <p className="mt-1 text-xs">{t('Quítalos del carrito o elige una dirección en otro país para continuar.')}</p>
                    </div>
                  )}
                  {!g.destinationBlocked?.length && <div className="space-y-2">
                    {g.shippingOptions.filter((r: any) => !r.hub && !r.point).map((r: any) => {
                      const sel = selectedFor(g) === r.code;
                      const sellerFree = (r.freeShipping === true || r.code === 'NX_SELLER_FREE_SHIPPING') && Number(r.amount) === 0;
                      return (
                        <label key={r.code} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-4', sel ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
                          <input type="radio" name={`shipping-${g.sellerId}`} checked={sel} onChange={() => setShipping((s) => ({ ...s, [g.sellerId]: r.code }))} className="size-4 accent-brand-600" />
                          {r.carrierLogo ? (
                             
                            <img src={r.carrierLogo} alt={r.carrierName} className="h-6 w-10 shrink-0 object-contain" />
                          ) : r.code === 'PICKUP' ? <Store className="size-5 shrink-0" /> : <Truck className="size-5 shrink-0" />}
                          <div className="min-w-0 flex-1 text-sm">
                            <p className="flex flex-wrap items-center gap-1.5 font-bold">
                              {sellerFree ? t('Envío gratis') : t(r.serviceName)}
                              {r.attributes?.includes('CHEAPEST') && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">{t('Más económico')}</span>}
                              {r.attributes?.includes('FASTEST') && <span className="rounded bg-accent-50 px-1.5 py-0.5 text-[11px] font-semibold text-accent-700">{t('Más rápido')}</span>}
                            </p>
                            <p className="text-muted">{r.code === 'PICKUP' ? t('Recoges tu pedido en la tienda. Verás la dirección completa después de comprar.') : r.estimatedDays ? t('Entrega estimada: {n} días', { n: r.estimatedDays }) : t(r.description)}</p>
                          </div>
                          <span className={cn('whitespace-nowrap font-bold', sellerFree && 'text-emerald-700')}>{Number(r.amount) === 0 ? t('Gratis') : money(r.amount, q.currency)}</span>
                        </label>
                      );
                    })}
                    {g.shippingOptions.some((r: any) => r.point) && (
                      <PickupPointPicker name={`shipping-${g.sellerId}`} options={g.shippingOptions.filter((r: any) => r.point)} selected={selectedFor(g)} currency={q.currency} near={near}
                        startOpen={g.shippingOptions.every((r: any) => r.point)} onSelect={(code) => setShipping((s) => ({ ...s, [g.sellerId]: code }))} />
                    )}
                    {g.shippingOptions.some((r: any) => r.hub) && (
                      <HubPicker name={`shipping-${g.sellerId}`} options={g.shippingOptions.filter((r: any) => r.hub)} selected={selectedFor(g)} currency={q.currency}
                        startOpen={g.shippingOptions.every((r: any) => r.hub)} onSelect={(code) => setShipping((s) => ({ ...s, [g.sellerId]: code }))} />
                    )}
                    {!g.shippingOptions.length && (
                      <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">{t('Esta tienda no envía a la dirección seleccionada.')} {g.shippingMessages?.[0] ?? ''}</p>
                    )}
                  </div>}
                </div>
              ))}
            </div>
            )}
          </section>

          {/* payment */}
          <section className="card p-5">
            <div className="mb-4 flex items-start gap-3">
              <CreditCard className="mt-0.5 size-6 text-brand-600" />
              <div><h2 className="text-lg font-bold">{t('Método de pago')}</h2><p className="text-sm text-muted">{t('Selecciona tu forma de pago.')}</p></div>
            </div>
            {q.paymentNotice && <p className="mb-3 rounded-lg bg-surface px-3 py-2 text-sm text-muted" data-payment-notice>{t(q.paymentNotice)}</p>}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {q.paymentMethods.map((m: any) => {
                const Icon = PAY_ICONS[m.code] ?? CreditCard;
                const sel = method === m.code;
                return (
                  <button key={m.code} disabled={!m.available} title={m.reason ? t(m.reason, m.reasonVars && { n: num(m.reasonVars.n) }) : undefined} onClick={() => setMethod(m.code)}
                    className={cn('flex items-center gap-3 rounded-xl border p-3 text-left text-sm font-semibold', sel ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line', !m.available && 'cursor-not-allowed opacity-50')}>
                    <span className={cn('grid size-4 place-items-center rounded-full border', sel ? 'border-brand-600' : 'border-gray-300')}>{sel && <span className="size-2 rounded-full bg-brand-600" />}</span>
                    <Icon className="size-5 shrink-0" /> <span className="leading-tight">{t(m.name)}{!m.available && <span className="block text-[11px] font-normal text-muted">{m.code === 'MONCASH' && m.reason ? t(m.reason, m.reasonVars && { n: num(m.reasonVars.n) }) : t('No disponible')}</span>}</span>
                  </button>
                );
              })}
            </div>
            {method === 'CARD' && stripeKey && (
              <div className="mt-5 space-y-3">
                {usableCards.length > 0 && (
                  <div className="space-y-2" data-saved-cards>
                    {usableCards.map((c: any) => (
                      <label key={c.id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm', chosenCard?.id === c.id ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
                        <input type="radio" name="saved-card" className="accent-brand-600" checked={chosenCard?.id === c.id} onChange={() => setCardChoice(c.id)} />
                        <CreditCard className="size-5 text-brand-600" />
                        <span className="flex-1 font-semibold capitalize">{c.brand} •••• {c.last4}</span>
                        <span className="text-xs text-muted">{t('Vence')} {String(c.expMonth).padStart(2, '0')}/{String(c.expYear).slice(-2)}</span>
                        {c.isDefault && <span className="rounded-full bg-brand-100 px-2 text-[11px] font-bold text-brand-700">{t('Principal')}</span>}
                      </label>
                    ))}
                    <label className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm font-semibold', !chosenCard ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
                      <input type="radio" name="saved-card" className="accent-brand-600" checked={!chosenCard} onChange={() => setCardChoice('new')} /> {t('Usar otra tarjeta')}
                    </label>
                  </div>
                )}
                {!chosenCard && <StripeCardForm billing={(() => { const a = addresses.data?.find((x) => x.id === addressId); return a ? { name: a.recipientName, email: me?.email, country: a.countryCode, postalCode: a.postalCode } : undefined; })()} />}
                {!chosenCard && <Checkbox checked={saveStripe} onChange={setSaveStripe} label={t('Guardar esta tarjeta para futuras compras')} />}
                <p className="flex items-center gap-1.5 text-xs text-muted"><ShieldCheck className="size-4 text-brand-600" /> {t('Pago procesado por Stripe. Los datos de tu tarjeta nunca pasan por nuestros servidores.')}</p>
                {cardMethod?.testMode && (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {t('Modo prueba de Stripe: usa')} <b>4242 4242 4242 4242</b> ({t('aprobada')}), <b>4000 0027 6000 3184</b> (3-D Secure) {t('o')} <b>4000 0000 0000 9995</b> ({t('fondos insuficientes')}), {t('con cualquier fecha futura y CVC.')}
                  </p>
                )}
              </div>
            )}
            {method === 'PAYPAL' && paypalMethod && (
              <p className="mt-4 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-800">
                {t('Pagarás con tu cuenta PayPal en una ventana segura. Tu pedido se confirma al aprobar el pago.')}
              </p>
            )}
            {moncash && (
              <div className="mt-4 space-y-1 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-800" data-moncash-info>
                <p>{t('Te llevaremos a la página de MonCash para pagar {a}. Tu pedido se confirma cuando MonCash apruebe el pago.', { a: gourdes(moncash.charge.amount) })}</p>
                <p className="text-xs">
                  {t('Tasa del día: 1 {b} = {r} {c} ({d}).', { b: q.currency, r: num(moncash.charge.rate), c: 'HTG', d: fmtDate(moncash.charge.rateAt) })}
                  {moncash.charge.attribution && <> <a href={moncash.charge.attribution.url} target="_blank" rel="noopener noreferrer" className="underline">{moncash.charge.attribution.text}</a></>}
                </p>
                {moncash.testMode && <p className="text-xs font-semibold text-amber-800">{t('MonCash está en modo de prueba: no se cobra dinero real.')}</p>}
              </div>
            )}
            {method === 'CARD' && !stripeKey && (
              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-[1.2fr_0.8fr_0.6fr]">
                <Field label={t('Número de tarjeta')} required className="sm:col-span-3">
                  <Input inputMode="numeric" autoComplete="cc-number" placeholder="1234 5678 9012 3456" value={card.number} onChange={(e) => setCard({ ...card, number: fmtCard(e.target.value) })} />
                </Field>
                <Field label={t('Nombre en la tarjeta')} required><Input rule="personName" autoComplete="cc-name" placeholder={t('Ej. Juan Pérez')} value={card.name} onChange={(e) => setCard({ ...card, name: e.target.value })} /></Field>
                <Field label={t('Fecha de vencimiento')} required>
                  <Input inputMode="numeric" autoComplete="cc-exp" placeholder={t('MM / AA')} value={card.exp} onChange={(e) => {
                    const d = e.target.value.replace(/\D/g, '').slice(0, 4);
                    setCard({ ...card, exp: d.length > 2 ? `${d.slice(0, 2)} / ${d.slice(2)}` : d });
                  }} />
                </Field>
                <Field label={t('CVV')} required><Input inputMode="numeric" autoComplete="cc-csc" placeholder="123" value={card.cvc} onChange={(e) => setCard({ ...card, cvc: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></Field>
                {q.paymentMethods.find((m: any) => m.code === 'CARD')?.sandbox && (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 sm:col-span-3">
                    {t('Entorno de pruebas: usa')}{' '}<b>4242 4242 4242 4242</b> {t('(aprobada) o')}{' '}<b>4000 0000 0000 0002</b> {t('(rechazada), con cualquier fecha futura y CVV.')}
                  </p>
                )}
              </div>
            )}
            {method === 'BANK_TRANSFER' && (
              <p className="mt-4 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-800">
                {t('Al confirmar recibirás los datos bancarios y una referencia. Reservamos tu inventario por un tiempo limitado y confirmaremos tu pedido cuando validemos la transferencia.')}
              </p>
            )}
          </section>
        </div>

        {/* summary */}
        <aside className="card h-fit p-6 lg:sticky lg:top-24">
          <h2 className="flex items-center gap-3 text-xl font-bold"><ShoppingBag className="size-6 text-brand-600" /> {t('Resumen del pedido')}</h2>
          <ul className="mt-4 max-h-80 divide-y divide-line overflow-y-auto border-y border-line scrollbar-thin">
            {items.map((i: any) => (
              <li key={i.id} className="flex gap-3 py-3">
                <ProductImage src={i.imageUrl} alt={i.title} className="size-20 shrink-0 rounded-xl bg-surface" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-bold">{i.title}</p>
                  <p className="text-muted">{Object.entries(i.attributes ?? {}).map(([k, v]) => `${k}: ${v}`).join(' | ')}</p>
                  <p className="text-muted">{t('Cantidad:')}{' '}{i.quantity}</p>
                </div>
                <b className="text-sm">{money(i.lineTotal, q.currency)}</b>
              </li>
            ))}
          </ul>
          <div className="mt-4" data-coupon-box>
            <div className="flex gap-2">
              <Input value={codeInput} placeholder={t('Código de cupón')} maxLength={24} onChange={(e) => setCodeInput(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && applyCode()} data-coupon-input />
              <Button variant="outline" onClick={applyCode} loading={quote.isFetching && !!codeInput} data-coupon-apply>{t('Aplicar')}</Button>
            </div>
            {(q.coupons ?? []).map((c: any) => (
              <p key={c.code} className="mt-2 flex items-center justify-between rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-coupon-applied={c.code}>
                <span><b className="font-mono">{c.code}</b> · -{money(c.discount, q.currency)}</span>
                <button className="text-xs font-semibold underline" onClick={() => setCodes(codes.filter((x) => x !== c.code))}>{t('Quitar')}</button>
              </p>
            ))}
          </div>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between"><dt>{t('Subtotal')}</dt><dd>{money(q.subtotal, q.currency)}</dd></div>
            {Number(q.discount) > 0 && <div className="flex justify-between text-emerald-700" data-checkout-discount><dt>{t('Descuento')}</dt><dd>-{money(q.discount, q.currency)}</dd></div>}
            <div className="flex justify-between"><dt>{pickupOnly && !quote.isPlaceholderData ? t('Retiro en tienda') : t('Envío')}</dt><dd aria-live="polite">{shippingSummary}</dd></div>
            <div className={`flex justify-between${q.tax.included ? ' text-muted' : ''}`} data-checkout-tax={q.tax.included ? 'included' : 'added'}>
              <dt>{q.tax.included ? t('Incluye {a}', { a: q.tax.rate > 0 ? `${q.tax.name} (${+(q.tax.rate * 100).toFixed(2)} %)` : t('impuestos') }) : q.tax.rate > 0 ? `${q.tax.name} (${+(q.tax.rate * 100).toFixed(2)} %)` : t('Impuestos')}{q.tax.country && <span className="text-muted"> · {countryName(q.tax.country)}</span>}</dt>
              <dd>{money(q.taxTotal, q.currency)}</dd>
            </div>
          </dl>
          <div className="mt-4 flex items-center justify-between rounded-xl bg-brand-50 px-4 py-3 text-xl font-extrabold"><span>{t('Total a pagar')}</span><span className="text-right text-brand-800">{money(q.total, q.currency)}{!moncash && <LocalEquivalent amount={q.total} className="text-brand-700" />}</span></div>
          {moncash ? (
            <p className="mt-3 flex items-center justify-between rounded-xl border border-line px-4 py-3 text-sm font-semibold" data-moncash-total><span>{t('Pagarás con MonCash')}</span><span>{gourdes(moncash.charge.amount)}</span></p>
          ) : <ChargeNotice total={q.total} currency={q.currency} className="mt-3" />}
          {choosePlace && !checkoutError && <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800" data-choose-hub>{choosePlaceText}</p>}
          {checkoutError && <div className="mt-3"><ErrorBox message={errorMessage(checkoutError)} onRetry={refreshAddressesAndQuote} /></div>}
          {method === 'CARD' && stripeKey ? (
            <StripePayButton place={() => placeOnline('CARD')} onPaid={onPaid} disabled={!canPlace} resetKey={`${resetKey}|${chosenCard?.id ?? 'new'}|${saveStripe}`} savedCard={!!chosenCard} />
          ) : method === 'PAYPAL' && paypalMethod ? (
            <PaypalPay clientId={paypalMethod.clientId} currency={q.currency} place={() => placeOnline('PAYPAL')} onPaid={onPaid} disabled={!canPlace} />
          ) : moncash ? (
            <Button size="lg" className="mt-5 h-14 w-full text-lg" onClick={payWithMoncash} loading={placing} disabled={!canPlace || quote.isFetching} data-moncash-pay>
              <Lock /> {t('Pagar con MonCash')}
            </Button>
          ) : (
          <Button size="lg" className="mt-5 h-14 w-full text-lg" onClick={place} loading={placing} disabled={!canPlace}>
            <Lock /> {t('Confirmar compra')}
          </Button>
          )}
          <p className="mt-3 flex items-center justify-center gap-1.5 text-sm text-muted"><ShieldCheck className="size-4 text-brand-600" /> {t('Tu pago es 100% seguro y encriptado.')}</p>
          <div className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-5 text-center text-xs">
            {[[ShieldCheck, t('Pago seguro'), t('Datos protegidos')], [PackageCheck, t('Compra protegida'), t('Garantía de entrega')], [Headphones, t('Soporte al cliente'), t('Siempre disponible')]].map(([I, lbl, d]: any) => (
              <div key={lbl}><I className="mx-auto size-6 text-brand-600" /><p className="mt-1 font-bold">{t(lbl)}</p><p className="text-muted">{d}</p></div>
            ))}
          </div>
        </aside>
      </div>
      {addrDialog.open && (
        <AddressDialog open onOpenChange={(o) => setAddrDialog({ open: o })} address={addrDialog.address} defaultCountry={cfg?.defaultCountry} onSaved={(a) => { refreshAddressesAndQuote(); setAddressId(a.id); }} />
      )}
    </div>
    </StripeBoundary>
  );
}
