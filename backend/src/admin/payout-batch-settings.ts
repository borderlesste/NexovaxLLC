/**
 * Batch payouts (Admin → Pagos por lote, /admin/pagos-lote).
 *
 * Due payouts are grouped by currency and payout method (a bank file holds one of each) and cut into batches:
 * - `maxPayoutsPerBatch`: at most this many payouts in one batch (default 10). With 23 due payouts the team
 *   gets 3 batches (10 + 10 + 3), oldest requests first.
 * - `maxAmountPerBatch`: a batch never adds up to more than this amount (0 = no limit). A single payout larger
 *   than the limit goes alone in its own batch, marked so the team reviews it.
 * - `approvePendingOnBuild`: when building batches, payouts still waiting for approval are approved and included.
 * - `requireVerifiedAccount`: only payouts to a verified payout method go into a batch.
 * - `numberPrefix`: batches are numbered PREFIX-YYYY-0001.
 * - `unpaidAlertDays`: an approved payout still unpaid after this many days is flagged in Admin → Solicitudes and
 *   the administrators get a notice, repeated every time the same number of days goes by (0 = no notice).
 * - `files`: bank file format per country of the payee's account, originator data and CSV template
 *   (see payout-files.ts).
 */
import { DEFAULT_PAYOUT_FILES, invalidPayoutFiles, normalizePayoutFiles, PayoutFileSettings } from './payout-files';

export interface PayoutBatchSettings {
  enabled: boolean;
  maxPayoutsPerBatch: number;
  maxAmountPerBatch: number;
  approvePendingOnBuild: boolean;
  requireVerifiedAccount: boolean;
  numberPrefix: string;
  unpaidAlertDays: number;
  files: PayoutFileSettings;
}

export const PAYOUT_BATCH_LIMITS = { maxPayoutsPerBatch: [1, 500], maxAmountPerBatch: [0, 10_000_000], unpaidAlertDays: [0, 60] } as const;
const PREFIX = /^[A-Z0-9]{2,10}$/;

export const DEFAULT_PAYOUT_BATCHES: PayoutBatchSettings = {
  enabled: true,
  maxPayoutsPerBatch: 10,
  maxAmountPerBatch: 0,
  approvePendingOnBuild: false,
  requireVerifiedAccount: true,
  numberPrefix: 'NXP',
  unpaidAlertDays: 2,
  files: DEFAULT_PAYOUT_FILES,
};

export function normalizePayoutBatches(v: unknown): PayoutBatchSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<PayoutBatchSettings>;
  const d = DEFAULT_PAYOUT_BATCHES;
  const L = PAYOUT_BATCH_LIMITS;
  const n = Number(o.maxPayoutsPerBatch);
  const a = Number(o.maxAmountPerBatch);
  const days = Number(o.unpaidAlertDays);
  const prefix = String(o.numberPrefix ?? '').trim().toUpperCase();
  return {
    enabled: o.enabled === undefined ? d.enabled : o.enabled === true,
    maxPayoutsPerBatch: o.maxPayoutsPerBatch != null && Number.isFinite(n) ? Math.min(L.maxPayoutsPerBatch[1], Math.max(L.maxPayoutsPerBatch[0], Math.round(n))) : d.maxPayoutsPerBatch,
    maxAmountPerBatch: o.maxAmountPerBatch != null && Number.isFinite(a) ? Math.min(L.maxAmountPerBatch[1], Math.max(0, Math.round(a * 100) / 100)) : d.maxAmountPerBatch,
    approvePendingOnBuild: o.approvePendingOnBuild === true,
    requireVerifiedAccount: o.requireVerifiedAccount !== false,
    numberPrefix: PREFIX.test(prefix) ? prefix : d.numberPrefix,
    unpaidAlertDays: o.unpaidAlertDays != null && Number.isFinite(days) ? Math.min(L.unpaidAlertDays[1], Math.max(L.unpaidAlertDays[0], Math.round(days))) : d.unpaidAlertDays,
    files: normalizePayoutFiles((o as any).files),
  };
}

/** Message for the admin when a value is invalid (null = valid). */
export function invalidPayoutBatches(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de los pagos por lote inválida.';
  const o = v as Record<string, unknown>;
  const L = PAYOUT_BATCH_LIMITS;
  if (o.maxPayoutsPerBatch != null) {
    const n = Number(o.maxPayoutsPerBatch);
    if (!Number.isInteger(n) || n < L.maxPayoutsPerBatch[0] || n > L.maxPayoutsPerBatch[1]) return `El máximo de pagos por lote debe estar entre ${L.maxPayoutsPerBatch[0]} y ${L.maxPayoutsPerBatch[1]}.`;
  }
  if (o.maxAmountPerBatch != null) {
    const n = Number(o.maxAmountPerBatch);
    if (!Number.isFinite(n) || n < 0 || n > L.maxAmountPerBatch[1]) return 'El monto máximo por lote debe ser 0 (sin límite) o un monto positivo.';
  }
  if (o.numberPrefix != null && !PREFIX.test(String(o.numberPrefix).trim().toUpperCase())) return 'El prefijo debe tener de 2 a 10 letras o números, sin espacios.';
  if (o.unpaidAlertDays != null) {
    const n = Number(o.unpaidAlertDays);
    if (String(o.unpaidAlertDays).trim() === '' || !Number.isInteger(n) || n < L.unpaidAlertDays[0] || n > L.unpaidAlertDays[1]) return `Los días para avisar de un retiro sin pagar deben estar entre ${L.unpaidAlertDays[0]} y ${L.unpaidAlertDays[1]}.`;
  }
  return invalidPayoutFiles(o.files);
}

export type BatchCandidate = { id: string; amount: string; currency: string; method: string; requestedAt: string | Date };
export type PlannedBatch<T extends BatchCandidate> = { currency: string; method: string; items: T[]; total: string; oversize: boolean };

/**
 * Cuts due payouts into batches: one group per currency + method, oldest first, closing a batch when the next
 * payout would pass the count or amount limit. Amounts are added in cents, never with floats.
 */
export function planBatches<T extends BatchCandidate>(rows: T[], s: Pick<PayoutBatchSettings, 'maxPayoutsPerBatch' | 'maxAmountPerBatch'>): PlannedBatch<T>[] {
  const cents = (v: string) => {
    const [i, f = ''] = String(v).split('.');
    return BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
  };
  const fmt = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;
  const maxCount = Math.max(1, s.maxPayoutsPerBatch);
  const maxAmount = s.maxAmountPerBatch > 0 ? BigInt(Math.round(s.maxAmountPerBatch * 100)) : 0n;
  const groups = new Map<string, T[]>();
  for (const r of [...rows].sort((a, b) => new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime())) {
    const k = `${r.currency}:${r.method}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: PlannedBatch<T>[] = [];
  for (const items of groups.values()) {
    let cur: T[] = [];
    let sum = 0n;
    const close = () => {
      if (!cur.length) return;
      out.push({ currency: cur[0].currency, method: cur[0].method, items: cur, total: fmt(sum), oversize: maxAmount > 0n && sum > maxAmount });
      cur = [];
      sum = 0n;
    };
    for (const r of items) {
      const amt = cents(r.amount);
      if (cur.length && (cur.length >= maxCount || (maxAmount > 0n && sum + amt > maxAmount))) close();
      cur.push(r);
      sum += amt;
      if (maxAmount > 0n && amt > maxAmount) close();
    }
    close();
  }
  return out;
}
