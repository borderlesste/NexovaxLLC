'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ArrowLeft, Printer, Send } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { usePublicConfig } from '@/lib/config';
import { fmtDate, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { LogoMark } from '@/components/layout/logo';

export const LINE_LABEL: Record<string, string> = {
  COMMISSION: 'Comisión de la plataforma por la venta {r}',
  COMMISSION_REFUND: 'Comisión devuelta por reembolso de la venta {r}',
  ADJUSTMENT: 'Cargo al saldo',
};

export const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const s = new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Printable monthly commission invoice (frozen copy kept by the API). Shared by admin and seller pages. */
/** `sendPath` (admin only): POST endpoint that e-mails the invoice to the store again («Enviar al vendedor»). */
export function CommissionInvoiceView({ path, backHref, backLabel, sendPath }: { path: string; backHref: string; backLabel: string; sendPath?: string }) {
  const q = useQuery({ queryKey: ['commission-invoice', path], queryFn: () => get(path) });
  const cfg = usePublicConfig();
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (!sendPath) return;
    setSending(true);
    try {
      await post(sendPath, {});
      toast.success(t('Factura enviada al vendedor.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  };
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data;
  const cur = d.currency;
  const brand = cfg?.name || 'NEXOVAX';
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button variant="outline" size="sm" asChild><Link href={backHref}><ArrowLeft /> {backLabel}</Link></Button>
        <div className="flex flex-wrap gap-2">
          {sendPath && d.status === 'ISSUED' && <Button size="sm" variant="secondary" loading={sending} onClick={send} data-send-invoice><Send /> {t('Enviar al vendedor')}</Button>}
          <Button size="sm" onClick={() => window.print()}><Printer /> {t('Imprimir o guardar PDF')}</Button>
        </div>
      </div>
      <article data-print-area data-commission-invoice className="card mx-auto max-w-3xl p-6 text-sm sm:p-10">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
          <div className="flex items-center gap-3">
            <LogoMark className="size-12" />
            <div>
              <p className="text-xl font-black tracking-[0.08em]">{brand}</p>
              {d.issuer?.legalName && <p className="text-muted">{d.issuer.legalName}</p>}
              {d.issuer?.address && <p className="whitespace-pre-line text-muted">{d.issuer.address}</p>}
              {d.issuer?.taxId && <p className="text-muted">{t('ID fiscal')}: {d.issuer.taxId}</p>}
            </div>
          </div>
          <div className="text-right">
            <p className="text-lg font-extrabold">{t('Factura de comisiones')}</p>
            <p className="font-mono">{d.number}</p>
            <p className="text-muted">{t('Emitida el {a}', { a: fmtDate(d.issuedAt) })}</p>
            <p className="text-muted">{t('Periodo: {a}', { a: monthLabel(d.month) })}</p>
            {d.status === 'VOID' && <Badge tone="red" className="mt-1">{t('Anulada')}</Badge>}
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
          <div className="text-muted sm:text-right">
            <p>{t('Comisiones cobradas por el marketplace sobre tus ventas del periodo.')}</p>
            <p>{t('El importe ya se descontó de tus ventas: no hay nada que pagar aparte.')}</p>
          </div>
        </section>
        <table className="mt-4 w-full text-sm">
          <thead className="text-left text-xs font-semibold text-muted"><tr><th className="py-2">{t('Fecha')}</th><th>{t('Concepto')}</th><th className="text-right">{t('Importe')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {(d.lines ?? []).map((l: any, i: number) => (
              <tr key={i}>
                <td className="py-2 pr-3 text-muted">{fmtDate(l.at)}</td>
                <td>{l.kind === 'ADJUSTMENT' ? `${t(LINE_LABEL.ADJUSTMENT)}: ${l.description.replace(/^Cargo al saldo:\s*/, '')}` : t(LINE_LABEL[l.kind] ?? l.description, { r: l.ref ?? '' })}</td>
                <td className={`text-right tabular-nums ${Number(l.amount) < 0 ? 'text-emerald-700' : ''}`}>{money(l.amount, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="ml-auto mt-4 grid max-w-xs gap-1 border-t border-line pt-3">
          <p className="flex justify-between"><span>{t('Subtotal')}</span><span className="tabular-nums">{money(d.subtotal, cur)}</span></p>
          {Number(d.tax) > 0 && <p className="flex justify-between"><span>{d.taxLabel} ({d.taxRate} %)</span><span className="tabular-nums">{money(d.tax, cur)}</span></p>}
          <p className="flex justify-between text-base font-extrabold"><span>{t('Total')}</span><span className="tabular-nums">{money(d.total, cur)}</span></p>
        </div>
        {d.status === 'VOID' && <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs text-red-800">{t('Anulada el {a}: {b}', { a: fmtDate(d.voidedAt), b: d.voidReason ?? '' })}{d.replacedBy ? ` ${t('Reemplazada por {a}.', { a: d.replacedBy })}` : ''}</p>}
        {d.replaces && <p className="mt-2 text-xs text-muted">{t('Reemplaza a la factura {a}.', { a: d.replaces })}</p>}
        {d.notes && <p className="mt-6 whitespace-pre-line border-t border-line pt-4 text-xs text-muted">{d.notes}</p>}
      </article>
    </div>
  );
}
