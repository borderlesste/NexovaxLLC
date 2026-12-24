'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer, Send } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { usePublicConfig } from '@/lib/config';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { LogoMark } from '@/components/layout/logo';

/** Why the invoice reached the store's panel but not its inbox. */
const NOT_EMAILED: Record<string, string> = {
  NO_CONTACT: 'la tienda no tiene un correo de contacto.',
  DISABLED: 'el envío de correos no está configurado en el servidor.',
  SKIPPED: 'la tienda desactivó estos avisos o las notificaciones por correo están apagadas.',
  SUPPRESSED: 'su dirección no admite correos.',
};

const n = (v: unknown) => Number(v ?? 0);
const Row = ({ label, value, minus, strong }: { label: string; value: string; minus?: boolean; strong?: boolean }) => (
  <p className={`flex justify-between gap-4 ${strong ? 'border-t border-line pt-1.5 text-base font-extrabold' : ''}`}>
    <span className={strong ? '' : 'text-muted'}>{label}</span><span className="whitespace-nowrap tabular-nums">{minus ? '− ' : ''}{value}</span>
  </p>
);

/**
 * Printable invoice of one store order with the commission breakdown. Shared by Admin → Pedidos and, when the team
 * sent it, Vendedor → Finanzas. All the figures come from the API (amounts frozen with the order, minus refunds).
 * `send` (admin only) shows «Enviar al vendedor».
 */
export function OrderInvoiceView({ path, back, send }: { path: string; back: (d: any) => { href: string; label: string }; send?: boolean }) {
  const q = useQuery({ queryKey: ['order-invoice', path], queryFn: () => get(path) });
  const cfg = usePublicConfig();
  const [sending, setSending] = useState(false);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data;
  const cur = d.currency;
  const m = (v: unknown) => money(v as string, cur);
  const nav = back(d);
  const refunded = n(d.final.refunded) > 0;
  const hasDiscount = n(d.totals.discount) > 0;

  const sendToStore = async () => {
    setSending(true);
    try {
      const r = await post(`${path}/send`, {});
      if (r.emailed) toast.success(t('Factura enviada al vendedor.'));
      else toast.warning(`${t('El vendedor ya puede verla en su panel, pero el correo no salió:')} ${t(NOT_EMAILED[r.email] ?? 'hubo un problema al enviarlo. Inténtalo de nuevo en unos minutos.')}`);
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button variant="outline" size="sm" asChild><Link href={nav.href}><ArrowLeft /> {nav.label}</Link></Button>
        <div className="flex flex-wrap items-center gap-2">
          {send && d.sentAt && <span className="text-xs text-muted" data-invoice-sent>{t(d.emailedAt ? 'Enviada el {a}' : 'Compartida en su panel el {a}', { a: fmtDateTime(d.emailedAt ?? d.sentAt) })}</span>}
          {send && <Button size="sm" variant="secondary" loading={sending} onClick={sendToStore} data-send-invoice><Send /> {t('Enviar al vendedor')}</Button>}
          <Button size="sm" onClick={() => window.print()}><Printer /> {t('Imprimir o guardar PDF')}</Button>
        </div>
      </div>
      <article data-print-area data-order-invoice className="card mx-auto max-w-3xl p-6 text-sm sm:p-10">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
          <div className="flex items-center gap-3">
            <LogoMark className="size-12" />
            <div>
              <p className="text-xl font-black tracking-[0.08em]">{cfg?.name || 'NEXOVAX'}</p>
              {d.issuer?.legalName && <p className="text-muted">{d.issuer.legalName}</p>}
              {d.issuer?.address && <p className="whitespace-pre-line text-muted">{d.issuer.address}</p>}
              {d.issuer?.taxId && <p className="text-muted">{t('ID fiscal')}: {d.issuer.taxId}</p>}
            </div>
          </div>
          <div className="sm:text-right">
            <p className="text-lg font-extrabold">{t('Factura del pedido')}</p>
            <p className="font-mono">{d.number}</p>
            <p className="text-muted">{t('Pedido {n}', { n: d.order })}</p>
            {d.paidAt && <p className="text-muted">{t('Pagado el {a}', { a: fmtDate(d.paidAt) })}</p>}
            {d.cancelled && <Badge tone="red" className="mt-1">{t('Pedido cancelado')}</Badge>}
            {d.test && <Badge tone="amber" className="mt-1">{t('Pedido de prueba: no es una venta')}</Badge>}
          </div>
        </header>

        <section className="grid gap-4 border-b border-line py-5 sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold uppercase text-muted">{t('Facturar a')}</p>
            <p className="font-semibold">{d.billTo?.name}</p>
            {d.billTo?.name !== d.billTo?.store && <p className="text-muted">{t('Tienda')}: {d.billTo?.store}</p>}
            {d.billTo?.address && <p className="whitespace-pre-line text-muted">{d.billTo.address}</p>}
            {d.billTo?.taxIdLast4 && <p className="text-muted">{t('ID fiscal')}: ••••{d.billTo.taxIdLast4}</p>}
          </div>
          {d.buyer && <div className="sm:text-right"><p className="text-xs font-semibold uppercase text-muted">{t('Comprador')}</p><p className="font-semibold">{d.buyer}</p></div>}
        </section>

        <div className="overflow-x-auto">
          <table className="mt-4 w-full min-w-[540px]">
            <thead className="text-left text-xs font-semibold text-muted"><tr>
              <th className="py-2">{t('Producto')}</th><th className="px-2 text-center">{t('Cant.')}</th><th className="px-2 text-right">{t('Precio')}</th>
              {hasDiscount && <th className="px-2 text-right">{t('Cupón')}</th>}
              <th className="px-2 text-right">{t('Venta')}</th><th className="pl-2 text-right">{t('Comisión')}</th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {d.items.map((i: any, k: number) => (
                <tr key={k} className="break-inside-avoid align-top">
                  <td className="py-2 pr-2"><p className="font-semibold">{i.title}</p>{(i.variant || i.sku) && <p className="text-xs text-muted">{[i.variant, i.sku && `${t('SKU')} ${i.sku}`].filter(Boolean).join(' · ')}</p>}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{i.quantity}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{m(i.unitPrice)}</td>
                  {hasDiscount && <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{n(i.discount) > 0 ? `− ${m(i.discount)}` : '—'}</td>}
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{m(i.net)}</td>
                  <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums">− {m(i.commission)}{i.commissionRate != null && <span className="block text-xs text-muted">{i.commissionRate} %</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <section className="mt-4 grid gap-6 border-t border-line pt-4 sm:grid-cols-2 print:grid-cols-2">
          <div className="grid content-start gap-1" data-invoice-buyer-total>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">{t('Lo que pagó el comprador')}</p>
            <Row label={t('Productos')} value={m(d.totals.products)} />
            <Row label={t('Envío')} value={m(d.totals.shipping)} />
            <Row label={t('Impuestos')} value={m(d.totals.tax)} />
            <Row label={t('Total')} value={m(d.totals.total)} strong />
            {refunded && <Row label={t('Reembolsado al comprador')} value={m(d.final.refunded)} minus />}
          </div>
          <div className="grid content-start gap-1" data-invoice-store-total>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">{t('Lo que recibe la tienda')}</p>
            <Row label={t('Venta de productos')} value={m(hasDiscount ? d.totals.gross : d.totals.products)} />
            {hasDiscount && <Row label={t('Descuento por cupón')} value={m(d.totals.discount)} minus />}
            <Row label={t('Comisión de la plataforma')} value={m(d.totals.commission)} minus />
            {n(d.totals.affiliate) > 0 && <Row label={t('Comisión de afiliado')} value={m(d.totals.affiliate)} minus />}
            {refunded && <Row label={t('Devuelto por reembolsos')} value={m(d.final.storeReturned)} minus />}
            <Row label={t('Ganancia de la tienda')} value={m(d.final.earnings)} strong />
          </div>
        </section>

        {d.refunds.length > 0 && (
          <section className="mt-5 break-inside-avoid border-t border-line pt-4">
            <p className="text-xs font-semibold uppercase text-muted">{t('Reembolsos de este pedido')}</p>
            <div className="overflow-x-auto"><table className="mt-1 w-full min-w-[540px]">
              <thead className="text-left text-xs font-semibold text-muted"><tr><th className="py-1.5">{t('Reembolso')}</th><th>{t('Fecha')}</th><th className="text-right">{t('Al comprador')}</th><th className="text-right">{t('Comisión devuelta')}</th><th className="text-right">{t('Devuelto por la tienda')}</th></tr></thead>
              <tbody className="divide-y divide-line">{d.refunds.map((r: any) => (
                <tr key={r.number}><td className="py-1.5 font-mono text-xs">{r.number}</td><td className="text-muted">{fmtDate(r.at)}</td><td className="text-right tabular-nums">{m(r.amount)}</td><td className="text-right tabular-nums">{m(r.commission)}</td><td className="text-right tabular-nums">{m(r.store)}</td></tr>
              ))}</tbody>
            </table></div>
            <p className="mt-2 text-right">{t('Comisión final del pedido')}: <b className="tabular-nums">{m(d.final.commission)}</b></p>
          </section>
        )}

        <footer className="mt-6 space-y-1 border-t border-line pt-4 text-xs text-muted">
          <p>{t('La comisión ya se descontó de esta venta: no hay nada que pagar aparte.')} {d.monthlyInvoice
            ? t('Está incluida en la factura mensual {a}; no se cobra dos veces.', { a: d.monthlyInvoice.number })
            : t('La factura mensual de comisiones la resume; no se cobra dos veces.')}</p>
          <p>{t('El envío se liquida aparte y los impuestos los recauda el marketplace: no forman parte de esta ganancia.')}</p>
          <p>{t('Emitido el {date}', { date: fmtDateTime(new Date()) })}</p>
        </footer>
      </article>
    </div>
  );
}
