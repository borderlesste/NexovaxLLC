'use client';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { t } from '@/lib/i18n';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { AlertTriangle, Box, Building2, ChevronRight, Clock, Coins, FileText, Landmark, Percent, Plus, ShieldCheck, ShoppingCart, SlidersHorizontal, Undo2, Wallet, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { payoutDestination, sellerWithdrawal } from '@/lib/seller-withdrawal';
import { cn, fmtDate, fmtDateTime, money, uid } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Dialog, Empty, PageLoader, Pills, Spinner } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { AreaTrend } from '@/components/charts/charts';
import { AutoPayoutCard } from '@/components/seller/auto-payout';

/** What each open withdrawal is waiting for, in the store's words. */
const PAYOUT_STEP: Record<string, string> = {
  REQUESTED: 'Esperando que finanzas lo apruebe.',
  APPROVAL_REQUIRED: 'Esperando que finanzas lo apruebe.',
  APPROVED: 'Aprobado: finanzas enviará la transferencia a tu cuenta. Te avisaremos cuando salga.',
  PROCESSING: 'La transferencia está en proceso. Te avisaremos cuando salga.',
};

export default function SellerFinancePage() {
  const qc = useQueryClient();
  const rows = useSellerStatsRows();
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState<'sales' | 'profit'>('sales');
  const q = useQuery({ queryKey: ['seller-finance', days], queryFn: () => get(`/seller/finance?days=${days}`) });
  const payouts = useQuery({ queryKey: ['seller-payouts'], queryFn: () => get('/seller/payouts') });
  const accounts = useQuery({ queryKey: ['payout-accounts'], queryFn: () => get('/seller/payout-accounts') });
  const tax = useQuery({ queryKey: ['seller-tax-form'], queryFn: () => get('/seller/tax-form') });
  const categoryRates = useQuery({ queryKey: ['seller-category-commissions'], queryFn: () => get<{ category: string; rate: number; includesSubcategories: boolean; until: string | null }[]>('/seller/category-commissions') });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ accountId: '', amount: '' });
  const [idem, setIdem] = useState(uid());
  const [busy, setBusy] = useState(false);
  const [payCurrency, setPayCurrency] = useState<string | null>(null);
  const [toCancel, setToCancel] = useState<{ id: string; number: string; amount: string; currency: string } | null>(null);
  const cancel = useMutation({
    mutationFn: (id: string) => post(`/seller/payouts/${id}/cancel`),
    onSuccess: () => toast.success(t('Retiro cancelado.')),
    onError: (e) => toast.error(errorMessage(e)),
    // Also after an error: finance may have approved it meanwhile, so the page shows its real state.
    onSettled: () => {
      setToCancel(null);
      qc.invalidateQueries({ queryKey: ['seller-payouts'] });
      qc.invalidateQueries({ queryKey: ['seller-finance'] });
    },
  });
  // «Solicitar retiro» on the dashboard comes here with the request open, unless something else goes first (tax form, minimum).
  const asked = useSearchParams().get('solicitar') === '1';
  const ready = !!q.data && accounts.isFetched && tax.isFetched;
  useEffect(() => {
    if (!asked || !ready) return;
    window.history.replaceState(null, '', window.location.pathname);
    const w = sellerWithdrawal(q.data);
    if (!w.canRequest || tax.data?.canWithdraw === false) return;
    const account = (accounts.data ?? []).find((a: any) => a.verificationStatus === 'VERIFIED' && a.status === 'ACTIVE' && (a.metadata?.currency ?? q.data.currency) === q.data.currency);
    setF({ accountId: account?.id ?? '', amount: String(w.withdrawable) });
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when everything it needs has arrived
  }, [asked, ready]);
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} />;
  const d = q.data;
  const cur = payCurrency ?? d.currency;
  const available = cur === d.currency ? d.balances.available : (d.otherBalances ?? []).find((b: any) => b.currency === cur)?.available ?? '0';
  // Part of the balance may be held by the rolling reserve (new stores) until its date.
  const reserve = d.reserve ?? null;
  const withdrawable = cur === d.currency && reserve ? reserve.withdrawable : available;
  // Money already asked for left the available balance: shown apart so it does not look lost.
  const openPayouts: any[] = d.openPayouts ?? [];
  const { inProgress: inPayout, withdrawable: canWithdraw, minimum, canRequest } = sellerWithdrawal(d);
  const whyNot = canRequest ? null : minimum > 0
    ? t('Ahora puedes retirar {a} y el mínimo por retiro es {b}: podrás solicitar otro cuando llegues a esa cantidad.', { a: money(canWithdraw, d.currency), b: money(minimum, d.currency) })
    : t('Ahora no tienes saldo para retirar.');
  const verified = (accounts.data ?? []).filter((a: any) => a.verificationStatus === 'VERIFIED' && a.status === 'ACTIVE' && (a.metadata?.currency ?? cur) === cur);
  // The chosen account, or the first one that can be used: the list may arrive after the window opened (retry).
  const accountId = verified.find((a: any) => a.id === f.accountId)?.id ?? verified[0]?.id ?? '';
  // Just added, not usable yet: shown so it does not look lost.
  const reviewing = (accounts.data ?? []).filter((a: any) => a.verificationStatus === 'PENDING' && (a.metadata?.currency ?? cur) === cur);
  const request = async () => {
    setBusy(true);
    try {
      await post('/seller/payouts', { accountId, amount: Number(f.amount), currency: cur, idempotencyKey: idem });
      toast.success(t('Solicitud de retiro enviada.'));
      setOpen(false);
      setIdem(uid());
      qc.invalidateQueries({ queryKey: ['seller-finance'] });
      qc.invalidateQueries({ queryKey: ['seller-payouts'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const ICON: Record<string, any> = { SALE: ShoppingCart, COMMISSION: Percent, AFFILIATE: Percent, PAYOUT: Landmark, REFUND: Undo2, ADJUSTMENT: SlidersHorizontal };
  const PAYOUT_STATUS: Record<string, string> = { REQUESTED: 'solicitado', APPROVAL_REQUIRED: 'pendiente de aprobación', APPROVED: 'aprobado', PROCESSING: 'en proceso', PAID: 'pagado' };
  const concept = (m: any) => m.kind === 'ADJUSTMENT' ? (m.status === 'DEBIT' ? t('Cargo del equipo: {a}', { a: m.concept }) : t('Abono del equipo: {a}', { a: m.concept }))
    : !m.ref ? m.concept
    : m.kind === 'SALE' ? t('Venta {a}', { a: m.ref })
    : m.kind === 'COMMISSION' ? t('Comisión de plataforma {a}', { a: m.ref })
    : m.kind === 'AFFILIATE' ? t('Comisión de afiliado {a}', { a: m.ref })
    : m.kind === 'REFUND' ? t('Reembolso parcial {a}', { a: m.ref })
    : t('Retiro {a} ({b})', { a: m.ref, b: t(PAYOUT_STATUS[m.status] ?? String(m.status ?? '').toLowerCase()) });
  const pendingReleases: { orderId: string; orderNumber: string; amount: string; releaseAt: string | null; blocked: boolean }[] = d.pendingReleases ?? [];
  const nextRelease = pendingReleases.find((r) => r.releaseAt && !r.blocked);
  // Admin → Configuración → Comisiones decides whether the store sees the commission (amount and %); off, the API sends none.
  const breakdown = d.commissionBreakdown !== false && d.period.commission != null;
  const rate = !breakdown ? null : Number(d.period.products) > 0 ? Number(d.period.commission) / Number(d.period.products) : d.commissionRate;
  const pct = (r: number) => `${Number((r * 100).toFixed(1))} %`;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Mi tienda') }, { label: t('Finanzas') }]} title={t('Finanzas de mi tienda')} description={breakdown ? t('Consulta tus ventas, ganancias, comisiones y retiros.') : t('Consulta tus ventas, ganancias y retiros.')}
        actions={<><Button variant="secondary" asChild><Link href="/vendedor/finanzas/datos-fiscales">{t('Datos fiscales')}</Link></Button><Button variant="secondary" asChild><Link href="/vendedor/finanzas/estado-de-cuenta"><FileText /> {t('Estado de cuenta')}</Link></Button><Button variant="secondary" asChild><Link href="/vendedor/finanzas/facturas">{t('Facturas de comisión')}</Link></Button><Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-44"><option value={7}>{t('Últimos 7 días')}</option><option value={30}>{t('Últimos 30 días')}</option><option value={90}>{t('Últimos 90 días')}</option><option value={365}>{t('Último año')}</option></Select>
          <Button onClick={() => { setF({ accountId: verified[0]?.id ?? '', amount: String(canWithdraw) }); setOpen(true); }} disabled={!canRequest}><Landmark /> {t('Solicitar retiro')}</Button></>} />
      {tax.data && !tax.data.canWithdraw && (
        <Card className="mb-5 border-amber-200 bg-amber-50 p-5 text-sm" data-tax-form-required>
          <div className="flex flex-wrap items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-amber-900">{tax.data.status === 'SUBMITTED' ? t('Tus datos fiscales están en revisión') : tax.data.status === 'EXPIRED' ? t('Tu formulario W-8 venció') : t('Firma tu formulario fiscal para poder retirar')}</p>
              <p className="mt-1 text-amber-900/80">{tax.data.status === 'SUBMITTED' ? t('Podrás retirar cuando el equipo los apruebe.') : t('Es el W-9 si eres de EE. UU. o el W-8BEN si eres de otro país. Toma 3 minutos.')}</p>
            </div>
            {tax.data.status !== 'SUBMITTED' && <Button size="sm" asChild><Link href="/vendedor/finanzas/datos-fiscales">{t('Firmar ahora')}</Link></Button>}
          </div>
        </Card>
      )}
      {Number(d.balances.receivable) > 0 && (
        <Card className="mb-5 border-red-200 bg-red-50 p-5 text-sm" data-seller-debt>
          <div className="flex flex-wrap items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 text-red-600" />
            <div className="min-w-0 flex-1">
              <p className="font-bold text-red-800">{t('Saldo a deber: {a}', { a: money(d.balances.receivable, d.currency) })}</p>
              <p className="mt-1 text-red-900/80">{t('Viene de un reembolso, una etiqueta de devolución o un cargo que llegó después de que retiraste ese dinero.')}{' '}
                {d.debtAutoRecovery ? t('Se descuenta automáticamente de tu saldo disponible a medida que se liberan tus próximas ventas.') : t('El equipo de finanzas te contactará para acordar cómo saldarlo.')}</p>
            </div>
            <Button size="sm" variant="secondary" asChild><Link href="/vendedor/finanzas/estado-de-cuenta">{t('Ver detalle')}</Link></Button>
          </div>
        </Card>
      )}
      {openPayouts.length > 0 && (
        <Card className="mb-5 border-brand-200 bg-brand-50 p-5 text-sm" data-open-payouts>
          <div className="flex items-start gap-3">
            <Clock className="mt-0.5 size-5 shrink-0 text-brand-700" />
            <div className="min-w-0 flex-1">
              <p className="font-bold text-ink">{t('En retiro: {a}', { a: money(inPayout, d.currency) })}</p>
              <p className="mt-1 text-ink">{t('Ese dinero es tuyo y ya está apartado para enviártelo: por eso no aparece en tu saldo disponible y no tienes que volver a pedirlo.')}</p>
              <ul className="mt-3 grid gap-2">{openPayouts.map((p) => (
                <li key={p.id} className="rounded-xl bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><b>{p.number} · {money(p.amount, d.currency)}</b><span className="text-xs text-muted">{p.approvedAt ? t('Aprobado el {a}', { a: fmtDate(p.approvedAt) }) : t('Solicitado el {a}', { a: fmtDate(p.requestedAt) })}</span></div>
                  <p className="mt-1 text-xs text-muted">{t(PAYOUT_STEP[p.status] ?? '')}</p>
                </li>
              ))}</ul>
              {whyNot && <p className="mt-3 text-xs text-muted">{whyNot}</p>}
            </div>
          </div>
        </Card>
      )}
      {whyNot && !openPayouts.length && <p className="mb-5 text-sm text-muted" data-payout-why-not>{whyNot}</p>}
      {reserve && (Number(reserve.held) > 0 || reserve.rule?.applies) && (
        <Card className="mb-5 border-amber-200 bg-amber-50 p-5 text-sm" data-seller-reserve>
          <div className="flex flex-wrap items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 text-amber-700" />
            <div className="min-w-0 flex-1">
              <p className="font-bold text-amber-900">{t('Reserva de seguridad: {a} retenidos', { a: money(reserve.held, reserve.currency) })}</p>
              <p className="mt-1 text-amber-900/80">
                {reserve.rule?.applies ? t('Como tienda nueva, el {p} % de cada venta liberada queda retenido {d} días para cubrir posibles reembolsos o disputas; luego pasa solo a tu saldo para retirar.', { p: reserve.rule.percent, d: reserve.rule.holdDays }) : t('Lo retenido de ventas anteriores se libera solo en su fecha.')}{' '}
                {t('Puedes retirar ahora: {a}.', { a: money(reserve.withdrawable, reserve.currency) })}
                {reserve.nextRelease ? ` ${t('Próxima liberación: {a} el {b}.', { a: money(reserve.nextRelease.amount, reserve.currency), b: fmtDate(reserve.nextRelease.at) })}` : ''}
              </p>
            </div>
          </div>
        </Card>
      )}
      <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2', breakdown ? 'xl:grid-cols-4' : 'xl:grid-cols-3')}>
        <StatCard label={t('Total cobrado a clientes')} value={money(d.period.gross, d.currency)} icon={<ShoppingCart />} hint={[t('productos, envío e impuestos, menos reembolsos'), Number(d.period.refunded) > 0 ? t('Reembolsado: {a}', { a: money(d.period.refunded, d.currency) }) : ''].filter(Boolean).join(' · ')} />
        {breakdown && <StatCard label={t('Comisión de la plataforma')} value={`- ${money(d.period.commission, d.currency)}`} icon={<Box />} hint={[rate != null ? t('{a} sobre el precio de los productos', { a: pct(rate) }) : '',
          d.ownCommission ? (d.ownCommission.until ? t('Tu comisión hoy: {a} hasta el {b} (luego {c})', { a: pct(d.ownCommission.rate), b: fmtDate(d.ownCommission.until), c: d.ownCommission.globalRate != null ? pct(d.ownCommission.globalRate) : '—' }) : t('Tu comisión hoy: {a}', { a: pct(d.ownCommission.rate) })) : ''].filter(Boolean).join(' · ')} />}
        <StatCard label={t('Ganancia neta')} value={money(d.period.net, d.currency)} icon={<Wallet />} tone="green" hint={!breakdown ? [t('lo que recibes por tus productos'), Number(d.period.affiliate) > 0 ? t('Afiliados: {a}', { a: money(d.period.affiliate, d.currency) }) : ''].filter(Boolean).join(' · ') : Number(d.period.affiliate) > 0 ? [t('productos menos comisiones y afiliados'), t('Afiliados: {a}', { a: money(d.period.affiliate, d.currency) })].join(' · ') : t('productos menos comisión')} />
        <StatCard label={t('Saldo disponible')} value={money(d.balances.available, d.currency)} icon={<Coins />} hint={nextRelease ? t('Pendiente: {a} · se libera desde el {b}', { a: money(d.balances.pending, d.currency), b: fmtDateTime(nextRelease.releaseAt) }) : d.payoutPolicy?.holdDays ? t('Pendiente: {a} (se libera {b} días después de la entrega)', { a: money(d.balances.pending, d.currency), b: d.payoutPolicy.holdDays }) : t('Pendiente por entrega: {a}', { a: money(d.balances.pending, d.currency) })} />
      </div>
      {pendingReleases.length > 0 && (
        <Card className="mt-5 p-5 text-sm" data-pending-releases>
          <p className="font-semibold">{t('Dinero por liberar')}</p>
          <p className="text-xs text-muted">{t('Cada venta pasa a tu saldo disponible en la fecha indicada (puede tardar hasta 30 minutos más). Te avisaremos cuando puedas solicitarlo.')}</p>
          <div className="-mx-5 -mb-5 mt-2"><PagedList always items={pendingReleases} pageSize={rows.listRows} label="ventas">{(page) => <ul className="divide-y divide-line px-5">{page.map((r) => (
            <li key={r.orderId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{t('Pedido {a}', { a: r.orderNumber })} · <b>{money(r.amount, d.currency)}</b></span>
              <span className="text-muted">{r.blocked ? t('En revisión: hay una devolución, disputa o incidencia abierta') : r.releaseAt ? t('Se libera el {a}', { a: fmtDateTime(r.releaseAt) }) : t('Se libera después de la entrega')}</span>
            </li>
          ))}</ul>}</PagedList></div>
        </Card>
      )}
      {breakdown && !!categoryRates.data?.length && !d.ownCommission && (
        <Card className="mt-5 p-5 text-sm" data-category-rates>
          <p className="font-semibold">{t('Comisión por categoría')}</p>
          <p className="text-xs text-muted">{t('Estas categorías tienen una comisión distinta de la general; las demás pagan la general.')}</p>
          <ul className="mt-2 flex flex-wrap gap-2">{categoryRates.data.map((r) => (
            <li key={r.category} className="rounded-full bg-surface px-3 py-1 ring-1 ring-line">{r.category}{r.includesSubcategories ? ` ${t('(y subcategorías)')}` : ''}: <b>{pct(r.rate)}</b>{r.until ? ` · ${t('hasta el {a}', { a: fmtDate(r.until) })}` : ''}</li>
          ))}</ul>
        </Card>
      )}
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title={t('Evolución de ventas')} action={<Pills value={metric} onChange={setMetric} options={[{ value: 'sales', label: t('Ventas') }, { value: 'profit', label: t('Ganancia') }]} />} />
          <div className="p-4"><AreaTrend data={d.series} yKey={metric} /></div>
        </Card>
        <Card className="flex min-w-0 flex-col">
          <CardHeader title={t('Movimientos recientes')} action={<Link href="/vendedor/finanzas/estado-de-cuenta" className="text-sm font-semibold text-brand-700">{t('Ver todo →')}</Link>} />
          {d.movements.length ? (
            <PagedList always items={d.movements as any[]} pageSize={rows.sellerListRows} resetKey={d.currency} label="movimientos" className="overflow-x-auto">{(page) => <table className="w-full text-sm"><thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Fecha')}</th><th>{t('Concepto')}</th><th className="pr-5 text-right">{t('Monto')}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {page.map((m: any, i: number) => { const I = ICON[m.kind] ?? Coins; return (
                  <tr key={i}><td className="px-5 py-2.5 text-muted">{fmtDate(m.at)}</td><td><span className="flex items-center gap-2"><I className="size-4 text-brand-600" /> {concept(m)}</span></td>
                    <td className={`pr-5 text-right font-semibold ${Number(m.amount) >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{Number(m.amount) >= 0 ? '+ ' : '- '}{money(Math.abs(Number(m.amount)), m.currency ?? d.currency)}</td></tr>
                ); })}
              </tbody></table>}</PagedList>
          ) : <Empty title={t('Sin movimientos aún')} />}
        </Card>
      </div>
      <AutoPayoutCard accounts={accounts} />
      <Card className="mt-5">
        <CardHeader title={t('Mis retiros')} subtitle={d.payoutPolicy ? t('Mínimo por retiro: {a} · Aprobación {b}', { a: money(d.payoutPolicy.minimum, d.currency), b: d.payoutPolicy.approvalMode === 'MANUAL' ? t('manual por finanzas') : t('automática') }) : undefined} action={<Link href="/vendedor/metodos-cobro" className="text-sm font-semibold text-brand-700">{t('Métodos de cobro →')}</Link>} />
        {!payouts.data ? <Unknown q={payouts} /> : payouts.data.length ? (
          <PagedList always items={payouts.data as any[]} pageSize={rows.sellerListRows} label="retiros" className="overflow-x-auto">{(page) => <table className="w-full min-w-[620px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5! [&_td]:whitespace-nowrap"><thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Retiro')}</th><th>{t('Destino')}</th><th>{t('Monto')}</th><th>{t('Solicitado')}</th><th>{t('Estado')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">
              {page.map((p: any) => (
                <tr key={p.id}><td className="px-5 py-3 font-bold">{p.number}</td><td className="text-muted"><span className="flex items-center gap-1"><Building2 className="size-4" /> {payoutDestination(p.accountLabel, p.accountLast4)}</span></td>
                  <td className="font-semibold">{money(p.amount, p.currency)}</td><td className="text-muted">{fmtDate(p.requestedAt)}</td><td><StatusBadge status={p.status} /></td>
                  <td className="pr-5 text-right">{['REQUESTED', 'APPROVAL_REQUIRED'].includes(p.status) && <Button size="sm" variant="ghost" onClick={() => setToCancel(p)}><X /> {t('Cancelar')}</Button>}</td></tr>
              ))}
            </tbody></table>}</PagedList>
        ) : <Empty icon={<Landmark />} title={t('No has solicitado retiros')} />}
      </Card>
      {(d.otherBalances ?? []).length > 0 && (
        <Card className="mt-5 p-5 text-sm">
          <p className="font-bold">{t('Saldos en otras monedas')}</p>
          <p className="text-muted">{t('Ventas registradas antes de un cambio de moneda del marketplace.')}</p>
          <div className="mt-3 flex flex-wrap gap-3">
            {d.otherBalances.map((b: any) => (
              <div key={b.currency} className="rounded-xl border border-line px-4 py-3">
                <p className="text-xs text-muted">{b.currency}</p>
                <p className="font-bold">{money(b.available, b.currency)} <span className="text-xs font-normal text-muted">{t('disponible')}</span></p>
                {Number(b.pending) > 0 && <p className="text-xs text-muted">{t('Pendiente')}: {money(b.pending, b.currency)}</p>}
                {Number(b.available) > 0 && <Button size="sm" variant="outline" className="mt-2" onClick={() => { setPayCurrency(b.currency); setF({ accountId: '', amount: String(b.available) }); setOpen(true); }}>{t('Retirar')}</Button>}
              </div>
            ))}
          </div>
        </Card>
      )}
      <Dialog open={!!toCancel} onOpenChange={(o) => { if (!o && !cancel.isPending) setToCancel(null); }} title={t('¿Cancelar el retiro {a}?', { a: toCancel?.number ?? '' })}
        footer={<><Button variant="secondary" onClick={() => setToCancel(null)} disabled={cancel.isPending}>{t('No, mantenerlo')}</Button><Button variant="danger" onClick={() => toCancel && cancel.mutate(toCancel.id)} loading={cancel.isPending}>{t('Sí, cancelar el retiro')}</Button></>}>
        <p className="text-sm text-ink">{t('Los {a} vuelven a tu saldo disponible y finanzas no te enviará esta transferencia. Si después quieres cobrarlos, tendrás que solicitar un retiro nuevo y esperar otra vez la aprobación.', { a: toCancel ? money(toCancel.amount, toCancel.currency) : '' })}</p>
      </Dialog>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setPayCurrency(null); }} title={t('Solicitar retiro')} description={withdrawable !== available ? `${t('Saldo disponible')}: ${money(available, cur)} · ${t('Puedes retirar ahora: {a}.', { a: money(withdrawable, cur) })}` : `${t('Saldo disponible')}: ${money(available, cur)}`}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('Cancelar')}</Button><Button onClick={request} loading={busy} disabled={!accountId || !(Number(f.amount) > 0)}>{t('Solicitar')}</Button></>}>
        {!accounts.data ? <Unknown q={accounts} /> : verified.length ? (
          <div className="grid gap-4">
            <Field label={t('Cuenta de destino')} required><Select value={accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}>{verified.map((a: any) => <option key={a.id} value={a.id}>{payoutDestination(a.label, a.last4)} · {a.metadata?.currency}</option>)}</Select></Field>
            <ReviewingMethods list={reviewing} />
            <Link href="/vendedor/metodos-cobro" className="-mt-1 flex items-center gap-3 rounded-xl border border-dashed border-brand-400 bg-brand-50/50 p-3 transition hover:bg-brand-50" data-add-method>
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white text-brand-600 ring-1 ring-brand-200"><Plus className="size-4" /></span>
              <span className="min-w-0 flex-1"><b className="block text-sm text-brand-700">{t('Agregar otro método de cobro')}</b><span className="block text-xs text-muted">{t('Podrás usarlo cuando nuestro equipo lo verifique.')}</span></span>
              <ChevronRight className="size-4 shrink-0 text-brand-600" />
            </Link>
            <Field label={`${t('Monto')} (${cur})`} required><Input rule="money" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
            {d.payoutPolicy && cur === d.currency && <p className="text-xs text-muted">{t('Monto mínimo:')}{' '}{money(d.payoutPolicy.minimum, d.currency)}{t('. El equipo de finanzas aprobará y ejecutará la transferencia.')}</p>}
          </div>
        ) : reviewing.length ? (
          <div className="grid gap-4">
            <div className="-my-8"><Empty icon={<Clock />} title={t('Tu método de cobro está en verificación')} description={t('Te avisaremos cuando esté listo y entonces podrás solicitar el retiro. Tu dinero sigue en tu saldo.')} /></div>
            <ReviewingMethods list={reviewing} />
            <Button variant="secondary" asChild><Link href="/vendedor/metodos-cobro"><Plus /> {t('Agregar otro método de cobro')}</Link></Button>
          </div>
        ) : (
          <Empty icon={<Landmark />} title={t('Necesitas un método de cobro verificado')} description={t('Registra tu cuenta bancaria; el equipo del marketplace la verificará.')} action={<Button asChild><Link href="/vendedor/metodos-cobro">{t('Agregar método de cobro')}</Link></Button>} />
        )}
      </Dialog>
    </>
  );
}

/** The list has not arrived (loading or failed): never say that there is nothing. */
function Unknown({ q }: { q: UseQueryResult }) {
  return queryFailed(q) ? <QueryError q={q} /> : <div className="grid place-items-center py-10"><Spinner /></div>;
}

/** Payout methods waiting for the marketplace team to verify them. */
function ReviewingMethods({ list }: { list: any[] }) {
  if (!list.length) return null;
  return (
    <ul className="-mt-1 grid gap-2">{list.map((a) => (
      <li key={a.id} className="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-800"><Clock className="size-4 shrink-0" /><span className="min-w-0 flex-1"><b>{a.label}{a.last4 ? ` ****${a.last4}` : ''}</b> · {t('en verificación, todavía no puedes usarlo')}</span></li>
    ))}</ul>
  );
}
