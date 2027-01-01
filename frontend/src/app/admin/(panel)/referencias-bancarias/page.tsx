'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, Copy, Download } from 'lucide-react';
import { toast } from 'sonner';
import { get } from '@/lib/api';
import { fmtDateTime, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';
import { countedAmount, referenceTotals } from '@/lib/bank-reference-totals';

type Row = {
  id: string; type: string; direction: 'IN' | 'OUT'; date: string; reference: string; party: string | null; partyId: string | null;
  amount: string; currency: string; document: string | null; documentId: string | null; status: string | null; recordedBy: string | null; environment: string | null; countedAmount?: string;
};

const TYPE_LABEL: Record<string, string> = {
  SELLER_PAYOUT: 'Retiro a tienda',
  PAYOUT_BATCH: 'Pago por lote',
  AFFILIATE_PAYOUT: 'Pago a afiliado',
  TAX_REMITTANCE: 'Pago de impuestos',
  CUSTOMER_TRANSFER: 'Transferencia de cliente',
  SELLER_DEBT_PAYMENT: 'Pago de deuda de tienda',
  HUB_PAYOUT: 'Pago a Hub',
  HUB_DEBT_PAYMENT: 'Pago de deuda de Hub',
};
const STATUS_LABEL: Record<string, string> = { POSTED: 'Registrado', SENT: 'Enviado al banco', OPEN: 'Abierto' };

const partyOf = (r: Row) => r.party ?? (r.type === 'TAX_REMITTANCE' ? t('Autoridad fiscal') : r.type === 'PAYOUT_BATCH' ? t('Varias tiendas') : '—');
const partyHref = (r: Row) => (r.partyId && ['SELLER_PAYOUT', 'SELLER_DEBT_PAYMENT'].includes(r.type) ? `/admin/vendedores/${r.partyId}` : null);
function documentHref(r: Row) {
  if (r.type === 'SELLER_PAYOUT' && r.document) return `/admin/solicitudes?stage=all&q=${encodeURIComponent(r.document)}`;
  if (r.type === 'PAYOUT_BATCH' && r.documentId) return `/admin/finanzas/lotes/${r.documentId}`;
  if (r.type === 'CUSTOMER_TRANSFER' && r.documentId) return `/admin/pedidos/${r.documentId}`;
  if (r.type === 'TAX_REMITTANCE') return '/admin/finanzas';
  if (r.type === 'AFFILIATE_PAYOUT') return '/admin/comisiones';
  if (['HUB_PAYOUT', 'HUB_DEBT_PAYMENT'].includes(r.type) && r.documentId) return `/admin/hubs/${r.documentId}`;
  return null;
}

/** Sums per currency, e.g. "US$ 120.00 · RD$ 3,000.00". */
const totals = (rows: Row[]) => referenceTotals(rows).map(([c, v]) => money(v, c)).join(' · ') || money(0);

/** Admin → Referencias bancarias: every bank reference recorded by the team, money in and out. */
export default function BankReferencesPage() {
  const pageSize = useSellerStatsRows().adminListRows;
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(h); }, [search]);
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (q) params.set('q', q);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const data = useQuery({ queryKey: ['admin-bank-references', params.toString()], queryFn: () => get<{ rows: Row[]; truncated: boolean }>(`/admin/bank-references?${params}`), placeholderData: (prev) => prev });
  if (data.isLoading) return <PageLoader />;
  if (queryFailed(data)) return <QueryError q={data} className="" />;
  const rows = data.data?.rows ?? [];
  const out = rows.filter((r) => r.direction === 'OUT');
  const inc = rows.filter((r) => r.direction === 'IN');
  const copy = async (ref: string) => {
    try { await navigator.clipboard.writeText(ref); toast.success(t('Referencia copiada.')); } catch { toast.error(t('No se pudo copiar.')); }
  };
  const exportCsv = () => {
    const csv = [[t('Fecha'), t('Tipo'), t('Movimiento'), t('Referencia bancaria'), t('Contraparte'), t('Documento'), t('Monto'), t('Cuenta en el total'), t('Moneda'), t('Estado'), t('Registrado por'), t('Prueba')],
      ...rows.map((r) => [r.date?.slice(0, 19).replace('T', ' ') ?? '', t(TYPE_LABEL[r.type] ?? r.type), r.direction === 'IN' ? t('Entrada') : t('Salida'), r.reference, partyOf(r), r.document ?? '', r.amount, countedAmount(r).toFixed(2), r.currency, r.status ?? '', r.recordedBy ?? '', r.environment === 'TEST' ? t('Sí') : ''])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(csv)], { type: 'text/csv' }));
    a.download = 'referencias-bancarias.csv'; a.click();
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas') }, { label: t('Referencias bancarias') }]} title={t('Referencias bancarias')}
        description={t('Todas las referencias bancarias que registra el equipo: el dinero que sale (retiros a tiendas, pagos por lote, afiliados e impuestos) y el que entra (transferencias de clientes y pagos de deuda de tiendas).')}
        actions={<Button variant="secondary" onClick={exportCsv} disabled={!rows.length}><Download /> {t('Exportar')}</Button>} />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-64"><span className="mb-1 block text-xs font-semibold text-muted">{t('Tipo')}</span>
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">{t('Todos los tipos')}</option>
              {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
            </Select>
          </div>
          <div className="w-full sm:w-72"><span className="mb-1 block text-xs font-semibold text-muted">{t('Buscar')}</span>
            <Input placeholder={t('Referencia, tienda, cliente o documento...')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div><span className="mb-1 block text-xs font-semibold text-muted">{t('Desde')}</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div><span className="mb-1 block text-xs font-semibold text-muted">{t('Hasta')}</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          {(type || search || from || to) && <Button variant="ghost" onClick={() => { setType(''); setSearch(''); setFrom(''); setTo(''); }}>{t('Limpiar filtros')}</Button>}
        </div>
        <p className="mt-3 text-sm text-muted">
          {t('{n} referencia(s)', { n: rows.length })} · <span className="text-red-700">{t('Salidas: {a}', { a: totals(out) })}</span> · <span className="text-emerald-700">{t('Entradas: {a}', { a: totals(inc) })}</span>
          {data.data?.truncated && <> · {t('Se muestran las 500 más recientes: usa los filtros para ver otras.')}</>}
          <span className="block text-xs">{t('Los totales no cuentan las pruebas ni los retiros sin pagar o revertidos.')}</span>
        </p>
      </Card>

      <Card className="mt-5">
        {rows.length ? (
          <PagedList always items={rows} pageSize={pageSize} resetKey={params.toString()} label="referencias" className="overflow-x-auto">{(shown) => <table className="w-full min-w-[1040px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!" data-bank-references>
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Fecha')}</th><th>{t('Tipo')}</th><th>{t('Referencia bancaria')}</th><th>{t('Contraparte')}</th><th>{t('Documento')}</th><th className="text-right">{t('Monto')}</th><th className="pl-4">{t('Estado')}</th><th className="pr-5">{t('Registrado por')}</th></tr></thead>
            <tbody className="divide-y divide-line">{shown.map((r) => {
              const docHref = documentHref(r);
              const pHref = partyHref(r);
              return (
                <tr key={`${r.type}:${r.id}`}>
                  <td className="whitespace-nowrap px-5 py-3 text-muted">{fmtDateTime(r.date)}</td>
                  <td className="py-3">
                    <span className="flex items-center gap-1.5 font-semibold">
                      {r.direction === 'IN' ? <ArrowDownLeft className="size-4 text-emerald-600" aria-label={t('Entrada')} /> : <ArrowUpRight className="size-4 text-red-600" aria-label={t('Salida')} />}
                      {t(TYPE_LABEL[r.type] ?? r.type)}
                    </span>
                    {r.environment === 'TEST' && <Badge tone="gray" className="mt-1">{t('Prueba')}</Badge>}
                  </td>
                  <td className="py-3"><span className="flex items-center gap-1"><span className="select-all break-all font-mono font-semibold text-ink">{r.reference}</span>
                    <button type="button" className="rounded p-1 text-muted hover:bg-surface hover:text-ink" onClick={() => copy(r.reference)} aria-label={t('Copiar referencia')} title={t('Copiar referencia')}><Copy className="size-3.5" /></button></span></td>
                  <td className="py-3">{pHref ? <Link href={pHref} className="text-brand-700 hover:underline">{partyOf(r)}</Link> : partyOf(r)}</td>
                  <td className="py-3">{r.document ? (docHref ? <Link href={docHref} className="font-mono text-brand-700 hover:underline">{r.document}</Link> : <span className="font-mono">{r.document}</span>) : docHref ? <Link href={docHref} className="text-brand-700 hover:underline">{t('Ver')}</Link> : '—'}</td>
                  <td className={`whitespace-nowrap py-3 text-right font-semibold ${r.direction === 'IN' ? 'text-emerald-700' : 'text-ink'}`}>{r.direction === 'IN' ? '+' : '−'}{money(r.amount, r.currency)}</td>
                  <td className="py-3 pl-4">{r.status ? <StatusBadge status={r.status} label={STATUS_LABEL[r.status] ? t(STATUS_LABEL[r.status]) : undefined} /> : '—'}</td>
                  <td className="py-3 pr-5 text-muted">{r.recordedBy ?? '—'}</td>
                </tr>
              );
            })}</tbody></table>}</PagedList>
        ) : (
          <Empty title={type || q || from || to ? t('Ninguna referencia coincide con los filtros') : t('Aún no hay referencias bancarias')}
            description={type || q || from || to ? undefined : t('Aparecen aquí al liquidar un retiro, cerrar un pago por lote, pagar a un afiliado, registrar un pago de impuestos, confirmar una transferencia de un cliente o registrar el pago de una deuda de tienda.')} />
        )}
      </Card>
    </>
  );
}
