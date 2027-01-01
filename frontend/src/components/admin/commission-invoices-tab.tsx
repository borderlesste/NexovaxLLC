'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CalendarCheck, FileText, Send } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';
import { cn, money } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty, PageLoader, Switch } from '@/components/ui/misc';
import { PagedArea, PagedList } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { monthLabel } from '@/components/finance/commission-invoice';
import { InvoiceFilters, invoiceDay, type InvoiceSearchState } from './invoice-search';

const KEY = 'admin-commission-invoices';
interface InvoiceRow { id: string; number: string; sellerId: string; store: string; month: string; currency: string; status: 'ISSUED' | 'VOID'; total: string; issuedAt: string; emailedAt: string | null }
interface Result { items: InvoiceRow[]; total: number; page: number; pageSize: number; timeZone: string }

const lastMonths = (n: number) => {
  const out: string[] = [];
  const d = new Date();
  for (let i = 1; i <= n; i++) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
};

/** Every commission invoice issued, of any month: find it, print it, send it again or void it. */
function IssuedInvoices({ search }: { search: InvoiceSearchState }) {
  const qc = useQueryClient();
  const { query, page } = search;
  const q = useQuery({
    queryKey: [KEY, 'search', query, page],
    // While paging, the page on screen stays until the next one arrives.
    placeholderData: (prev: Result | undefined, prevQuery) => (prevQuery?.queryKey[2] === query ? prev : undefined),
    queryFn: () => get<Result>(`/admin/commission-invoices/search?${query}&page=${page}`),
  });
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<InvoiceRow | null>(null);
  const [reason, setReason] = useState('');
  const [reissue, setReissue] = useState(true);
  const [sending, setSending] = useState<string | null>(null);
  const sendToSeller = async (id: string) => {
    setSending(id);
    try {
      await post(`/admin/commission-invoices/${id}/send`, {});
      toast.success(t('Factura enviada al vendedor.'));
      qc.invalidateQueries({ queryKey: [KEY] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(null);
    }
  };
  const doVoid = async () => {
    setBusy(true);
    try {
      await post(`/admin/commission-invoices/${voiding!.id}/void`, { reason: reason.trim(), reissue });
      toast.success(reissue ? t('Factura anulada y reemplazada.') : t('Factura anulada.'));
      setVoiding(null);
      qc.invalidateQueries({ queryKey: [KEY] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const d = q.data;
  return (
    <Card data-commission-invoices>
      <CardHeader icon={<FileText />} title={t('Facturas de comisión')} subtitle={t('Una al mes por tienda, con las comisiones cobradas menos las devueltas por reembolsos.')} />
      <InvoiceFilters search={search} placeholder={t('Tienda o número de factura')} dateHint={t('Las fechas son las de emisión de la factura.')} />
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : d?.items.length ? (
        <PagedArea always label={d.total === 1 ? 'factura' : 'facturas'} className={cn('overflow-x-auto border-t border-line transition-opacity', q.isPlaceholderData && 'opacity-60')}
          pager={{ page: d.page, pages: Math.max(1, Math.ceil(d.total / d.pageSize)), pageSize: d.pageSize, total: d.total, resetKey: query, setPage: (p) => search.set({ page: p }) }}>
          <table className="w-full min-w-[980px] text-sm [&_:is(th,td):last-child]:pr-5! [&_:is(th,td):not(:first-child)]:px-3">
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Factura')}</th><th>{t('Tienda')}</th><th>{t('Periodo')}</th><th>{t('Emitida')}</th><th>{t('Estado')}</th><th className="text-right">{t('Total')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">{d.items.map((i) => {
              const href = search.invoiceHref(`/admin/facturacion/${i.id}`);
              return (
                <tr key={i.id}>
                  <td className="whitespace-nowrap px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={href}>{i.number}</Link></td>
                  <td><Link className="hover:underline" href={`/admin/vendedores/${i.sellerId}`}>{i.store}</Link></td>
                  <td className="whitespace-nowrap">{monthLabel(i.month)}</td>
                  <td className="whitespace-nowrap text-muted">{invoiceDay(i.issuedAt, d.timeZone)}{i.emailedAt ? ` · ${t('enviada')}` : ''}</td>
                  <td><Badge tone={i.status === 'VOID' ? 'red' : 'green'}>{i.status === 'VOID' ? t('Anulada') : t('Emitida')}</Badge></td>
                  <td className="whitespace-nowrap text-right font-semibold tabular-nums">{money(i.total, i.currency)}</td>
                  <td className="text-right">{i.status === 'ISSUED' && <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" asChild><Link href={href}><FileText /> {t('PDF')}</Link></Button><Button size="sm" variant="ghost" loading={sending === i.id} onClick={() => sendToSeller(i.id)} data-send-invoice><Send /> {t('Enviar al vendedor')}</Button><Button size="sm" variant="ghost" onClick={() => { setVoiding(i); setReason(''); setReissue(true); }}><Ban /> {t('Anular')}</Button></div>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </PagedArea>
      ) : search.filtered ? <Empty icon={<FileText />} title={t('Ninguna factura coincide con la búsqueda')} />
        : <Empty icon={<FileText />} title={t('Aún no hay facturas de comisión')} description={t('Se emiten solas cada mes, o a mano en «Emisión por mes».')} />}
      <Dialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)} title={t('Anular la factura {n}', { n: voiding?.number ?? '' })}
        description={t('La factura anulada se conserva con el motivo. No se puede deshacer.')}
        footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>{t('Cancelar')}</Button><Button variant="dangerSolid" loading={busy} disabled={reason.trim().length < 10} onClick={doVoid}>{t('Anular')}</Button></>}>
        <div className="grid gap-3">
          <Field label={t('Motivo')} required hint={t('Al menos 10 caracteres.')}><Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <label className="flex items-center justify-between gap-3 text-sm"><span>{t('Emitir una nueva factura con los datos actuales')}</span><Switch checked={reissue} onCheckedChange={setReissue} /></label>
        </div>
      </Dialog>
    </Card>
  );
}

/** What each store is billed for a month (from the ledger) and the button that issues what is missing. */
function MonthIssuing({ invoiceHref }: { invoiceHref: InvoiceSearchState['invoiceHref'] }) {
  const qc = useQueryClient();
  const months = lastMonths(12);
  const [month, setMonth] = useState(months[0]);
  const q = useQuery({ queryKey: [KEY, 'month', month], queryFn: () => get(`/admin/commission-invoices/month/${month}`) });
  const pageSize = useSellerStatsRows().adminListRows;
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const pending = (d?.stores ?? []).filter((s: any) => !s.invoice && Number(s.subtotal) > 0).length;
  const issue = async () => {
    setBusy(true);
    try {
      const r = await post('/admin/commission-invoices/issue', { month });
      toast.success(t('Facturas emitidas: {n}.', { n: r.issued }));
      qc.invalidateQueries({ queryKey: [KEY] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card data-invoice-month>
      <CardHeader className="flex-wrap" icon={<CalendarCheck />} title={t('Emisión por mes')}
        subtitle={!d ? undefined : d.rules.enabled ? t('Emisión automática el día {d} de cada mes.', { d: d.rules.autoIssueDay }) : t('La emisión automática está desactivada.')}
        action={<div className="flex flex-wrap items-center justify-end gap-2">
          <Select aria-label={t('Mes')} value={month} onChange={(e) => setMonth(e.target.value)} className="w-52">{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</Select>
          <Button onClick={issue} loading={busy} disabled={!d?.ended || pending === 0}><Send /> {t('Emitir facturas pendientes ({n})', { n: pending })}</Button>
        </div>} />
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : d.stores.length ? (
        <PagedList<any> items={d.stores} pageSize={pageSize} resetKey={month} always label={d.stores.length === 1 ? 'vendedor' : 'vendedores'} className="overflow-x-auto">{(rows) => <table className="w-full min-w-[640px] text-sm [&_:is(th,td):last-child]:pr-5! [&_:is(th,td):not(:first-child)]:px-3">
          <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Tienda')}</th><th>{t('Movimientos')}</th><th className="text-right">{t('Comisión neta')}</th><th>{t('Factura')}</th></tr></thead>
          <tbody className="divide-y divide-line">{rows.map((s) => (
            <tr key={`${s.sellerId}-${s.currency}`}>
              <td className="px-5 py-3 font-semibold"><Link className="hover:underline" href={`/admin/vendedores/${s.sellerId}`}>{s.store}</Link></td>
              <td className="text-muted">{s.lines}</td>
              <td className="text-right tabular-nums">{money(s.subtotal, s.currency)}</td>
              <td>{s.invoice ? <Link className="font-mono text-brand-700 hover:underline" href={invoiceHref(`/admin/facturacion/${s.invoice.id}`)}>{s.invoice.number}</Link>
                : Number(s.subtotal) > 0 ? <span className="text-xs text-amber-700">{t('Pendiente')}</span> : <span className="text-xs text-muted">{t('Sin factura (neto 0)')}</span>}</td>
            </tr>
          ))}</tbody></table>}</PagedList>
      ) : <Empty title={t('Ninguna tienda pagó comisión este mes.')} />}
      {d && !d.ended && <p className="px-5 pb-5 text-xs text-muted">{t('El mes aún no termina: las facturas se emiten después.')}</p>}
    </Card>
  );
}

/** Facturación → Comisiones. */
export function CommissionInvoicesTab({ search }: { search: InvoiceSearchState }) {
  return (
    <div className="grid grid-cols-1 gap-5">
      <IssuedInvoices search={search} />
      <MonthIssuing invoiceHref={search.invoiceHref} />
    </div>
  );
}
