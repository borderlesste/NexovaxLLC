'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, Check, Download, Landmark, Layers, Percent, Receipt, RotateCw, Store, User, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Bars, dayLabel } from '@/components/charts/charts';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';
import Link from 'next/link';

export default function AdminFinancePage() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().adminListRows;
  const [days, setDays] = useState(30);
  const q = useQuery({ queryKey: ['admin-finance', days], queryFn: () => get(`/admin/finance?days=${days}`) });
  const debts = useQuery({ queryKey: ['admin-seller-debts'], queryFn: () => get('/admin/finance/seller-debts') });
  const [confirmFor, setConfirmFor] = useState<any>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [taxOpen, setTaxOpen] = useState(false);
  const [tf, setTf] = useState({ amount: '', reference: '', periodFrom: '', periodTo: '', notes: '' });
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} className="" />;
  const d = q.data;
  const k = d.kpis;
  const fs = d.processorFeeSync ?? { done: 0, pending: 0, review: 0, items: [] };
  const feesOpen = (fs.pending ?? 0) + (fs.review ?? 0);
  const feesTotal = feesOpen + (fs.done ?? 0);
  const refresh = () => { q.refetch(); qc.invalidateQueries({ queryKey: ['admin-attention'] }); };
  const confirm = async () => {
    setBusy(true);
    try { await post(`/admin/transfers/${confirmFor.id}/confirm`, { reference: ref }); toast.success(t('Pago confirmado: el pedido fue creado.')); setConfirmFor(null); setRef(''); refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const reject = async (p: any) => {
    if (!window.confirm(t('¿Rechazar el pago {a}? Se liberará el inventario reservado.', { a: p.reference }))) return;
    try { await post(`/admin/transfers/${p.id}/reject`, { reason: t('Transferencia no recibida') }); toast.success(t('Pago rechazado.')); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const openTax = () => { setTf({ amount: d.taxes?.pending ? Number(d.taxes.pending).toFixed(2) : '', reference: '', periodFrom: '', periodTo: '', notes: '' }); setTaxOpen(true); };
  const amountNum = Number(tf.amount);
  const taxInvalid = !(amountNum > 0) || amountNum > Number(d.taxes?.pending ?? 0) || tf.reference.trim().length < 3 || (!!tf.periodFrom && !!tf.periodTo && tf.periodFrom > tf.periodTo);
  const saveTax = async () => {
    setBusy(true);
    try {
      await post('/admin/finance/tax-remittances', { amount: amountNum, reference: tf.reference.trim(), periodFrom: tf.periodFrom || undefined, periodTo: tf.periodTo || undefined, notes: tf.notes.trim() || undefined });
      toast.success(t('Pago de impuestos registrado.')); setTaxOpen(false); refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const retryFee = async (chargeId: string) => {
    try { await post(`/admin/finance/processor-fees/${chargeId}/retry`, {}); toast.success(t('Se volverá a consultar en la próxima conciliación (cada 30 minutos).')); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const exportCsv = () => {
    const rows: any[][] = [[t('Día'), t('Comisiones'), t('Pagos a vendedores')], ...d.series.map((s: any) => [s.day, s.commission, s.sellers])];
    rows.push([], [t('Total comisiones de la plataforma'), k.commission], [t('Comisiones de Stripe/PayPal'), k.processorFees], [t('Comisión neta'), (Number(k.commission) - Number(k.processorFees)).toFixed(2)]);
    if (feesOpen) rows.push([t('Neto provisional: {a} cobros sin comisión conciliada', { a: feesOpen })]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
    a.download = `finanzas-${days}d.csv`; a.click();
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas') }]} title={t('Finanzas del marketplace')} description={t('Resumen financiero general de la plataforma.')}
        actions={<><Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-44"><option value={7}>{t('Últimos 7 días')}</option><option value={30}>{t('Últimos 30 días')}</option><option value={90}>{t('Últimos 90 días')}</option><option value={365}>{t('Último año')}</option></Select><Button variant="secondary" asChild><Link href="/admin/finanzas/impuestos">{t('Impuestos (W-9 / 1099-K)')}</Link></Button><Button variant="secondary" asChild><Link href="/admin/finanzas/cierre">{t('Cierre contable')}</Link></Button><Button variant="secondary" asChild><Link href="/admin/finanzas/lotes">{t('Pagos por lote')}</Link></Button><Button variant="secondary" onClick={exportCsv}><Download /> {t('Exportar')}</Button></>} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label={t('Ventas totales (GMV)')} value={money(k.gmv)} icon={<Layers />} hint={[t('productos, envío e impuestos, menos reembolsos'), k.orders === 1 ? t('1 pedido pagado') : t('{a} pedidos pagados', { a: k.orders }), Number(k.refunded) > 0 ? t('Reembolsado: {a}', { a: money(k.refunded) }) : ''].filter(Boolean).join(' · ')} />
        <StatCard label={t('Comisiones de la plataforma')} value={money(k.commission)} icon={<Percent />} hint={[k.avgCommissionRate != null ? t('{a} % promedio sobre productos', { a: (k.avgCommissionRate * 100).toFixed(1) }) : '', Number(k.processorFees) > 0 || feesOpen ? t('Comisiones de Stripe/PayPal: {a} · Neto: {b}', { a: money(k.processorFees), b: money(Number(k.commission) - Number(k.processorFees)) }) : '', feesOpen ? t('Neto provisional: {a} cobros sin comisión conciliada', { a: feesOpen }) : ''].filter(Boolean).join(' · ')} />
        <StatCard label={t('Pagos a vendedores')} value={money(k.seller_payable)} icon={<Store />} hint={[t('Liquidado en el período: {a}', { a: money(k.payoutsPaid) }), Number(k.affiliate) > 0 ? t('Afiliados: {a}', { a: money(k.affiliate) }) : ''].filter(Boolean).join(' · ')} />
        <StatCard label={t('Impuestos recaudados')} value={money(k.tax)} icon={<BarChart3 />} hint={[d.taxes ? t('Por declarar: {a}', { a: money(d.taxes.pending) }) : '', t('Envíos: {a}', { a: money(k.shipping) })].filter(Boolean).join(' · ')} />
        <StatCard label={t('Vendedores activos')} value={k.activeSellers} icon={<User />} hint={t('{a} con ventas en el período', { a: k.sellersWithSales ?? 0 })} />
      </div>
      <Card className="mt-5"><CardHeader title={t('Ventas del marketplace')} /><div className="p-4"><Bars data={d.series} xKey="day" stacked xFormatter={dayLabel} bars={[{ key: 'commission', name: t('Comisiones (plataforma)'), color: '#0a6cf5' }, { key: 'sellers', name: t('Pagos a vendedores'), color: '#f5901a' }]} /></div></Card>
      {(debts.data?.stores ?? 0) > 0 && (
        <Card className="mt-5" data-seller-debts>
          <CardHeader icon={<AlertTriangle />} title={t('Tiendas con saldo a deber')}
            subtitle={t('Reembolsos, etiquetas de devolución o cargos que llegaron después de que la tienda retiró su dinero. Total: {a} en {b} tiendas.', { a: money(debts.data.total, debts.data.currency), b: debts.data.stores })} />
          <PagedList<any> always items={debts.data.items} pageSize={pageSize} label="tiendas" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Tienda')}</th><th>{t('Saldo a deber')}</th><th>{t('Pendiente por liberar')}</th><th>{t('Última deuda')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((s) => (
              <tr key={s.id}><td className="px-5 py-3 font-semibold">{s.name}{s.status !== 'ACTIVE' && <StatusBadge status={s.status} className="ml-2" />}</td>
                <td className="font-semibold text-red-600">{money(s.debt, debts.data.currency)}</td><td className="text-muted">{money(s.pending, debts.data.currency)}</td>
                <td className="text-muted">{fmtDate(s.since)}</td>
                <td className="pr-5 text-right"><Button size="sm" variant="secondary" asChild><Link href={`/admin/vendedores/${s.id}`}>{t('Gestionar')}</Link></Button></td></tr>
            ))}</tbody></table>}</PagedList>
        </Card>
      )}
      {feesTotal > 0 && (
        <Card className="mt-5" data-processor-fee-sync>
          <CardHeader icon={<Percent />} title={t('Conciliación de comisiones Stripe/PayPal')}
            subtitle={t('Cobros del período cuya comisión del procesador ya está registrada en el libro mayor. Mientras haya pendientes, la comisión neta es provisional.')} />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-4">
            <div className="rounded-xl bg-surface p-4"><p className="text-xs font-semibold text-muted">{t('Cobertura')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{Math.floor((100 * (fs.done ?? 0)) / feesTotal)} %</p></div>
            <div className="rounded-xl bg-emerald-50 p-4"><p className="text-xs font-semibold text-emerald-700">{t('Conciliados')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{fs.done}</p></div>
            <div className="rounded-xl bg-amber-50 p-4"><p className="text-xs font-semibold text-amber-700">{t('Pendientes')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{fs.pending}</p>{fs.pending > 0 && <p className="text-xs text-muted">{t('El más antiguo: hace {a} h', { a: fs.oldest_pending_hours })}</p>}</div>
            <div className="rounded-xl bg-red-50 p-4"><p className="text-xs font-semibold text-red-700">{t('Revisión manual')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{fs.review}</p></div>
          </div>
          {Number(d.processorPayouts) > 0 && <p className="px-5 pb-4 text-sm text-muted">{t('Depositado por Stripe en tu banco en el período: {a}', { a: money(d.processorPayouts) })}</p>}
          {fs.items.length > 0 && (
            <PagedList<any> always items={fs.items} pageSize={pageSize} label="cobros" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Pedido')}</th><th>{t('Procesador')}</th><th>{t('Monto')}</th><th>{t('Motivo')}</th><th>{t('Intentos')}</th><th /></tr></thead>
              <tbody className="divide-y divide-line">{rows.map((r) => (
                <tr key={r.chargeId}><td className="px-5 py-3 font-bold">{r.orderNumber ?? '—'}<span className="block text-xs font-normal text-muted">{fmtDateTime(r.updatedAt)}</span></td><td>{r.provider === 'PAYPAL' ? 'PayPal' : 'Stripe'}</td><td>{money(r.amount, r.currency)}</td>
                  <td className="max-w-[360px] text-xs text-muted"><AlertTriangle className="mr-1 inline size-3.5 text-red-600" />{r.reason}</td><td>{r.attempts}</td>
                  <td className="pr-5 text-right"><Button size="sm" variant="secondary" onClick={() => retryFee(r.chargeId)}><RotateCw /> {t('Reintentar')}</Button></td></tr>
              ))}</tbody></table>}</PagedList>
          )}
        </Card>
      )}
      {d.taxes && (
        <Card className="mt-5">
          <CardHeader icon={<Receipt />} title={t('Impuestos por declarar')} subtitle={t('Impuesto cobrado a los clientes que la plataforma debe pagar a la autoridad tributaria. Registra aquí cada pago al fisco.')}
            action={<Button size="sm" onClick={openTax} disabled={!(Number(d.taxes.pending) > 0)}><Check /> {t('Registrar pago de impuestos')}</Button>} />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <div className="rounded-xl bg-amber-50 p-4"><p className="text-xs font-semibold text-amber-700">{t('Pendiente por declarar')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{money(d.taxes.pending)}</p><p className="text-xs text-muted">{t('Total acumulado, descontados reembolsos y pagos registrados')}</p></div>
            <div className="rounded-xl bg-emerald-50 p-4"><p className="text-xs font-semibold text-emerald-700">{t('Pagado al fisco en el período')}</p><p className="mt-1 text-2xl font-extrabold text-ink">{money(d.taxes.paidInPeriod)}</p></div>
          </div>
          {d.taxes.remittances.length ? (
            <PagedList<any> always items={d.taxes.remittances} pageSize={pageSize} label="pagos" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Fecha')}</th><th>{t('Período')}</th><th>{t('Referencia')}</th><th>{t('Registrado por')}</th><th className="pr-5 text-right">{t('Monto')}</th></tr></thead>
              <tbody className="divide-y divide-line">{rows.map((r) => (
                <tr key={r.id}><td className="px-5 py-3 text-muted">{fmtDate(r.paidAt)}</td><td>{r.periodFrom || r.periodTo ? `${r.periodFrom ? fmtDate(`${r.periodFrom}T12:00:00`) : '…'} – ${r.periodTo ? fmtDate(`${r.periodTo}T12:00:00`) : '…'}` : '—'}</td>
                  <td className="font-semibold">{r.reference}{r.notes && <span className="block text-xs font-normal text-muted">{r.notes}</span>}</td><td className="text-muted">{r.recordedBy ?? '—'}</td><td className="pr-5 text-right font-semibold">{money(r.amount)}</td></tr>
              ))}</tbody></table>}</PagedList>
          ) : <Empty title={t('Aún no hay pagos de impuestos registrados')} />}
        </Card>
      )}
      <Card className="mt-5">
        <CardHeader icon={<Landmark />} title={t('Pagos por transferencia pendientes de validación')} subtitle={t('Confirma al recibir el dinero en la cuenta del marketplace: el pedido se crea y se notifica al vendedor.')} />
        {d.pendingTransfers.length ? (
          <PagedList<any> always items={d.pendingTransfers} pageSize={pageSize} label="transferencias" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Referencia')}</th><th>{t('Cliente')}</th><th>{t('Monto')}</th><th>{t('Creado')}</th><th>{t('Vence')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((p) => (
              <tr key={p.id}><td className="px-5 py-3 font-bold">{p.reference}</td><td>{p.customer}<span className="block text-xs text-muted">{p.email}</span></td><td className="font-semibold">{money(p.amount)}</td><td className="text-muted">{fmtDateTime(p.createdAt)}</td><td className="text-muted">{fmtDateTime(p.expiresAt)}</td>
                <td className="pr-5 text-right"><span className="flex justify-end gap-1"><Button size="sm" onClick={() => { setConfirmFor(p); setRef(''); }}><Check /> {t('Confirmar')}</Button><Button size="sm" variant="danger" onClick={() => reject(p)}><X /></Button></span></td></tr>
            ))}</tbody></table>}</PagedList>
        ) : <Empty title={t('No hay transferencias pendientes')} />}
      </Card>
      {!!d.closedTransfers?.length && <ClosedTransfers latest={d.closedTransfers} />}
      <Dialog open={!!confirmFor} onOpenChange={(o) => !o && setConfirmFor(null)} title={t('Confirmar transferencia recibida')} description={confirmFor ? `${confirmFor.reference} · ${money(confirmFor.amount)}` : ''}
        footer={<><Button variant="secondary" onClick={() => setConfirmFor(null)}>{t('Cancelar')}</Button><Button onClick={confirm} loading={busy} disabled={!ref.trim()}>{t('Confirmar pago')}</Button></>}>
        <Field label={t('Referencia del banco')} required><Input rule="reference" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('Número de comprobante')} /></Field>
      </Dialog>
      <Dialog open={taxOpen} onOpenChange={setTaxOpen} title={t('Registrar pago de impuestos')} description={d.taxes ? t('Pendiente por declarar: {a}', { a: money(d.taxes.pending) }) : ''}
        footer={<><Button variant="secondary" onClick={() => setTaxOpen(false)}>{t('Cancelar')}</Button><Button onClick={saveTax} loading={busy} disabled={taxInvalid}>{t('Registrar pago')}</Button></>}>
        <div className="grid gap-3">
          <Field label={`${t('Monto pagado')} (${d.currency})`} required error={amountNum > Number(d.taxes?.pending ?? 0) ? t('No puede superar lo pendiente por declarar.') : undefined}><Input rule="money" value={tf.amount} onChange={(e) => setTf({ ...tf, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label={t('Referencia del pago o declaración')} required><Input rule="reference" value={tf.reference} onChange={(e) => setTf({ ...tf, reference: e.target.value })} placeholder={t('Número de comprobante')} /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('Período desde')}><Input type="date" value={tf.periodFrom} onChange={(e) => setTf({ ...tf, periodFrom: e.target.value })} /></Field>
            <Field label={t('Período hasta')} error={tf.periodFrom && tf.periodTo && tf.periodFrom > tf.periodTo ? t('La fecha final debe ser posterior a la inicial.') : undefined}><Input type="date" value={tf.periodTo} onChange={(e) => setTf({ ...tf, periodTo: e.target.value })} /></Field>
          </div>
          <Field label={t('Notas')}><Textarea rows={2} maxLength={300} value={tf.notes} onChange={(e) => setTf({ ...tf, notes: e.target.value })} /></Field>
        </div>
      </Dialog>
    </>
  );
}

/** Money of a transfer may arrive after its purchase was closed: found by reference, name or e-mail, however old it is. */
function ClosedTransfers({ latest }: { latest: any[] }) {
  const pageSize = useSellerStatsRows().adminListRows;
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => { const h = setTimeout(() => setTerm(text.trim()), 300); return () => clearTimeout(h); }, [text]);
  const q = useQuery({ queryKey: ['admin-closed-transfers', term], queryFn: () => get(`/admin/transfers/closed?q=${encodeURIComponent(term)}`), enabled: !!term });
  const rows: any[] = term ? q.data ?? [] : latest;
  return (
    <Card className="mt-5">
      <CardHeader icon={<Landmark />} title={t('Transferencias cerradas sin pago')} subtitle={t('Si el dinero de una llega tarde, búscala por su referencia: devuelve el dinero o pide al cliente que repita la compra. Sin búsqueda se ven las últimas 50.')} />
      <div className="px-5 pt-4"><Input value={text} maxLength={100} onChange={(e) => setText(e.target.value)} placeholder={t('Buscar por referencia, cliente o correo')} aria-label={t('Buscar por referencia, cliente o correo')} /></div>
      {q.isError ? <div className="p-5"><ErrorBox message={errorMessage(q.error)} /></div> : rows.length ? (
        <PagedList<any> always items={rows} pageSize={pageSize} resetKey={term} label="transferencias" className="mt-4 overflow-x-auto">{(shown) => <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Referencia')}</th><th>{t('Cliente')}</th><th>{t('Monto')}</th><th>{t('Cerrada')}</th><th className="pr-5">{t('Motivo')}</th></tr></thead>
          <tbody className="divide-y divide-line">{shown.map((p) => (
            <tr key={p.id}><td className="px-5 py-3 font-bold">{p.reference}</td><td>{p.customer}<span className="block text-xs text-muted">{p.email}</span></td><td className="font-semibold">{money(p.amount, p.currency)}</td><td className="text-muted">{fmtDateTime(p.closedAt)}</td><td className="pr-5">{p.expired ? t('Se acabó el tiempo') : t('Cancelada o rechazada')}</td></tr>
          ))}</tbody></table>}</PagedList>
      ) : <Empty title={q.isFetching ? t('Buscando…') : t('Ninguna transferencia cerrada coincide')} />}
    </Card>
  );
}
