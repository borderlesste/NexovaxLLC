/**
 * Store balance rules an administrator can tune (Admin → Configuración → Comisiones → Saldo de las tiendas).
 *
 * - A store "owes" the marketplace (ledger account SELLER_RECEIVABLE) when a refund, a return label or a
 *   charge arrives after its money was already paid out. With `autoRecoverDebt` on, that debt is taken
 *   from the store's available balance as soon as there is any (new released sales, a credit adjustment).
 * - Manual adjustments (credit / charge) need one of `adjustmentReasons` and a note the store can read;
 *   a single adjustment can't exceed `maxAdjustmentAmount` (marketplace currency).
 */
export interface SellerBalanceSettings {
  autoRecoverDebt: boolean;
  /** Largest single manual adjustment or debt payment, in the marketplace currency. */
  maxAdjustmentAmount: number;
  /** Reasons offered in the adjustment form (the chosen one is shown to the store). */
  adjustmentReasons: string[];
  /** E-mail + in-app notice to the store when its balance is adjusted by the team. */
  notifySellerOnAdjustment: boolean;
}

export const SELLER_BALANCE_LIMITS = { maxAdjustmentAmount: [1, 1_000_000], reasons: 20, reasonLength: 80 } as const;

export const DEFAULT_SELLER_BALANCE: SellerBalanceSettings = {
  autoRecoverDebt: true,
  maxAdjustmentAmount: 5000,
  adjustmentReasons: [
    'Compensación por una incidencia',
    'Corrección de envío',
    'Corrección de comisión',
    'Cargo por incumplimiento de políticas',
    'Otro',
  ],
  notifySellerOnAdjustment: true,
};

export function normalizeSellerBalance(v: unknown): SellerBalanceSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<SellerBalanceSettings>;
  const [min, max] = SELLER_BALANCE_LIMITS.maxAdjustmentAmount;
  const amount = Number(o.maxAdjustmentAmount);
  const reasons = Array.isArray(o.adjustmentReasons)
    ? [...new Set(o.adjustmentReasons.map((r) => String(r ?? '').trim().slice(0, SELLER_BALANCE_LIMITS.reasonLength)).filter(Boolean))].slice(0, SELLER_BALANCE_LIMITS.reasons)
    : [];
  return {
    autoRecoverDebt: o.autoRecoverDebt !== false,
    maxAdjustmentAmount: Number.isFinite(amount) ? Math.min(max, Math.max(min, Math.round(amount * 100) / 100)) : DEFAULT_SELLER_BALANCE.maxAdjustmentAmount,
    adjustmentReasons: reasons.length ? reasons : DEFAULT_SELLER_BALANCE.adjustmentReasons,
    notifySellerOnAdjustment: o.notifySellerOnAdjustment !== false,
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidSellerBalance(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración del saldo de las tiendas inválida.';
  const o = v as Partial<SellerBalanceSettings>;
  if (o.maxAdjustmentAmount != null) {
    const n = Number(o.maxAdjustmentAmount);
    const [min, max] = SELLER_BALANCE_LIMITS.maxAdjustmentAmount;
    if (!Number.isFinite(n) || n < min || n > max) return `El ajuste máximo debe estar entre ${min} y ${max}.`;
  }
  if (o.adjustmentReasons != null) {
    if (!Array.isArray(o.adjustmentReasons) || !o.adjustmentReasons.some((r) => String(r ?? '').trim()))
      return 'Indica al menos un motivo de ajuste.';
    if (o.adjustmentReasons.length > SELLER_BALANCE_LIMITS.reasons) return `Máximo ${SELLER_BALANCE_LIMITS.reasons} motivos.`;
  }
  return null;
}
