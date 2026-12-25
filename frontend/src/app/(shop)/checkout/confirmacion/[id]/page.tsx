'use client';
import Link from 'next/link';
import { use, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Clock, Copy, Landmark, Package, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { get, post } from '@/lib/api';
import { fmtDateTime, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { getLocale, t } from '@/lib/i18n';
import { ga } from '@/lib/ga';
import { trackSearchPurchase } from '@/lib/search-analytics';

export default function ConfirmationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const locale = getLocale();
  const q = useQuery({ queryKey: ['checkout', id], queryFn: () => get(`/checkout/${id}`), refetchInterval: (query) => (['REQUIRES_ACTION', 'PROCESSING'].includes(query.state.data?.paymentStatus) && !query.state.data?.orderId ? 15_000 : false) });
  // Return from a 3-D Secure redirect: verify the card payment with Stripe once.
  const verified = useRef(false);
  useEffect(() => {
    const r = q.data;
    if (!r || verified.current || r.orderId || r.provider !== 'STRIPE' || !['REQUIRES_ACTION', 'REQUIRES_PAYMENT_METHOD'].includes(r.paymentStatus)) return;
    verified.current = true;
    post(`/checkout/${id}/payments/stripe/confirm`).then(() => q.refetch()).catch((e) => toast.error(e?.message ?? t('El pago aún no se ha completado.')));
  }, [q.data, id, q]);
  // GA4 purchase, once per confirmed order (only with analytics consent).
  useEffect(() => {
    const r = q.data;
    if (r?.orderId) ga.purchase(r.orderNumber ?? r.orderId, r.currency, Number(r.amount) || 0);
    // Search analytics: searches whose clicked product is in this order count as bought (no identity stored).
    if (r?.orderId) trackSearchPurchase(r.orderId);
  }, [q.data]);
  if (q.isLoading) return <PageLoader />;
  if (q.isError) return <div className="mx-auto max-w-2xl px-4 py-16"><ErrorBox message={t('No encontramos esta compra.')} /></div>;
  const r = q.data;
  const paid = !!r.orderId;
  const failed = !paid && ['CANCELLED', 'FAILED'].includes(r.paymentStatus);
  if (failed)
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <div className="card p-8 text-center" data-payment-failed>
          <XCircle className="mx-auto size-16 text-red-500" />
          <h1 className="mt-4 text-3xl font-extrabold">{r.expired ? t('Se acabó el tiempo para pagar') : t('No se pudo completar el pago')}</h1>
          <p className="mt-2 text-muted">{r.closedTransferReference ? t('La compra se cerró sin recibir tu transferencia y los productos volvieron a la venta. Si no la enviaste, no la envíes ahora: vuelve a comprar desde el carrito.') : r.expired ? t('La compra se cerró y no se te cobró. Tus productos siguen en el carrito: puedes volver a iniciar la compra.') : t('El procesador rechazó el pago y no se te cobró. Tus productos siguen en el carrito: puedes intentarlo de nuevo con otro medio de pago.')}</p>
          {r.closedTransferReference && <p className="mt-3 text-sm font-semibold">{t('¿Ya enviaste el dinero? Escríbenos con la referencia {a} y el comprobante para completar la compra o devolvértelo.', { a: r.closedTransferReference })} <Link href="/ayuda/reportar" className="text-brand-600 underline">{t('Contactar soporte')}</Link></p>}
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Button asChild><Link href="/carrito">{t('Volver al carrito')}</Link></Button>
            <Button variant="outline" asChild><Link href="/catalogo">{t('Seguir comprando')}</Link></Button>
          </div>
        </div>
      </div>
    );
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success(t('Copiado.')));
  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <div className="card p-8 text-center">
        {paid ? <CheckCircle2 className="mx-auto size-16 text-emerald-500" /> : <Clock className="mx-auto size-16 text-amber-500" />}
        <h1 className="mt-4 text-3xl font-extrabold">{paid ? t('¡Gracias por tu compra!') : t('Tu pedido está reservado')}</h1>
        <p className="mt-2 text-muted">
          {paid
            ? t('Tu pedido {a} fue confirmado. Te avisaremos cuando la tienda lo despache.', { a: r.orderNumber })
            : r.bankTransfer
              ? t('Completa la transferencia bancaria para confirmar tu pedido.')
              : r.paymentStatus === 'PROCESSING'
                ? t('PayPal o tu banco aún está procesando el pago. Tu pedido queda reservado y te avisaremos en cuanto se confirme; esta página se actualiza sola.')
                : t('Estamos confirmando tu pago con el procesador. Esta página se actualizará automáticamente.')}
        </p>
        <p className="mt-4 text-2xl font-extrabold">{money(r.amount, r.currency)}</p>
        {!paid && r.reservedUntil && <p className="mt-2 text-sm font-semibold" data-reserved-until>{t('Si el pago no llega antes del {a}, la compra se cierra y los productos vuelven a la venta.', { a: fmtDateTime(r.reservedUntil) })}</p>}
        {r.bankTransfer && (
          <div className="mt-6 rounded-xl border border-line bg-surface p-5 text-left text-sm">
            <p className="mb-3 flex items-center gap-2 font-bold"><Landmark className="size-5 text-brand-600" /> {t('Datos para la transferencia')}</p>
            {([
              [t('Banco'), r.bankTransfer.bank, false],
              [t('Titular'), r.bankTransfer.accountName, false],
              [t('Cuenta'), r.bankTransfer.accountNumber, true],
              ...(r.bankTransfer.routingOrSwift ? [['Routing / SWIFT', r.bankTransfer.routingOrSwift, false]] : []),
              ...(r.bankTransfer.iban ? [['IBAN', r.bankTransfer.iban, true]] : []),
              [t('Monto exacto'), money(r.amount, r.currency), false],
              [t('Referencia'), r.bankTransfer.reference, true],
            ] as Array<[string, string, boolean]>).map(([k, v, copyable]) => (
              <div key={k} className="flex items-center justify-between border-b border-line py-2 last:border-0">
                <span className="text-muted">{k}</span>
                <span className="flex items-center gap-2 font-semibold">{v} {copyable ? <button onClick={() => copy(String(v))} aria-label={t('Copiar')}><Copy className="size-4 text-brand-600" /></button> : null}</span>
              </div>
            ))}
            <p className="mt-3 text-xs text-muted">{(locale !== 'es' && r.bankTransfer[({ en: 'instructionsEn', fr: 'instructionsFr', ht: 'instructionsHt', pt: 'instructionsPt' } as const)[locale]]) || r.bankTransfer.instructions}</p>
          </div>
        )}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {paid ? (
            <Button asChild><Link href={`/cuenta/pedidos/${r.orderId}`}><Package /> {t('Ver mi pedido')}</Link></Button>
          ) : (
            <Button asChild><Link href="/cuenta/pedidos">{t('Ir a mis pedidos')}</Link></Button>
          )}
          {!paid && r.provider === 'MONCASH' && <Button variant="outline" asChild><Link href="/checkout/moncash">{t('Pagar en MonCash')}</Link></Button>}
          <Button variant="outline" asChild><Link href="/catalogo">{t('Seguir comprando')}</Link></Button>
        </div>
      </div>
    </div>
  );
}
