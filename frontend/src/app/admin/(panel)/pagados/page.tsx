'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Download, Inbox, Landmark, Percent, RotateCcw, Store, Truck, Users, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { get } from '@/lib/api';
import { cn, fmtDate, fmtDateTime, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Checkbox, Empty, PageLoader } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';

type PaidType = 'SELLER_PAYOUT' | 'CUSTOMER_REFUND' | 'AFFILIATE_PAYOUT' | 'TAX_REMITTANCE' | 'SHIPPING_LABEL' | 'HUB_PAYOUT';
type Row = {
  id: string; type: PaidType; date: string; party: string | null; partyId: string | null; amount: string; currency: string;
  method: string | null; reference: string | null; document: string | null; documentId: string | null; batch: string | null; batchId: string | null;
  status: 'PAID' | 'REVERSED' | 'VOIDED'; paidBy: string | null; environment: string | null; detail: string | null; periodFrom: string | null; periodTo: string | null;
};
type Data = { rows: Row[]; truncated: boolean; summary: { type: PaidType; currency: string; count: number; amount: string }[]; totals: { currency: string; amount: string }[] };

const TYPES: PaidType[] = ['SELLER_PAYOUT', 'CUSTOMER_REFUND', 'AFFILIATE_PAYOUT', 'TAX_REMITTANCE', 'SHIPPING_LABEL', 'HUB_PAYOUT'];
const TYPE_LABEL: Record<PaidType, string> = {
  SELLER_PAYOUT: 'Retiros a tiendas',
  CUSTOMER_REFUND: 'Reembolsos a clientes',
  AFFILIATE_PAYOUT: 'Comisiones de afiliados',
  TAX_REMITTANCE: 'Impuestos pagados',
  SHIPPING_LABEL: 'Etiquetas de envío',
  HUB_PAYOUT: 'Pagos a Hubs',
};
const TYPE_ICON: Record<PaidType, React.ReactNode> = {
  SELLER_PAYOUT: <Store />, CUSTOMER_REFUND: <RotateCcw />, AFFILIATE_PAYOUT: <Users />, TAX_REMITTANCE: <Percent />, SHIPPING_LABEL: <Truck />, HUB_PAYOUT: <Warehouse />,
};
const METHOD_LABEL: Record<string, string> = {
  MANUAL_BANK_TRANSFER: 'Transferencia bancaria',
  BANK_TRANSFER: 'Transferencia bancaria',
  BANK: 'Transferencia bancaria',
  BATCH_FILE: 'Pago por lote',
  MANUAL: 'Pago manual',
  STRIPE: 'Stripe',
  PAYPAL: 'PayPal',
  MONCASH: 'MonCash',
  NATCASH: 'NatCash',
  SHIPPO: 'Shippo',
};
const STATUS_LABEL: Record<Row['status'], string> = { PAID: 'Pagado', REVERSED: 'Revertido', VOIDED: 'Anulada' };

const methodOf = (m: string | null) => (m ? (METHOD_LABEL[m] ? t(METHOD_LABEL[m]) : m) : '—');
const partyOf = (r: Row) =>
  r.type === 'TAX_REMITTANCE' ? t('Autoridad fiscal') : r.type === 'SHIPPING_LABEL' ? methodOf(r.party) : r.party ?? '—';
const partyHref = (r: Row) => (r.type === 'SELLER_PAYOUT' && r.partyId ? `/admin/vendedores/${r.partyId}` : null);
function documentHref(r: Row) {
  if (r.type === 'SELLER_PAYOUT' && r.document) return `/admin/solicitudes?stage=all&q=${encodeURIComponent(r.document)}`;
  if ((r.type === 'CUSTOMER_REFUND' || r.type === 'SHIPPING_LABEL') && r.documentId) return `/admin/pedidos/${r.documentId}`;
  if (r.type === 'TAX_REMITTANCE') return '/admin/finanzas';
  if (r.type === 'AFFILIATE_PAYOUT') return '/admin/comisiones';
  if (r.type === 'HUB_PAYOUT' && r.documentId) return `/admin/hubs/${r.documentId}`;
  return null;
}
function detailOf(r: Row) {
  if (r.type === 'TAX_REMITTANCE' && (r.periodFrom || r.periodTo))
    return t('Periodo {a} – {b}', { a: r.periodFrom ? fmtDate(`${r.periodFrom.slice(0, 10)}T12:00:00`) : '…', b: r.periodTo ? fmtDate(`${r.periodTo.slice(0, 10)}T12:00:00`) : '…' }) + (r.detail ? ` · ${r.detail}` : '');
  if (r.type === 'CUSTOMER_REFUND' && r.detail) return t('Reembolso {n}', { n: r.detail });
  return r.detail;
}
const sumText = (items: { currency: string; amount: string }[]) => items.map((x) => money(x.amount, x.currency)).join(' · ') || money(0);

/** Admin → Pagados: history of every payment the marketplace has made (store payouts, refunds, affiliates, taxes, labels). */
export default function PaidHistoryPage() {
  const pageSize = useSellerStatsRows().adminListRows;
  const [type, setType] = useState<PaidType | ''>('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [test, setTest] = useState(false);
  // Deep links, e.g. /admin/pagados?type=SELLER_PAYOUT&q=PO-123
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const ty = p.get('type') as PaidType | null;
    if (ty && TYPES.includes(ty)) setType(ty);
    if (p.get('q')) { setSearch(p.get('q')!); setQ(p.get('q')!); }
  }, []);
  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(h); }, [search]);
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (q) params.set('q', q);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (test) params.set('test', '1');
  const data = useQuery({ queryKey: ['admin-paid-history', params.toString()], queryFn: () => get<Data>(`/admin/paid-history?${params}`), placeholderData: (prev) => prev });
  // Type cards keep showing every type while one is selected: their figures come from a query without the type filter.
  const allParams = new URLSearchParams(params);
  allParams.delete('type');
  const all = useQuery({ queryKey: ['admin-paid-history', allParams.toString()], queryFn: () => get<Data>(`/admin/paid-history?${allParams}`), placeholderData: (prev) => prev, enabled: !!type });
  if (data.isLoading) return <PageLoader />;
  if (queryFailed(data)) return <QueryError q={data} className="" />;
  const d = data.data!;
  const rows = d.rows;
  const summary = (type ? all.data?.summary : d.summary) ?? d.summary;
  const filtered = !!(type || search || from || to);
  const copy = async (ref: string) => {
    try { await navigator.clipboard.writeText(ref); toast.success(t('Referencia copiada.')); } catch { toast.error(t('No se pudo copiar.')); }
  };
  const exportCsv = () => {
    const csv = [[t('Fecha'), t('Tipo'), t('Pagado a'), t('Detalle'), t('Método'), t('Referencia'), t('Documento'), t('Lote'), t('Monto'), t('Moneda'), t('Estado'), t('Pagado por')],
      ...rows.map((r) => [r.date?.slice(0, 19).replace('T', ' ') ?? '', t(TYPE_LABEL[r.type]), partyOf(r), detailOf(r) ?? '', methodOf(r.method), r.reference ?? '', r.document ?? '', r.batch ?? '',
        r.amount, r.currency, t(STATUS_LABEL[r.status]), r.paidBy ?? ''])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(csv)], { type: 'text/csv' }));
    a.download = 'pagos-realizados.csv'; a.click();
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas') }, { label: t('Pagados') }]} title={t('Historial de pagos realizados')}
        description={t('Todos los pagos que ha hecho la plataforma: retiros a tiendas, reembolsos a clientes, comisiones de afiliados, impuestos, etiquetas de envío y pagos a Hubs. El dinero que entra está en Referencias bancarias.')}
        actions={<>
          <Button variant="secondary" asChild><Link href="/admin/solicitudes"><Inbox /> {t('Solicitudes de retiro')}</Link></Button>
          <Button variant="secondary" asChild><Link href="/admin/referencias-bancarias"><Landmark /> {t('Referencias bancarias')}</Link></Button>
          <Button variant="secondary" onClick={exportCsv} disabled={!rows.length}><Download /> {t('Exportar')}</Button>
        </>} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" data-paid-summary>
        {TYPES.filter((ty) => ty !== 'HUB_PAYOUT' || type === ty || summary.some((s) => s.type === ty)).map((ty) => {
          const items = summary.filter((s) => s.type === ty);
          const count = items.reduce((a, s) => a + s.count, 0);
          const active = type === ty;
          return (
            <button key={ty} type="button" onClick={() => setType(active ? '' : ty)} aria-pressed={active}
              className={cn('rounded-2xl border bg-white p-4 text-left shadow-sm transition hover:border-brand-300', active ? 'border-brand-500 ring-2 ring-brand-100' : 'border-line')}>
              <span className="flex items-center gap-2 text-sm font-medium text-muted">
                <span className="grid size-8 place-items-center rounded-lg bg-brand-50 text-brand-600 [&_svg]:size-4">{TYPE_ICON[ty]}</span>{t(TYPE_LABEL[ty])}
              </span>
              <span className="mt-2 block text-xl font-extrabold tracking-tight text-ink">{sumText(items)}</span>
              <span className="mt-0.5 block text-xs text-muted">{t('{n} pago(s)', { n: count })}</span>
            </button>
          );
        })}
      </div>

      <Card className="mt-5 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-60"><span className="mb-1 block text-xs font-semibold text-muted">{t('Tipo')}</span>
            <Select value={type} onChange={(e) => setType(e.target.value as PaidType | '')}>
              <option value="">{t('Todos los tipos')}</option>
              {TYPES.map((k) => <option key={k} value={k}>{t(TYPE_LABEL[k])}</option>)}
            </Select>
          </div>
          <div className="w-full sm:w-72"><span className="mb-1 block text-xs font-semibold text-muted">{t('Buscar')}</span>
            <Input placeholder={t('Tienda, cliente, referencia o documento...')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div><span className="mb-1 block text-xs font-semibold text-muted">{t('Desde')}</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div><span className="mb-1 block text-xs font-semibold text-muted">{t('Hasta')}</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <Checkbox className="pb-2" checked={test} onChange={setTest} label={t('Incluir pagos de prueba')} />
          {filtered && <Button variant="ghost" onClick={() => { setType(''); setSearch(''); setFrom(''); setTo(''); }}>{t('Limpiar filtros')}</Button>}
        </div>
        <p className="mt-3 text-sm text-muted">
          {t('{n} pago(s)', { n: rows.length })} · <span className="font-semibold text-ink">{t('Total pagado: {a}', { a: sumText(d.totals) })}</span>
          {d.truncated && <> · {t('Se muestran los 500 más recientes: usa los filtros para ver otros.')}</>}
        </p>
      </Card>

      <Card className="mt-5">
        {rows.length ? (
          <PagedList always items={rows} pageSize={pageSize} resetKey={params.toString()} label="pagos" className={cn('overflow-x-auto transition-opacity', data.isPlaceholderData && 'opacity-60')}>{(shown) => <table className="w-full min-w-[1100px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!" data-paid-history>
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Fecha')}</th><th>{t('Tipo')}</th><th>{t('Pagado a')}</th><th>{t('Método')}</th><th>{t('Referencia')}</th><th>{t('Documento')}</th><th className="text-right">{t('Monto')}</th><th className="pl-4">{t('Estado')}</th><th className="pr-5">{t('Pagado por')}</th></tr></thead>
            <tbody className="divide-y divide-line">{shown.map((r) => {
              const docHref = documentHref(r);
              const pHref = partyHref(r);
              const detail = detailOf(r);
              const undone = r.status !== 'PAID';
              return (
                <tr key={`${r.type}:${r.id}`} className={undone ? 'opacity-70' : undefined}>
                  <td className="whitespace-nowrap px-5 py-3 text-muted">{fmtDateTime(r.date)}</td>
                  <td className="py-3">
                    <span className="flex items-center gap-1.5 font-semibold [&_svg]:size-4 [&_svg]:text-muted">{TYPE_ICON[r.type]}{t(TYPE_LABEL[r.type])}</span>
                    {r.environment === 'TEST' && <Badge tone="gray" className="mt-1">{t('Prueba')}</Badge>}
                  </td>
                  <td className="py-3">
                    {pHref ? <Link href={pHref} className="font-semibold text-brand-700 hover:underline">{partyOf(r)}</Link> : <span className="font-semibold text-ink">{partyOf(r)}</span>}
                    {detail && <span className="block text-xs text-muted">{detail}</span>}
                  </td>
                  <td className="py-3">
                    {methodOf(r.method)}
                    {r.batch && (r.batchId ? <Link href={`/admin/finanzas/lotes/${r.batchId}`} className="block text-xs text-brand-700 hover:underline">{t('Lote {n}', { n: r.batch })}</Link> : <span className="block text-xs text-muted">{t('Lote {n}', { n: r.batch })}</span>)}
                  </td>
                  <td className="py-3">{r.reference ? (
                    <span className="flex items-center gap-1"><span className="select-all break-all font-mono text-xs font-semibold text-ink">{r.reference}</span>
                      <button type="button" className="rounded p-1 text-muted hover:bg-surface hover:text-ink" onClick={() => copy(r.reference!)} aria-label={t('Copiar referencia')} title={t('Copiar referencia')}><Copy className="size-3.5" /></button></span>
                  ) : '—'}</td>
                  <td className="py-3">{r.document ? (docHref ? <Link href={docHref} className="font-mono text-brand-700 hover:underline">{r.document}</Link> : <span className="font-mono">{r.document}</span>) : docHref ? <Link href={docHref} className="text-brand-700 hover:underline">{t('Ver')}</Link> : '—'}</td>
                  <td className={cn('whitespace-nowrap py-3 text-right font-semibold', undone ? 'text-muted line-through' : 'text-ink')}>{money(r.amount, r.currency)}</td>
                  <td className="py-3 pl-4"><StatusBadge status={r.status} label={t(STATUS_LABEL[r.status])} /></td>
                  <td className="py-3 pr-5 text-muted">{r.paidBy ?? (r.type === 'SHIPPING_LABEL' || r.type === 'CUSTOMER_REFUND' ? t('Automático') : '—')}</td>
                </tr>
              );
            })}</tbody></table>}</PagedList>
        ) : (
          <Empty title={filtered ? t('Ningún pago coincide con los filtros') : t('Aún no hay pagos realizados')}
            description={filtered ? undefined : t('Aparecen aquí al liquidar un retiro, completar un reembolso, pagar a un afiliado, registrar un pago de impuestos o comprar una etiqueta de envío.')} />
        )}
      </Card>
    </>
  );
}
