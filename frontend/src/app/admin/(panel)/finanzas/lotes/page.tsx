'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Layers, Plus, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { BATCH_STATUS, methodLabel, SETUP_FIELD, SKIP_REASON } from '@/components/admin/payout-batch-labels';

/**
 * Admin → Finanzas → Pagos por lote: how the payouts ready to pay would be cut (count and amount limits from
 * Configuración → Comisiones), creating the batches, and the list of batches with their state.
 */
export default function AdminPayoutBatchesPage() {
  const preview = useQuery({ queryKey: ['admin-payout-batches-preview'], queryFn: () => get('/admin/payout-batches/preview') });
  const list = useQuery({ queryKey: ['admin-payout-batches'], queryFn: () => get('/admin/payout-batches') });
  const pageSize = useSellerStatsRows().adminListRows;
  const [busy, setBusy] = useState(false);
  const p = preview.data;
  const build = async () => {
    setBusy(true);
    try {
      const r = await post('/admin/payout-batches', {});
      toast.success(t('Lotes creados: {n}.', { n: r.batches.length }));
      preview.refetch();
      list.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const limits = p ? (p.settings.maxAmountPerBatch > 0
    ? t('Hasta {n} retiros y {a} por lote.', { n: p.settings.maxPayoutsPerBatch, a: money(p.settings.maxAmountPerBatch) })
    : t('Hasta {n} retiros por lote, sin límite de monto.', { n: p.settings.maxPayoutsPerBatch })) : '';
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Pagos por lote') }]} title={t('Pagos por lote')}
        description={t('Agrupa los retiros listos para pagar en lotes (uno por moneda y método de cobro), descarga el archivo de cada lote, súbelo a tu banco o a PayPal y registra el resultado.')}
        actions={<Button variant="secondary" asChild><Link href="/admin/pagos-lote"><Settings /> {t('Configurar pagos por lote')}</Link></Button>} />
      {preview.isLoading || list.isLoading ? <PageLoader /> : preview.error || list.error || !p ? (
        <ErrorBox message={errorMessage(preview.error ?? list.error)} onRetry={() => { preview.refetch(); list.refetch(); }} />
      ) : (
        <div className="grid gap-5">
          <Card>
            <CardHeader icon={<Layers />} title={t('Listos para pagar')} subtitle={`${limits} ${t('Los límites se cambian en Pagos por lote.')}`}
              action={<Button size="sm" onClick={build} loading={busy} disabled={!p.settings.enabled || !p.batches.length}><Plus /> {t('Crear {n} lotes', { n: p.batches.length })}</Button>} />
            {!p.settings.enabled && <p className="px-5 pb-3 text-sm text-amber-700">{t('Los pagos por lote están desactivados en Configuración.')}</p>}
            {p.batches.length ? (
              <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Lote')}</th><th>{t('Método de cobro')}</th><th>{t('Retiros')}</th><th className="pr-5 text-right">{t('Total')}</th></tr></thead>
                <tbody className="divide-y divide-line">{p.batches.map((b: any, i: number) => (
                  <tr key={i}>
                    <td className="px-5 py-3 font-semibold">{t('Lote {n}', { n: i + 1 })}{b.oversize && <Badge tone="amber" className="ml-2"><AlertTriangle className="size-3" /> {t('Supera el monto máximo')}</Badge>}</td>
                    <td>{methodLabel(b.method)} · {b.currency}</td>
                    <td className="text-muted">{b.payouts.map((x: any) => x.seller.name).join(', ')}</td>
                    <td className="pr-5 text-right font-semibold tabular-nums">{money(b.total, b.currency)}</td>
                  </tr>
                ))}</tbody></table></div>
            ) : <Empty title={t('No hay retiros listos para pagar en lote.')} />}
            {p.skipped.length > 0 && (
              <div className="border-t border-line px-5 py-4">
                <p className="mb-2 text-xs font-semibold text-muted">{t('Quedan fuera ({n})', { n: p.skipped.length })}</p>
                <ul className="grid gap-1 text-sm">{p.skipped.map((s: any) => (
                  <li key={s.id} className="flex flex-wrap justify-between gap-2"><span>{s.number} · {s.seller.name} · {money(s.amount, s.currency)}</span><span className="text-amber-700">{t(SKIP_REASON[s.reason] ?? s.reason)}</span>
                    {s.missing?.length > 0 && <span className="w-full text-xs text-muted">{t('Falta: {a}', { a: s.missing.map((k: string) => t(SETUP_FIELD[k] ?? k)).join(', ') })}</span>}</li>
                ))}</ul>
                {p.skipped.some((s: any) => s.reason === 'FILE_SETUP_MISSING' || s.reason === 'NO_FILE_FORMAT') && (
                  <p className="mt-3 text-sm text-muted">{t('Sin esos datos no se puede hacer el archivo del banco.')}{' '}
                    <Link href="/admin/pagos-lote" className="font-semibold text-brand-700 hover:underline">{t('Completar los datos')}</Link>{' · '}
                    <Link href="/admin/solicitudes?stage=all" className="font-semibold text-brand-700 hover:underline">{t('Pagarlos uno por uno')}</Link></p>
                )}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title={t('Lotes')} />
            {list.data.batches.length ? (
              <PagedList<any> always items={list.data.batches} pageSize={pageSize} label="lotes" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Número')}</th><th>{t('Creado')}</th><th>{t('Método de cobro')}</th><th>{t('Retiros')}</th><th>{t('Estado')}</th><th className="pr-5 text-right">{t('Total')}</th></tr></thead>
                <tbody className="divide-y divide-line">{rows.map((b) => {
                  const [label, tone] = BATCH_STATUS[b.status] ?? [b.status, 'gray' as const];
                  return (
                    <tr key={b.id}>
                      <td className="px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={`/admin/finanzas/lotes/${b.id}`}>{b.number}</Link></td>
                      <td className="text-muted">{fmtDate(b.createdAt)}</td>
                      <td>{methodLabel(b.method)} · {b.currency}</td>
                      <td className="text-muted">{b.status === 'COMPLETED' ? t('{p} pagados · {f} rechazados', { p: b.paid, f: b.failed }) : b.count}</td>
                      <td><Badge tone={tone}>{t(label)}</Badge></td>
                      <td className="pr-5 text-right font-semibold tabular-nums">{money(b.total, b.currency)}</td>
                    </tr>
                  );
                })}</tbody></table>}</PagedList>
            ) : <Empty title={t('Aún no hay lotes.')} />}
          </Card>
        </div>
      )}
    </>
  );
}
