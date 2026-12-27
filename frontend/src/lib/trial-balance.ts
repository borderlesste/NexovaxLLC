import { toCsv } from './csv';
import { stampInZone } from './zoned-date';

/**
 * Where the figures of a month come from (Admin → Finanzas → Cierre contable):
 * - LIVE: open or reopened month, straight from the ledger.
 * - SNAPSHOT: closed month, the copy saved when it was closed.
 * - MISSING: closed month without that copy, or with one that is not whole. There is no result to show: today's figures are not the close.
 * - UNAVAILABLE: closed month with a copy that the API does not deliver yet (an API older than this page).
 */
export type FiguresSource = 'LIVE' | 'SNAPSHOT' | 'MISSING' | 'UNAVAILABLE';

export function figuresSource(d: { status: string; source?: string | null; snapshotAt?: string | null }): FiguresSource {
  if (d.status !== 'CLOSED') return 'LIVE';
  if (d.source === 'SNAPSHOT') return 'SNAPSHOT';
  return d.source !== 'MISSING' && d.snapshotAt ? 'UNAVAILABLE' : 'MISSING';
}

/** Whether there are figures that can be shown, printed and exported as those of the month. */
export const hasFigures = (d: Parameters<typeof figuresSource>[0]) => ['LIVE', 'SNAPSHOT'].includes(figuresSource(d));

/** Month's debits and credits without the withdrawals requested and cancelled in it. An older API only sends the full totals. */
export const debits = (r: any): string => r.netDebits ?? r.debits;
export const credits = (r: any): string => r.netCredits ?? r.credits;
/** Currencies whose ledger totals are higher because of those withdrawals. */
export const totalsWithCancelled = (d: any): any[] => d.currencies.filter((c: any) => debits(c) !== c.debits || credits(c) !== c.credits);

type Translate = (s: string, vars?: Record<string, string | number>) => string;

/** CSV of a month with its limits, state and origin of the figures; null when the month has none to export. */
export function trialBalanceCsv(d: any, o: { t: Translate; account: (code: string) => string; accountClass: (code: string) => string; status: string }): string | null {
  const { t } = o;
  if (!hasFigures(d)) return null;
  const rows: unknown[][] = [[t('Cuenta'), t('Código'), t('Tipo'), t('Moneda'), t('Saldo inicial'), t('Débitos'), t('Créditos'), t('Saldo final'), t('Asientos')]];
  for (const r of d.rows) rows.push([o.account(r.code), r.code, o.accountClass(r.class), r.currency, r.opening, debits(r), credits(r), r.closing, r.netBatches ?? r.batches]);
  for (const c of d.currencies) rows.push([t('Total'), '', '', c.currency, '', debits(c), credits(c), '', '']);
  const cancelled: any[] = d.cancelledPayouts?.items ?? [];
  if (cancelled.length) {
    for (const c of totalsWithCancelled(d)) rows.push([t('Total con los retiros cancelados'), '', '', c.currency, '', c.debits, c.credits, '', '']);
    rows.push([], [t('Retiros cancelados')], [t('Retiro'), t('Tienda'), t('Solicitado'), t('Cancelado'), t('Moneda'), t('Importe'), t('En la tabla')]);
    for (const p of cancelled) rows.push([p.number, p.seller ?? '', stampInZone(p.reservedAt, d.timeZone), stampInZone(p.cancelledAt, d.timeZone), p.currency, p.amount, p.sameMonth ? t('No suma') : t('Suma la devolución')]);
  }
  const at = (v: string) => `${stampInZone(v, d.timeZone)} (${d.timeZone})`;
  rows.push([], [t('Mes'), d.month], [t('Desde'), at(d.from)], [t('Hasta (sin incluir)'), at(d.to)], [t('Estado'), o.status]);
  if (d.status === 'CLOSED') rows.push([t('Cerrado'), at(d.closedAt)]);
  rows.push([t('Cifras'), figuresSource(d) === 'SNAPSHOT' ? t('Guardadas al cerrar el mes') : t('Calculadas ahora con el libro mayor'), d.computedAt ? at(d.computedAt) : '']); // an older API does not say when
  if (d.differences.length) rows.push([t('Cuentas que hoy difieren de lo guardado'), d.differences.map((x: any) => x.code).join(', ')]);
  return toCsv(rows);
}
