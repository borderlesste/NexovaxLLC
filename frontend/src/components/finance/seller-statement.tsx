'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, History, Printer } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { usePublicConfig, useSellerStatsRows } from '@/lib/config';
import { toCsv } from '@/lib/csv';
import { cn, fmtDate, fmtDateTime, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { PagedArea, usePager } from '@/components/ui/paged-list';
import { LogoMark } from '@/components/layout/logo';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0);
  const today = new Date();
  return { from: `${ym}-01`, to: iso(last < today ? last : today) };
};
const thisMonth = () => iso(new Date()).slice(0, 7);

const n = (v: unknown) => Number(v ?? 0);
const orderRef = (r: any) => (r.sellerOrder ? `#V-${r.sellerOrder}` : '');

/** What a ledger movement means for the store, in its words (the ledger batch type is internal). */
export function movementLabel(r: any) {
  const ref = orderRef(r);
  const po = r.payout ? `#PO-${r.payout}` : '';
  const type: string = r.type ?? '';
  if (type === 'SELLER_BALANCE_ADJUSTMENT') return n(r.amount) >= 0 ? t('Abono del equipo: {a}', { a: t(r.reason ?? '') }) : t('Cargo del equipo: {a}', { a: t(r.reason ?? '') });
  if (type === 'SELLER_DEBT_PAYMENT') return t('Pago de saldo a deber recibido ({a})', { a: r.reference ?? '' });
  if (type === 'SELLER_DEBT_RECOVERY') return t('Saldo a deber descontado del disponible');
  if (po) {
    if (n(r.reserve) > 0) return t('Retiro solicitado {a}', { a: po });
    if (n(r.reserve) < 0 && n(r.available) > 0) return t('Retiro cancelado o devuelto {a}', { a: po });
    if (n(r.reserve) < 0) return t('Retiro pagado {a}', { a: po });
    return t('Retiro {a}', { a: po });
  }
  if (type === 'SALE') return t('Venta {a}', { a: ref });
  if (type.includes('RELEASE')) return t('Fondos liberados {a}', { a: ref });
  if (type.startsWith('RETURN_SHIPPING')) return t('Etiqueta de devolución {a}', { a: ref });
  if (type.includes('REFUND') || type.includes('CANCEL')) return t('Reembolso {a}', { a: ref });
  if (type.includes('CHARGEBACK') || type.includes('DISPUTE')) return t('Disputa de pago {a}', { a: ref });
  if (type.includes('REFERRAL')) return t('Comisión de afiliado {a}', { a: ref });
  if (type.includes('SHIPPING')) return t('Envío {a}', { a: ref });
  return t('Movimiento de saldo {a}', { a: ref });
}

/** Non-zero parts of a movement: which balance it moved (pending, available, payout in progress, owed). */
function parts(r: any, cur: string) {
  const out: string[] = [];
  if (n(r.pending)) out.push(`${t('Pendiente')} ${n(r.pending) > 0 ? '+' : ''}${money(r.pending, cur)}`);
  if (n(r.available)) out.push(`${t('Disponible')} ${n(r.available) > 0 ? '+' : ''}${money(r.available, cur)}`);
  if (n(r.reserve)) out.push(`${t('En retiro')} ${n(r.reserve) > 0 ? '+' : ''}${money(r.reserve, cur)}`);
  if (n(r.receivable)) out.push(`${t('A deber')} ${n(r.receivable) > 0 ? '+' : ''}${money(r.receivable, cur)}`);
  return out.join(' · ');
}

/**
 * Account statement of a store: every balance movement of a period with opening and closing balances.
 * Used by the store (Vendedor → Finanzas → Estado de cuenta) and by admins (Vendedores → tienda).
 * CSV for spreadsheets; «Imprimir o guardar PDF» prints the statement only (browser PDF).
 * The screen shows one page of movements; the CSV and the print carry them all.
 */
export function SellerStatement({ endpoint, backHref, backLabel }: { endpoint: string; backHref: string; backLabel: string }) {
  const cfg = usePublicConfig();
  const [month, setMonth] = useState(thisMonth());
  const [range, setRange] = useState(() => monthRange(thisMonth()));
  const q = useQuery({ queryKey: ['seller-statement', endpoint, range.from, range.to], queryFn: () => get(`${endpoint}?from=${range.from}&to=${range.to}`) });
  const pickMonth = (ym: string) => { if (!/^\d{4}-\d{2}$/.test(ym)) return; setMonth(ym); setRange(monthRange(ym)); };
  // Other days than a whole month: the month field is left empty, or it would name a month that is not the one shown.
  const pickDays = (r: { from: string; to: string }) => {
    const ym = r.from.slice(0, 7), whole = monthRange(ym);
    setMonth(r.from === whole.from && r.to === whole.to ? ym : '');
    setRange(r);
  };
  const d = q.data;
  const pager = usePager<any>(d?.rows ?? [], useSellerStatsRows().statementRows, `${endpoint}|${range.from}|${range.to}`);
  const firstRow = (pager.page - 1) * pager.pageSize;
  const cur = d?.currency;
  const brand = cfg?.name || 'NEXOVAX';

  // The store's own statement comes without the platform commission while Admin → Configuración → Comisiones →
  // «Mostrar el desglose de comisión al vendedor» is off; then there is no commission line nor CSV column.
  const showCommission = !!d?.rows.some((r: any) => r.saleCommission !== undefined);

  const exportCsv = () => {
    const rows: unknown[][] = [
      [t('Estado de cuenta'), d.store?.name ?? ''],
      [t('Período'), d.from, d.to],
      [t('Moneda'), cur],
      [t('Saldo inicial'), d.opening.balance],
      [],
      [t('Fecha'), t('Asiento'), t('Concepto'), t('Detalle'), t('Referencia'), t('Total pagado por el cliente'), ...(showCommission ? [t('Comisión de la plataforma')] : []), t('Comisión de afiliado'),
       t('Pendiente'), t('Disponible'), t('En retiro'), t('A deber'), t('Movimiento'), t('Saldo')],
      ...d.rows.map((r: any) => [
        r.at, r.entry, movementLabel(r), r.note ?? '', [orderRef(r), r.payout ? `#PO-${r.payout}` : '', r.reference ?? ''].filter(Boolean).join(' '),
        r.saleGross ?? '', ...(showCommission ? [r.saleCommission ?? ''] : []), r.saleAffiliate ?? '', r.pending, r.available, r.reserve, r.receivable, r.amount, r.balance,
      ]),
      [],
      [t('Entradas'), d.totals.inflow],
      [t('Salidas'), d.totals.outflow],
      [t('Saldo final'), d.closing.balance],
      [t('Pendiente'), d.closing.pending],
      [t('Disponible'), d.closing.available],
      [t('En retiro'), d.closing.reserve],
      [t('A deber'), d.closing.receivable],
    ];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
    a.download = `estado-de-cuenta-${d.from}-${d.to}.csv`;
    a.click();
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 print:hidden">
        <Button variant="outline" size="sm" asChild><Link href={backHref}><ArrowLeft /> {backLabel}</Link></Button>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-muted">{t('Mes')}
            <Input type="month" className="mt-1 w-40" value={month} max={thisMonth()} onChange={(e) => pickMonth(e.target.value)} />
          </label>
          <label className="text-xs font-semibold text-muted">{t('Desde')}
            <Input type="date" className="mt-1 w-40" value={range.from} max={range.to} onChange={(e) => e.target.value && pickDays({ ...range, from: e.target.value })} />
          </label>
          <label className="text-xs font-semibold text-muted">{t('Hasta')}
            <Input type="date" className="mt-1 w-40" value={range.to} min={range.from} max={iso(new Date())} onChange={(e) => e.target.value && pickDays({ ...range, to: e.target.value })} />
          </label>
          <Button variant="secondary" size="sm" onClick={() => { setMonth(''); setRange({ from: '2020-01-01', to: iso(new Date()) }); }}><History /> {t('Todo el historial')}</Button>
          <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!d}><Download /> CSV</Button>
          <Button size="sm" onClick={() => window.print()} disabled={!d}><Printer /> {t('Imprimir o guardar PDF')}</Button>
        </div>
      </div>

      {q.isLoading ? <PageLoader /> : q.isError || !d ? <ErrorBox message={t('No se pudo cargar el estado de cuenta.')} onRetry={() => void q.refetch()} /> : (
        <article data-print-area data-statement className="card mx-auto p-6 text-sm sm:p-10">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
            <div className="flex items-center gap-3">
              <LogoMark className="size-12" />
              <div>
                <p className="text-xl font-black tracking-[0.08em]">{brand}</p>
                {cfg?.company?.legalName && <p className="text-muted">{cfg.company.legalName}</p>}
                {cfg?.company?.address && <p className="text-muted">{cfg.company.address}</p>}
                {(cfg?.supportEmail || cfg?.company?.phone) && <p className="text-muted">{[cfg?.supportEmail, cfg?.company?.phone].filter(Boolean).join(' · ')}</p>}
              </div>
            </div>
            <div className="sm:text-right">
              <h1 className="text-2xl font-extrabold">{t('Estado de cuenta')}</h1>
              <p className="font-semibold">{d.store?.name}</p>
              {d.store?.legalName && <p className="text-muted">{d.store.legalName}</p>}
              <p className="text-muted">{fmtDate(`${d.from}T12:00:00`)} – {fmtDate(`${d.to}T12:00:00`)} · {cur}</p>
            </div>
          </header>

          <section className="grid grid-cols-2 gap-3 border-b border-line py-5 sm:grid-cols-4" data-statement-summary>
            <div><p className="text-xs font-bold uppercase text-muted">{t('Saldo inicial')}</p><p className="mt-1 text-lg font-extrabold">{money(d.opening.balance, cur)}</p></div>
            <div><p className="text-xs font-bold uppercase text-muted">{t('Entradas')}</p><p className="mt-1 text-lg font-extrabold text-emerald-700">+ {money(d.totals.inflow, cur)}</p></div>
            <div><p className="text-xs font-bold uppercase text-muted">{t('Salidas')}</p><p className="mt-1 text-lg font-extrabold text-red-600">- {money(d.totals.outflow, cur)}</p></div>
            <div><p className="text-xs font-bold uppercase text-muted">{t('Saldo final')}</p><p className="mt-1 text-lg font-extrabold">{money(d.closing.balance, cur)}</p></div>
            <p className="col-span-2 text-xs text-muted sm:col-span-4">
              {[`${t('Pendiente')}: ${money(d.closing.pending, cur)}`, `${t('Disponible')}: ${money(d.closing.available, cur)}`,
                n(d.closing.reserve) ? `${t('En retiro')}: ${money(d.closing.reserve, cur)}` : '',
                n(d.closing.receivable) ? `${t('A deber')}: ${money(d.closing.receivable, cur)}` : ''].filter(Boolean).join(' · ')}
            </p>
          </section>

          {d.rows.length ? (
            <div className="py-4">
              <PagedArea always pager={pager} label="movimientos" className="overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead><tr className="text-left text-xs uppercase text-muted">
                  <th className="py-1.5 font-semibold">{t('Fecha')}</th><th className="py-1.5 pl-3 font-semibold">{t('Concepto')}</th>
                  <th className="whitespace-nowrap py-1.5 pl-3 text-right font-semibold">{t('Movimiento')}</th><th className="whitespace-nowrap py-1.5 pl-3 text-right font-semibold">{t('Saldo')}</th>
                </tr></thead>
                <tbody>
                  {d.rows.map((r: any, i: number) => (
                    <tr key={r.entry} className={cn('break-inside-avoid border-t border-line/60 align-top', (i < firstRow || i >= firstRow + pager.pageSize) && 'hidden print:table-row')}>
                      <td className="whitespace-nowrap py-2 text-muted">{fmtDate(r.at)}</td>
                      <td className="py-2 pl-3">
                        <p className="font-semibold">{movementLabel(r)}</p>
                        {r.type === 'SALE' && r.saleGross != null && (
                          <p className="text-xs text-muted">{[`${t('Total pagado por el cliente')} ${money(r.saleGross, cur)}`, n(r.saleCommission) ? `${t('Comisión')} -${money(r.saleCommission, cur)}` : '', n(r.saleAffiliate) ? `${t('Afiliado')} -${money(r.saleAffiliate, cur)}` : ''].filter(Boolean).join(' · ')}</p>
                        )}
                        {r.note && <p className="text-xs text-muted">{r.note}</p>}
                        <p className="text-xs text-muted">{parts(r, cur)}</p>
                      </td>
                      <td className={`whitespace-nowrap py-2 pl-3 text-right font-semibold ${n(r.amount) > 0 ? 'text-emerald-700' : n(r.amount) < 0 ? 'text-red-600' : 'text-muted'}`}>{n(r.amount) > 0 ? '+ ' : ''}{money(r.amount, cur)}</td>
                      <td className="whitespace-nowrap py-2 pl-3 text-right">{money(r.balance, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </PagedArea>
              {d.truncated && <p className="mt-3 text-xs text-amber-700 print:hidden">{t('Se muestran los primeros {a} movimientos. Elige un período más corto para ver el resto.', { a: d.maxRows })}</p>}
            </div>
          ) : <div className="py-6"><Empty title={t('Sin movimientos en este período')} /></div>}

          <footer className="border-t border-line pt-4 text-xs text-muted">
            <p>{t('Saldo = pendiente + disponible + en retiro − saldo a deber. Los fondos pendientes pasan a disponibles al cumplirse la retención tras la entrega.')}</p>
            {!showCommission && d.rows.some((r: any) => r.type === 'SALE') && <p className="mt-1">{t('En cada venta, el movimiento es tu ganancia por los productos vendidos.')}</p>}
            <p className="mt-1">{t('Emitido el {date}', { date: fmtDateTime(new Date()) })}</p>
          </footer>
        </article>
      )}
    </div>
  );
}
