'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar, Check, Coins, Download, Percent, Store, Users } from 'lucide-react';
import { get } from '@/lib/api';
import { fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Empty, PageLoader, Segmented } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Bars } from '@/components/charts/charts';
import { PagedList } from '@/components/ui/paged-list';
import { PayoutActions } from '@/components/admin/payout-actions';
import { ScheduledPayouts } from '@/components/admin/scheduled-payouts';
import { AffiliatePayouts } from '@/components/admin/affiliate-payouts';
import { CategoryCommissionsCard } from '@/components/admin/category-commissions-card';
import { useSellerStatsRows } from '@/lib/config';
import { t, formatDate } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';

/** The API sends at most this many open payouts and this many closed ones, newest first. */
const MAX_PAYOUTS = 300;
const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const monthLabel = (m: string) => formatDate(new Date(m + '-15'), { month: 'short', year: 'numeric' });

export default function CommissionsPage() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().adminListRows;
  const [tab, setTab] = useState<'commissions' | 'payouts' | 'history'>('commissions');
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['admin-commissions'], queryFn: () => get('/admin/commissions') });
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} className="" />;
  const d = q.data;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['admin-attention'] }); return qc.invalidateQueries({ queryKey: ['admin-commissions'] }); };
  const sellers = d.sellers.filter((s: any) => plain(s.name).includes(plain(search.trim())));
  const pending = d.payouts.filter((p: any) => ['APPROVAL_REQUIRED', 'REQUESTED', 'APPROVED', 'PROCESSING'].includes(p.status));
  const history = d.payouts.filter((p: any) => !pending.includes(p));
  const exportCsv = () => {
    const rows = [[t('Vendedor'), t('Código'), t('Ventas de productos'), t('Comisión'), t('Neto'), t('Disponible'), t('Retenido'), t('En retiro'), t('Pendiente')], ...d.sellers.map((s: any) => [s.name, s.code, s.sales, s.commission, s.net, s.available, s.held ?? 0, s.inPayout ?? 0, s.pending])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
    a.download = 'comisiones.csv'; a.click();
  };
  const payoutTable = (rows: any[], actions: boolean) => rows.length ? (
    <PagedList always items={rows} pageSize={pageSize} label="retiros" className="overflow-x-auto">{(shown) => <table className="w-full min-w-[760px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!">
      <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Retiro')}</th><th>{t('Vendedor')}</th><th>{t('Destino')}</th><th>{t('Monto')}</th><th>{t('Solicitado')}</th><th>{t('Estado')}</th><th /></tr></thead>
      <tbody className="divide-y divide-line">{shown.map((p: any) => (
        <tr key={p.id}><td className="px-5 py-3 font-bold">{p.number}</td><td>{p.seller.name}</td><td className="text-muted">{p.account.label} ****{p.account.last4}</td><td className="font-semibold">{money(p.amount, p.currency)}</td>
          <td className="text-muted">{fmtDate(p.requestedAt)}{p.paidAt ? <><br />{t('Pagado')}{' '}{fmtDate(p.paidAt)}</> : null}</td><td><StatusBadge status={p.status} /></td>
          <td className="pr-5 text-right">{actions && <PayoutActions p={p} onDone={refresh} />}</td></tr>
      ))}</tbody></table>}</PagedList>
  ) : <Empty title={t('No hay retiros')} />;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas') }, { label: t('Comisiones y payouts') }]} title={t('Comisiones y payouts')} description={t('Gestiona las comisiones del marketplace y las liquidaciones (payouts) de los vendedores.')}
        actions={<><Button variant="secondary" onClick={exportCsv}><Download /> {t('Exportar reporte')}</Button><Button asChild><Link href="/admin/configuracion/comisiones"><Percent /> {t('Comisión:')}{' '}{d.commissionRate != null ? `${(d.commissionRate * 100).toFixed(1)} %` : '—'}</Link></Button></>} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Comisión total del mes')} value={money(d.kpis.month_commission, d.currency)} icon={<Percent />} hint={t('Pedidos pagados este mes, menos reembolsos')} />
        <StatCard label={t('Payouts pendientes')} value={money(d.kpis.payouts_pending, d.currency)} icon={<Coins />} tone="amber" hint={t('{n} retiro(s) por aprobar o liquidar', { n: d.kpis.payouts_pending_count ?? pending.length })} />
        <StatCard label={t('Payouts liquidados')} value={money(d.kpis.payouts_paid, d.currency)} icon={<Check />} tone="green" hint={t('Total histórico · {n} retiro(s) pagado(s)', { n: d.kpis.payouts_paid_count ?? 0 })} />
        <StatCard label={t('Vendedores con saldo')} value={d.kpis.sellers_with_balance} icon={<Users />}
          hint={Number(d.kpis.sellers_held) > 0
            ? t('{amount} disponible, {held} retenido por la reserva', { amount: money(d.kpis.sellers_available ?? 0, d.currency), held: money(d.kpis.sellers_held, d.currency) })
            : t('{amount} disponible sin solicitar', { amount: money(d.kpis.sellers_available ?? 0, d.currency) })} />
      </div>
      <Card className="mt-5">
        <Segmented className="px-3" value={tab} onChange={setTab} options={[{ value: 'commissions', label: t('Comisiones') }, { value: 'payouts', label: t('Liquidaciones'), count: pending.length }, { value: 'history', label: t('Historial de pagos') }]} />
        {tab === 'commissions' && (
          <>
            <div className="flex flex-wrap items-center gap-3 p-4"><Input placeholder={t('Buscar vendedor...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" /><span className="flex items-center gap-1 text-sm text-muted"><Calendar className="size-4" /> {t('Período:')}{' '}{fmtDate(d.period.from)} – {fmtDate(d.period.to)}</span></div>
            {sellers.length ? (
              <PagedList always items={sellers} pageSize={pageSize} resetKey={search} label="vendedores" className="overflow-x-auto">{(shown) => <table className="w-full min-w-[1040px] text-sm [&_td:not(:first-child)]:whitespace-nowrap [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Vendedor')}</th><th>{t('Ventas de productos')}<span className="block font-normal">{t('sin envío ni impuestos, menos reembolsos')}</span></th><th>{t('Comisión')}</th><th>{t('Neto vendedor')}</th><th>{t('Saldo disponible')}</th><th>{t('En retiro')}</th><th>{t('Pendiente')}</th><th>{t('Último pago')}</th></tr></thead>
                <tbody className="divide-y divide-line">{shown.map((s: any) => (
                  <tr key={s.id}><td className="px-5 py-3"><Link href={`/admin/vendedores/${s.id}`} className="flex items-center gap-3"><span className="grid size-9 place-items-center rounded-lg bg-brand-50 text-brand-600"><Store className="size-4" /></span><span><b>{s.name}</b><span className="block text-xs text-muted">{s.code}</span></span></Link></td>
                    <td className="font-semibold">{money(s.sales, d.currency)}</td><td>{money(s.commission, d.currency)}</td><td>{money(s.net, d.currency)}</td><td><span className="font-semibold text-emerald-700">{money(s.available, d.currency)}</span>{Number(s.held) > 0 && <span className="block text-xs text-amber-700">{t('{amount} retenido por la reserva', { amount: money(s.held, d.currency) })}</span>}</td>
                    <td className="text-muted">{money(s.inPayout ?? 0, d.currency)}</td><td className="text-muted">{money(s.pending, d.currency)}</td>
                    <td className="text-muted">{s.lastPaidAt ? fmtDate(s.lastPaidAt) : '—'}</td></tr>
                ))}</tbody></table>}</PagedList>
            ) : <Empty title={t('Sin vendedores')} />}
          </>
        )}
        {tab === 'payouts' && payoutTable(pending, true)}
        {tab === 'history' && payoutTable(history, false)}
        {tab !== 'commissions' && (tab === 'payouts' ? pending : history).length >= MAX_PAYOUTS && <p className="border-t border-line px-5 py-3 text-xs text-muted">{t('Se muestran los {n} más recientes.', { n: MAX_PAYOUTS })} <Link href="/admin/solicitudes" className="font-semibold text-brand-700 hover:underline">{t('Ver solicitudes de retiro')}</Link></p>}
      </Card>
      <CategoryCommissionsCard />
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card><CardHeader title={t('Comisiones mensuales')} subtitle={t('Total de comisiones generadas por el marketplace')} /><div className="p-4"><Bars data={d.monthly} xKey="month" xFormatter={monthLabel} bars={[{ key: 'commission', name: t('Comisión') }]} /></div></Card>
        <Card>
          <CardHeader title={t('Próximos payouts')} subtitle={t('Retiros solicitados por los vendedores')} action={<Button size="sm" variant="link" asChild><Link href="/admin/solicitudes">{t('Ver solicitudes de retiro')}</Link></Button>} />
          {pending.length ? <ul className="divide-y divide-line">{pending.slice(0, 6).map((p: any) => (
            <li key={p.id} className="flex items-center gap-3 px-5 py-3"><span className="grid size-9 place-items-center rounded-lg bg-brand-50 text-brand-600"><Store className="size-4" /></span><span className="flex-1"><b className="block text-sm">{p.seller.name}</b><span className="text-xs text-muted">{p.number}</span></span><b>{money(p.amount, p.currency)}</b><StatusBadge status={p.status} /></li>
          ))}</ul> : <Empty title={t('No hay payouts pendientes')} />}
        </Card>
      </div>
      <ScheduledPayouts onRun={refresh} />
      <AffiliatePayouts />
    </>
  );
}
