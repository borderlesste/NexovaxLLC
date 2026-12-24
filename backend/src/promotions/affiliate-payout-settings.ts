/**
 * Payout rules for affiliates (Admin → Configuración → Comisiones → Pagos a afiliados).
 *
 * `minimumAmount`: an affiliate is paid once the available commissions reach this amount, in the marketplace
 * currency. What is below it is never lost: it keeps adding up until it gets there. 0 = no minimum.
 * The store minimum is the payout policy (Admin → Configuración → Comisiones → Monto mínimo de retiro).
 */
export interface AffiliatePayoutSettings {
  minimumAmount: number;
}

export const AFFILIATE_PAYOUT_LIMITS = { minimumAmount: [0, 1000] } as const;

export const DEFAULT_AFFILIATE_PAYOUTS: AffiliatePayoutSettings = { minimumAmount: 25 };

export function normalizeAffiliatePayouts(v: unknown): AffiliatePayoutSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<AffiliatePayoutSettings>;
  const [min, max] = AFFILIATE_PAYOUT_LIMITS.minimumAmount;
  const n = o.minimumAmount == null || (o.minimumAmount as unknown) === '' ? NaN : Number(o.minimumAmount);
  return { minimumAmount: Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : DEFAULT_AFFILIATE_PAYOUTS.minimumAmount };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidAffiliatePayouts(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de los pagos a afiliados inválida.';
  const raw = (v as Partial<AffiliatePayoutSettings>).minimumAmount;
  const [min, max] = AFFILIATE_PAYOUT_LIMITS.minimumAmount;
  const n = raw == null || (raw as unknown) === '' ? NaN : Number(raw);
  return !Number.isFinite(n) || n < min || n > max ? `El mínimo para pagar a un afiliado debe estar entre ${min} y ${max}.` : null;
}
