'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, Download, Landmark, Layers, XCircle } from 'lucide-react';
import { get } from '@/lib/api';
import { cn, fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Empty, PageLoader, Segmented } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { PayoutActions, payoutStartedBy } from '@/components/admin/payout-actions';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';

type Stage = 'pending' | 'approved' | 'paid' | 'closed' | 'all';
const STAGES: Stage[] = ['pending', 'approved', 'paid', 'closed', 'all'];
const STAGE_LABEL: Record<Stage, string> = { pending: 'Por aprobar', approved: 'Aprobados sin pagar', paid: 'Pagados', closed: 'Rechazados o fallidos', all: 'Todos' };
const statusLabel = (s: string) => (s === 'APPROVAL_REQUIRED' || s === 'REQUESTED' ? t('Por aprobar') : undefined);

/** Admin → Solicitudes de retiro: every seller payout request, by stage, with approve / pay out / reject. */
export default function PayoutRequestsPage() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().adminListRows;
  const [stage, setStage] = useState<Stage>('pending');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  // Deep links (e.g. from Referencias bancarias): ?stage=all&q=PO-123
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const s = p.get('stage') as Stage | null;
    if (s && STAGES.includes(s)) setStage(s);
    if (p.get('q')) { setSearch(p.get('q')!); setQ(p.get('q')!); }
  }, []);
  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(h); }, [search]);
  const data = useQuery({
    queryKey: ['admin-payout-requests', stage, q],
    queryFn: () => get<any>(`/admin/payout-requests?stage=${stage}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    placeholderData: (prev) => prev,
  });
  if (data.isLoading) return <PageLoader />;
  if (queryFailed(data)) return <QueryError q={data} className="" />;
  const d = data.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-attention'] });
    qc.invalidateQueries({ queryKey: ['admin-commissions'] });
    return qc.invalidateQueries({ queryKey: ['admin-payout-requests'] });
  };
  const st = d.stages;
  const exportCsv = () => {
    const rows = [[t('Retiro'), t('Tienda'), t('Destino'), t('Monto'), t('Moneda'), t('Solicitado'), t('Estado'), t('Pagado'), t('Referencia bancaria'), t('Motivo')],
      ...d.payouts.map((p: any) => [p.number, p.seller.name, `${p.account.label ?? ''} ****${p.account.last4 ?? ''}`, p.amount, p.currency, p.requestedAt?.slice(0, 10), p.status, p.paidAt?.slice(0, 10) ?? '', p.reference ?? '', p.cancellationReason ?? p.failureDetail ?? ''])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
    a.download = `solicitudes-de-retiro-${stage}.csv`; a.click();
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas') }, { label: t('Solicitudes de retiro') }]} title={t('Solicitudes de retiro')}
        description={t('Revisa, aprueba, liquida o rechaza los retiros que piden las tiendas. Cada acción te pide confirmación y explica qué pasa con el dinero.')}
        actions={<>
          <Button variant="secondary" asChild><Link href="/admin/finanzas/lotes"><Layers /> {t('Pagos por lote')}</Link></Button>
          <Button variant="secondary" asChild><Link href="/admin/referencias-bancarias"><Landmark /> {t('Referencias bancarias')}</Link></Button>
          <Button variant="secondary" onClick={exportCsv} disabled={!d.payouts.length}><Download /> {t('Exportar')}</Button>
        </>} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Por aprobar')} value={st.pending.count} icon={<Clock />} tone="amber" hint={t('{a} en total', { a: money(st.pending.amount, d.currency) })} />
        <StatCard label={t('Aprobados sin pagar')} value={st.approved.count} icon={<Landmark />} hint={t('{a} por transferir', { a: money(st.approved.amount, d.currency) })} />
        <StatCard label={t('Pagados')} value={st.paid.count} icon={<CheckCircle2 />} tone="green" hint={t('{a} en total histórico', { a: money(st.paid.amount, d.currency) })} />
        <StatCard label={t('Rechazados o fallidos')} value={st.closed.count} icon={<XCircle />} tone="red" hint={t('El dinero volvió al saldo de cada tienda')} />
      </div>

      <Card className="mt-5 p-4">
        <ol className="grid grid-cols-1 gap-3 text-sm md:grid-cols-3">
          {[
            [t('Aprobar'), t('Revisa el destino y el monto. No se mueve dinero.')],
            [t('Iniciar pago'), t('Bloquea el retiro y muestra los datos del banco para hacer la transferencia. Para pagar varios juntos, usa Pagos por lote.')],
            [t('Liquidar'), t('Registra la referencia del banco. La tienda recibe un correo.')],
          ].map(([title, text], i) => (
            <li key={title} className="flex gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">{i + 1}</span><span><b className="block">{title}</b><span className="text-muted">{text}</span></span></li>
          ))}
        </ol>
      </Card>

      <Card className="mt-5">
        <Segmented className="px-3" value={stage} onChange={setStage} options={STAGES.map((s) => ({ value: s, label: t(STAGE_LABEL[s]), count: s === 'all' ? undefined : st[s].count }))} />
        <div className="p-4"><Input placeholder={t('Buscar por tienda, número de retiro o referencia...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-md" /></div>
        {d.payouts.length ? (
          <PagedList always items={d.payouts} pageSize={pageSize} resetKey={`${stage}|${q}`} label="retiros" className={cn('overflow-x-auto transition-opacity', data.isPlaceholderData && 'opacity-60')}>{(rows) => <table className="w-full min-w-[980px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!" data-payout-requests>
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Retiro')}</th><th>{t('Tienda')}</th><th>{t('Destino')}</th><th>{t('Monto')}</th><th>{t('Solicitado')}</th><th>{t('Estado')}</th><th>{t('Detalle')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((p: any) => (
              <tr key={p.id} className="align-top">
                <td className="px-5 py-3 font-bold">{p.number}</td>
                <td className="py-3"><Link href={`/admin/vendedores/${p.seller.id}`} className="font-semibold text-brand-700 hover:underline">{p.seller.name}</Link></td>
                <td className="py-3 text-muted">{p.account.label ?? '—'}{p.account.last4 ? ` ****${p.account.last4}` : ''}</td>
                <td className="py-3 font-semibold">{money(p.amount, p.currency)}</td>
                <td className="py-3 text-muted">{fmtDate(p.requestedAt)}</td>
                <td className="py-3"><StatusBadge status={p.status} label={statusLabel(p.status)} /></td>
                <td className="max-w-[240px] py-3 text-xs text-muted">
                  {p.status === 'PAID' && <>{t('Pagado el {a}', { a: fmtDate(p.paidAt) })}{p.reference && <span className="block font-mono text-ink">{t('Ref. {a}', { a: p.reference })}</span>}</>}
                  {p.status === 'CANCELLED' && (p.cancellationReason ? t('Motivo: {a}', { a: p.cancellationReason }) : t('Rechazado'))}
                  {p.status === 'FAILED' && (p.failureDetail ? t('Motivo: {a}', { a: p.failureDetail }) : t('Transferencia fallida'))}
                  {['APPROVED', 'PROCESSING'].includes(p.status) && p.approvedAt && t('Aprobado el {a}', { a: fmtDate(p.approvedAt) })}
                  {p.payment && <span className="block font-semibold text-ink">{payoutStartedBy(p)}</span>}
                  {p.unpaid && p.unpaid.days > 0 && <span className={p.unpaid.overdue ? 'block font-semibold text-red-600' : 'block'}>{p.unpaid.days === 1 ? t('Lleva 1 día sin pagar') : t('Lleva {n} días sin pagar', { n: p.unpaid.days })}</span>}
                  {p.batch && <span className="block">{t('En el lote {n}', { n: p.batch.number })}</span>}
                </td>
                <td className="py-3 pr-5 text-right"><PayoutActions p={p} onDone={refresh} /></td>
              </tr>
            ))}</tbody></table>}</PagedList>
        ) : <Empty title={q ? t('Ningún retiro coincide con la búsqueda') : stage === 'pending' ? t('No hay retiros por aprobar') : t('No hay retiros')} />}
        {!q && st[stage].count > d.payouts.length && <p className="border-t border-line px-5 py-3 text-xs text-muted">{t('Se muestran los {n} más recientes: usa la búsqueda para ver otros.', { n: d.payouts.length })}</p>}
      </Card>
    </>
  );
}
