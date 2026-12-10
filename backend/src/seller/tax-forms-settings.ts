/**
 * Tax documentation rules an administrator can tune (Admin → Configuración → Comisiones → Formularios fiscales).
 *
 * - `payoutGate`: what a store needs before it can withdraw: nothing, a signed form (SUBMITTED) or a form the
 *   team approved (APPROVED). An expired W-8 counts as no form.
 * - 1099-K: a US store (W-9, or no valid W-8) is reportable for a calendar year once its gross payments
 *   exceed `thresholdAmount` AND its transactions exceed `thresholdTransactions` (federal rule; the IRS set
 *   20,000 USD and 200 transactions again from 2025). Some states ask for less: `stateThresholds` lists them.
 * - `warnAtPercent`: from this share of both thresholds the store without a form is reminded, and the admin
 *   tracker marks it as close.
 */
export type TaxPayoutGate = 'NONE' | 'SUBMITTED' | 'APPROVED';

export interface StateThreshold {
  state: string;
  amount: number;
  transactions: number;
}

export interface TaxFormsSettings {
  enabled: boolean;
  payoutGate: TaxPayoutGate;
  thresholdAmount: number;
  thresholdTransactions: number;
  stateThresholds: StateThreshold[];
  warnAtPercent: number;
  renewalReminderDays: number;
  notifySellers: boolean;
}

export const TAX_FORMS_LIMITS = {
  amount: [0, 10_000_000],
  transactions: [0, 1_000_000],
  warnAtPercent: [10, 100],
  renewalReminderDays: [7, 180],
  states: 60,
} as const;

export const DEFAULT_TAX_FORMS: TaxFormsSettings = {
  enabled: true,
  payoutGate: 'SUBMITTED',
  thresholdAmount: 20000,
  thresholdTransactions: 200,
  stateThresholds: [],
  warnAtPercent: 80,
  renewalReminderDays: 60,
  notifySellers: true,
};

const GATES: TaxPayoutGate[] = ['NONE', 'SUBMITTED', 'APPROVED'];
const clamp = (v: unknown, [min, max]: readonly [number, number], fallback: number, dp = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const f = 10 ** dp;
  return Math.min(max, Math.max(min, Math.round(n * f) / f));
};

export function normalizeTaxForms(v: unknown): TaxFormsSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<TaxFormsSettings>;
  const d = DEFAULT_TAX_FORMS;
  const seen = new Set<string>();
  const states = (Array.isArray(o.stateThresholds) ? o.stateThresholds : [])
    .map((s: any) => ({
      state: String(s?.state ?? '').trim().toUpperCase(),
      amount: clamp(s?.amount, TAX_FORMS_LIMITS.amount, 0, 2),
      transactions: clamp(s?.transactions, TAX_FORMS_LIMITS.transactions, 0),
    }))
    .filter((s) => /^[A-Z]{2}$/.test(s.state) && !seen.has(s.state) && seen.add(s.state))
    .slice(0, TAX_FORMS_LIMITS.states);
  return {
    enabled: o.enabled !== false,
    payoutGate: GATES.includes(o.payoutGate as TaxPayoutGate) ? (o.payoutGate as TaxPayoutGate) : d.payoutGate,
    thresholdAmount: clamp(o.thresholdAmount, TAX_FORMS_LIMITS.amount, d.thresholdAmount, 2),
    thresholdTransactions: clamp(o.thresholdTransactions, TAX_FORMS_LIMITS.transactions, d.thresholdTransactions),
    stateThresholds: states,
    warnAtPercent: clamp(o.warnAtPercent, TAX_FORMS_LIMITS.warnAtPercent, d.warnAtPercent),
    renewalReminderDays: clamp(o.renewalReminderDays, TAX_FORMS_LIMITS.renewalReminderDays, d.renewalReminderDays),
    notifySellers: o.notifySellers !== false,
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidTaxForms(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de formularios fiscales inválida.';
  const o = v as Partial<TaxFormsSettings>;
  if (o.payoutGate != null && !GATES.includes(o.payoutGate)) return 'Requisito para retirar inválido.';
  const range = (x: unknown, [min, max]: readonly [number, number]) => x == null || (Number.isFinite(Number(x)) && Number(x) >= min && Number(x) <= max);
  if (!range(o.thresholdAmount, TAX_FORMS_LIMITS.amount) || !range(o.thresholdTransactions, TAX_FORMS_LIMITS.transactions))
    return 'Los umbrales del 1099-K deben ser números positivos.';
  if (!range(o.warnAtPercent, TAX_FORMS_LIMITS.warnAtPercent)) return `El aviso debe estar entre ${TAX_FORMS_LIMITS.warnAtPercent[0]} % y 100 %.`;
  if (!range(o.renewalReminderDays, TAX_FORMS_LIMITS.renewalReminderDays))
    return `El recordatorio de renovación debe estar entre ${TAX_FORMS_LIMITS.renewalReminderDays[0]} y ${TAX_FORMS_LIMITS.renewalReminderDays[1]} días.`;
  if (o.stateThresholds != null) {
    if (!Array.isArray(o.stateThresholds) || o.stateThresholds.length > TAX_FORMS_LIMITS.states) return 'Lista de umbrales por estado inválida.';
    const seen = new Set<string>();
    for (const s of o.stateThresholds as any[]) {
      const st = String(s?.state ?? '').trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(st)) return 'Cada estado debe tener su código de 2 letras (por ejemplo, MA).';
      if (seen.has(st)) return `El estado ${st} está repetido.`;
      seen.add(st);
      if (!range(s?.amount, TAX_FORMS_LIMITS.amount) || !range(s?.transactions, TAX_FORMS_LIMITS.transactions))
        return 'Los umbrales del 1099-K deben ser números positivos.';
    }
  }
  return null;
}
