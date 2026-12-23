'use client';
import { Fragment, useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, Lock, LockOpen, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { ACCOUNT_LABEL, CLASS_LABEL } from '@/components/finance/ledger-labels';

const STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'gray' }> = {
  CLOSED: { label: 'Cerrado', tone: 'green' },
  REOPENED: { label: 'Reabierto', tone: 'amber' },
  OPEN: { label: 'Abierto', tone: 'gray' },
};

const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const s = new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * Admin → Finanzas → Cierre contable: trial balance of each month straight from the ledger and the monthly
 * close (snapshot + lock). Rules (time zone, waiting days, order) in Admin → Configuración → Comisiones.
 */
export default function AccountingClosePage() {
  const months = useQuery({ queryKey: ['admin-periods'], queryFn: () => get('/admin/accounting/periods') });
  const [month, setMonth] = useState<string | null>(null);
  useEffect(() => {
    if (!month && months.data?.items?.length) setMonth(months.data.nextToClose ?? months.data.items[0].month);
  }, [month, months.data]);
  const tb = useQuery({ queryKey: ['admin-trial-balance', month], queryFn: () => get(`/admin/accounting/periods/${month}?comparisonContract=1`), enabled: !!month });
  const [dlg, setDlg] = useState<'close' | 'reopen' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (months.isLoading) return <PageLoader />;
  if (months.error) return <ErrorBox message={errorMessage(months.error)} onRetry={() => months.refetch()} />;
  const d = tb.data;
  const act = async () => {
    setBusy(true);
    try {
      await post(`/admin/accounting/periods/${month}/${dlg}`, { note: note.trim() || undefined });
      toast.success(dlg === 'close' ? t('Mes cerrado.') : t('Mes reabierto.'));
      setDlg(null);
      setNote('');
      months.refetch();
      tb.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  // Without the withdrawals requested and cancelled in the month. The previous API only sends the full totals.
  const debits = (r: any) => r.netDebits ?? r.debits;
  const credits = (r: any) => r.netCredits ?? r.credits;
  const cancelled: any[] = d?.cancelledPayouts?.items ?? [];
  const ledgerTotals: any[] = (d?.currencies ?? []).filter((c: any) => debits(c) !== c.debits || credits(c) !== c.credits);
  const exportCsv = () => {
    if (!d) return;
    const rows: unknown[][] = [[t('Cuenta'), t('Código'), t('Tipo'), t('Moneda'), t('Saldo inicial'), t('Débitos'), t('Créditos'), t('Saldo final'), t('Asientos')]];
    for (const r of d.rows) rows.push([t(ACCOUNT_LABEL[r.code] ?? r.code), r.code, t(CLASS_LABEL[r.class] ?? r.class), r.currency, r.opening, debits(r), credits(r), r.closing, r.netBatches ?? r.batches]);
    for (const c of d.currencies) rows.push([t('Total'), '', '', c.currency, '', debits(c), credits(c), '', '']);
    if (cancelled.length) {
      if (ledgerTotals.length) rows.push([]);
      for (const c of ledgerTotals) rows.push([t('Total con los retiros cancelados'), '', '', c.currency, '', c.debits, c.credits, '', '']);
      rows.push([], [t('Retiros cancelados')], [t('Retiro'), t('Tienda'), t('Solicitado'), t('Cancelado'), t('Moneda'), t('Importe'), t('En la tabla')]);
      for (const p of cancelled) rows.push([p.number, p.seller ?? '', fmtDateTime(p.reservedAt), fmtDateTime(p.cancelledAt), p.currency, p.amount, p.sameMonth ? t('No suma') : t('Suma la devolución')]);
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
    a.download = `balance-de-comprobacion-${d.month}.csv`;
    a.click();
  };
  const split = (v: string) => (Number(v) >= 0 ? [v, null] : [null, String(-Number(v))]);

  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Cierre contable') }]} title={t('Balance de comprobación y cierre mensual')}
        actions={<span className="flex flex-wrap gap-2 print:hidden">
          <Select value={month ?? ''} onChange={(e) => setMonth(e.target.value)} className="w-52">
            {months.data.items.map((m: any) => <option key={m.month} value={m.month}>{monthName(m.month)} · {t(STATUS[m.status].label)}</option>)}
          </Select>
          <Button variant="secondary" onClick={exportCsv} disabled={!d}><Download /> CSV</Button>
          <Button variant="secondary" onClick={() => window.print()} disabled={!d}><Printer /> {t('Imprimir o guardar PDF')}</Button>
        </span>} />
      {months.data.nextToClose && months.data.nextToClose !== month && (
        <Card className="mb-5 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 print:hidden">
          {t('{m} ya terminó y está pendiente de cierre.', { m: monthName(months.data.nextToClose) })}{' '}
          <button className="font-semibold underline" onClick={() => setMonth(months.data.nextToClose)}>{t('Ver')}</button>
        </Card>
      )}
      {tb.error ? <ErrorBox message={errorMessage(tb.error)} onRetry={() => tb.refetch()} /> : tb.isLoading || !d ? <PageLoader /> : (
        <article data-print-area data-trial-balance className="grid gap-5">
          <Card>
            <CardHeader icon={d.status === 'CLOSED' ? <Lock /> : <LockOpen />} title={`${monthName(d.month)}`}
              subtitle={t('Del {a} al {b} (hora de {tz}). Saldo = débitos − créditos: positivo es saldo deudor, negativo acreedor.', { a: fmtDateTime(d.from), b: fmtDateTime(d.to), tz: d.timeZone })}
              action={<span className="flex items-center gap-2 print:hidden">
                <Badge tone={STATUS[d.status].tone}>{t(STATUS[d.status].label)}</Badge>
                {d.status === 'CLOSED'
                  ? <Button size="sm" variant="secondary" onClick={() => { setNote(''); setDlg('reopen'); }}><LockOpen /> {t('Reabrir')}</Button>
                  : <Button size="sm" onClick={() => { setNote(''); setDlg('close'); }} disabled={!d.checks.canClose}><Lock /> {t('Cerrar mes')}</Button>}
              </span>} />
            <div className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
              {/* The previous API does not send sales. */}
              {(d.sales?.currencies ?? []).map((s: any) => (
                <Fragment key={`s-${s.currency}`}>
                  <div className="rounded-xl bg-emerald-50 p-4">
                    <p className="text-xs font-semibold text-emerald-700">{t('Ventas no canceladas')} · {s.currency}</p>
                    <p className="mt-1 text-xl font-bold tabular-nums">{money(s.kept, s.currency)}</p>
                    <p className="text-xs text-muted">{t('Pedidos: {n}', { n: s.keptOrders })}</p>
                  </div>
                  <div className="rounded-xl bg-red-50 p-4">
                    <p className="text-xs font-semibold text-red-700">{t('Cancelado y reembolsado')} · {s.currency}</p>
                    <p className="mt-1 text-xl font-bold tabular-nums">{money(s.cancelled, s.currency)}</p>
                    <p className="text-xs text-muted">{t('Pedidos: {n}', { n: s.cancelledOrders })}</p>
                    {Number(s.cancelledTest) !== 0 && <p className="text-xs text-muted">{t('De prueba: {a}', { a: money(s.cancelledTest, s.currency) })}</p>}
                  </div>
                  {Number(s.testKept) !== 0 && (
                    <div className="rounded-xl bg-surface p-4">
                      <p className="text-xs font-semibold text-muted">{t('Pedidos de prueba sin cancelar')} · {s.currency}</p>
                      <p className="mt-1 text-xl font-bold tabular-nums">{money(s.testKept, s.currency)}</p>
                      <p className="text-xs text-muted">{t('No cuentan como ventas.')}</p>
                    </div>
                  )}
                </Fragment>
              ))}
              {d.currencies.map((c: any) => (
                <div key={c.currency} className={`rounded-xl p-4 ${c.balanced ? 'bg-emerald-50' : 'bg-red-50'}`}>
                  <p className={`flex items-center gap-1 text-xs font-semibold ${c.balanced ? 'text-emerald-700' : 'text-red-700'}`}>{c.balanced ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />} {c.balanced ? t('Cuadra') : t('No cuadra')} · {c.currency}</p>
                  <p className="mt-1 text-xs text-muted">{t('Resultado de la plataforma en el mes: {a}', { a: money(c.result, c.currency) })}</p>
                </div>
              ))}
              {!d.currencies.length && <p className="text-sm text-muted">{t('Sin movimientos en el libro mayor hasta este mes.')}</p>}
            </div>
            <div className="grid gap-1 px-5 pb-5 text-xs text-muted print:hidden">
              {d.status === 'CLOSED' && <p>{t('Cerrado el {a}.', { a: fmtDateTime(d.closedAt) })}{d.closeNote ? ` ${d.closeNote}` : ''}</p>}
              {d.reopenedAt && d.status !== 'CLOSED' && <p>{t('Reabierto el {a}: {b}', { a: fmtDateTime(d.reopenedAt), b: d.reopenNote ?? '' })}</p>}
              {d.status !== 'CLOSED' && !d.checks.ended && <p>{t('Se podrá cerrar a partir del {a}.', { a: fmtDate(d.checks.closableFrom) })}</p>}
              {d.status !== 'CLOSED' && d.checks.earlierOpen.length > 0 && <p className="text-amber-700">{t('Primero cierra los meses anteriores: {a}.', { a: d.checks.earlierOpen.join(', ') })}</p>}
              {d.checks.draftBatches > 0 && <p className="text-amber-700">{t('Hay {n} asientos en borrador creados este mes; si se publican, quedarán en el mes en curso.', { n: d.checks.draftBatches })}</p>}
              {d.status === 'CLOSED' && d.comparisonAvailable !== true && <p className="text-amber-700">{t('Comparación con el cierre no disponible; no se puede verificar si hay diferencias.')}</p>}
              {d.comparisonAvailable === true && d.differences.length > 0 && <p className="text-red-700">{t('Las cifras actuales difieren de las guardadas al cerrar en {n} cuentas: {a}.', { n: d.differences.length, a: d.differences.map((x: any) => x.code).join(', ') })}</p>}
            </div>
          </Card>
          {!!d.sales?.orders.length && (
            <Card>
              <CardHeader title={t('Pedidos del mes')} subtitle={t('Dinero cobrado y devuelto en el mes, pedido por pedido.')} />
              <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr>
                  <th className="px-5 py-3">{t('Pedido')}</th><th>{t('Fecha')}</th><th>{t('Estado')}</th><th className="text-right">{t('Cobrado')}</th>
                  <th className="text-right">{t('Cancelado')}</th><th className="pr-5 text-right">{t('No cancelado')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.sales.orders.map((o: any) => (
                    <tr key={`${o.id}-${o.currency}`}>
                      <td className="px-5 py-2"><Link className="font-semibold hover:underline" href={`/admin/pedidos/${o.id}`}>#{o.number}</Link></td>
                      <td>{fmtDate(o.placedAt)}</td>
                      <td><span className="flex gap-1">
                        {Number(o.cancelled) === 0 ? <Badge tone="green">{t('No cancelado')}</Badge> : Number(o.kept) > 0 ? <Badge tone="amber">{t('Cancelado en parte')}</Badge> : <Badge tone="red">{t('Cancelado')}</Badge>}
                        {o.test && <Badge tone="gray">{t('Prueba')}</Badge>}
                      </span></td>
                      <td className="text-right tabular-nums">{money(o.collected, o.currency)}</td>
                      <td className="text-right tabular-nums">{Number(o.cancelled) ? money(o.cancelled, o.currency) : '—'}</td>
                      <td className="pr-5 text-right tabular-nums">{Number(o.kept) ? money(o.kept, o.currency) : '—'}</td>
                    </tr>
                  ))}
                </tbody></table></div>
              {d.sales.orderCount > d.sales.orders.length && <p className="px-5 py-3 text-xs text-muted">{t('Se muestran los {a} pedidos más recientes de {b}; los totales incluyen todos.', { a: d.sales.orders.length, b: d.sales.orderCount })}</p>}
            </Card>
          )}
          <Card>
            <CardHeader title={t('Movimientos contables')} subtitle={t('No son ventas: el mismo dinero se anota al cobrarlo, repartirlo, retirarlo y depositarlo.')} />
            {d.rows.length ? (
              <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr>
                  <th className="px-5 py-3">{t('Cuenta')}</th><th className="text-right">{t('Saldo inicial')}</th><th className="text-right">{t('Débitos')}</th><th className="text-right">{t('Créditos')}</th>
                  <th className="text-right">{t('Saldo deudor')}</th><th className="pr-5 text-right">{t('Saldo acreedor')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.rows.map((r: any, i: number) => {
                    const [dr, cr] = split(r.closing);
                    const head = i === 0 || d.rows[i - 1].class !== r.class || d.rows[i - 1].currency !== r.currency;
                    return (
                      <Fragment key={`${r.currency}-${r.code}`}>
                        {head && <tr className="bg-surface/60"><td colSpan={6} className="px-5 py-2 text-xs font-bold uppercase text-muted">{t(CLASS_LABEL[r.class] ?? r.class)} · {r.currency}</td></tr>}
                        <tr>
                          <td className="px-5 py-2"><p className="font-semibold">{t(ACCOUNT_LABEL[r.code] ?? r.code)}</p><p className="text-xs text-muted">{r.code}</p></td>
                          <td className="text-right tabular-nums">{money(r.opening, r.currency)}</td>
                          <td className="text-right tabular-nums">{money(debits(r), r.currency)}</td>
                          <td className="text-right tabular-nums">{money(credits(r), r.currency)}</td>
                          <td className="text-right tabular-nums">{dr != null && Number(dr) !== 0 ? money(dr, r.currency) : '—'}</td>
                          <td className="pr-5 text-right tabular-nums">{cr != null ? money(cr, r.currency) : '—'}</td>
                        </tr>
                      </Fragment>
                    );
                  })}
                  {d.currencies.map((c: any) => (
                    <tr key={`t-${c.currency}`} className="bg-surface font-bold">
                      <td className="px-5 py-3">{t('Total de movimientos')} {c.currency}</td><td />
                      <td className="text-right tabular-nums">{money(debits(c), c.currency)}</td>
                      <td className="text-right tabular-nums">{money(credits(c), c.currency)}</td>
                      <td className="text-right tabular-nums">{money(c.closingDebit, c.currency)}</td>
                      <td className="pr-5 text-right tabular-nums">{money(c.closingCredit, c.currency)}</td>
                    </tr>
                  ))}
                </tbody></table></div>
            ) : <Empty title={t('Sin movimientos en el libro mayor hasta este mes.')} />}
          </Card>
          {cancelled.length > 0 && (
            <Card>
              <CardHeader title={t('Retiros cancelados')} subtitle={t('El dinero volvió al saldo de la tienda. Si el retiro se pidió y se canceló en este mes, no suma en la tabla de arriba.')} />
              <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr>
                  <th className="px-5 py-3">{t('Retiro')}</th><th>{t('Tienda')}</th><th>{t('Solicitado')}</th><th>{t('Cancelado')}</th>
                  <th>{t('En la tabla')}</th><th className="pr-5 text-right">{t('Importe')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {cancelled.map((p: any) => (
                    <tr key={p.id}>
                      <td className="px-5 py-2 font-semibold">{p.number}</td>
                      <td>{p.seller ?? '—'}</td>
                      <td>{fmtDateTime(p.reservedAt)}</td>
                      <td>{fmtDateTime(p.cancelledAt)}</td>
                      <td>{p.sameMonth ? <Badge tone="gray">{t('No suma')}</Badge> : <Badge tone="amber">{t('Suma la devolución')}</Badge>}</td>
                      <td className="pr-5 text-right tabular-nums">{money(p.amount, p.currency)}</td>
                    </tr>
                  ))}
                </tbody></table></div>
              <div className="grid gap-1 px-5 py-3 text-xs text-muted">
                {cancelled.some((p: any) => !p.sameMonth) && <p>{t('Si se pidió en un mes anterior, la devolución sí suma en este, porque aquel mes terminó con el dinero apartado.')}</p>}
                {d.cancelledPayouts.count > cancelled.length && <p>{t('Se muestran los {a} retiros más recientes de {b}; los totales incluyen todos.', { a: cancelled.length, b: d.cancelledPayouts.count })}</p>}
                {ledgerTotals.map((c: any) => <p key={c.currency}>{t('El libro mayor conserva todos los asientos. Con estos retiros, los débitos suman {a} y los créditos {b}.', { a: money(c.debits, c.currency), b: money(c.credits, c.currency) })}</p>)}
              </div>
            </Card>
          )}
        </article>
      )}
      <Dialog open={dlg === 'close'} onOpenChange={(o) => !o && setDlg(null)} title={t('Cerrar {m}', { m: month ? monthName(month) : '' })}
        description={t('Se guarda una copia del balance de comprobación y no se podrán registrar asientos con fecha de este mes. Las correcciones posteriores se registran en el mes en curso.')}
        footer={<><Button variant="secondary" onClick={() => setDlg(null)}>{t('Cancelar')}</Button><Button loading={busy} onClick={act}><Lock /> {t('Cerrar mes')}</Button></>}>
        <Field label={t('Nota (opcional)')} hint={t('Por ejemplo, quién revisó o la referencia del contador.')}><Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </Dialog>
      <Dialog open={dlg === 'reopen'} onOpenChange={(o) => !o && setDlg(null)} title={t('Reabrir {m}', { m: month ? monthName(month) : '' })}
        description={t('El mes deja de estar bloqueado hasta que lo cierres de nuevo. Queda registrado en la auditoría.') + ' ' + t('Solo se puede reabrir el último mes cerrado.')}
        footer={<><Button variant="secondary" onClick={() => setDlg(null)}>{t('Cancelar')}</Button><Button variant="dangerSolid" loading={busy} disabled={note.trim().length < 10} onClick={act}><LockOpen /> {t('Reabrir')}</Button></>}>
        <Field label={t('Motivo')} required hint={t('Al menos 10 caracteres.')}><Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
