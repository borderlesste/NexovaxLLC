/**
 * Per-store platform commission («comisión propia de la tienda», e.g. a founding-seller rate).
 *
 * It is one PLATFORM_COMMISSION rule group scoped to the seller. Checkout already resolves the most specific
 * rule first (SELLER beats GLOBAL), and get_business_rule_candidates skips a version once its effective_to has
 * passed, so the store falls back to the global commission by itself when the end date arrives: no job needed.
 */
import { badRequest } from '../common/errors';

export const SELLER_COMMISSION_MIN = 0;
export const SELLER_COMMISSION_MAX = 0.5;
/** Longest end date an admin can set, in days from now. */
export const SELLER_COMMISSION_MAX_DAYS = 5 * 366;

/** Stable, valid rule group code (^[A-Z0-9]+([._-][A-Z0-9]+)*$) for the store's own commission group. */
export const sellerCommissionGroupCode = (sellerId: string) => `NX-SELLER-COMMISSION-${sellerId.replace(/-/g, '').toUpperCase()}`;

export type SellerCommissionInput = { rate: number; until?: string | null; note?: string | null };

/** Validates the admin's input; returns the rate (fraction), the end instant (or null) and the trimmed note. */
export function parseSellerCommission(i: SellerCommissionInput, now = new Date()) {
  const rate = Number(i.rate);
  if (!Number.isFinite(rate) || rate < SELLER_COMMISSION_MIN || rate > SELLER_COMMISSION_MAX)
    throw badRequest('COMMISSION_INVALID', 'La comisión debe estar entre 0 % y 50 %.');
  let until: Date | null = null;
  if (i.until) {
    until = new Date(i.until);
    const max = now.getTime() + SELLER_COMMISSION_MAX_DAYS * 86_400_000;
    if (Number.isNaN(until.getTime()) || until.getTime() <= now.getTime() || until.getTime() > max)
      throw badRequest('COMMISSION_UNTIL_INVALID', 'Elige una fecha de fin futura, de hasta 5 años.');
  }
  const note = i.note?.trim() ? i.note.trim().slice(0, 120) : null;
  return { rate: Number(rate.toFixed(4)), until, note };
}

export type SellerCommissionVersion = { id: string; rate: string; status: string; effective_from: Date | string; effective_to: Date | string | null; notes: string | null; by?: string | null };

/** State of one version as the admin should read it, from its dates (an ended version can still say ACTIVE in the table). */
export function versionState(v: SellerCommissionVersion, now = new Date()): 'CURRENT' | 'SCHEDULED' | 'ENDED' | 'REPLACED' {
  const from = new Date(v.effective_from).getTime();
  const to = v.effective_to ? new Date(v.effective_to).getTime() : null;
  if (v.status === 'SUPERSEDED') return 'REPLACED';
  if (from > now.getTime()) return 'SCHEDULED';
  if (to != null && to <= now.getTime()) return 'ENDED';
  return 'CURRENT';
}

export function describeSellerCommission(versions: SellerCommissionVersion[], globalRate: number | null, now = new Date()) {
  const history = versions.map((v) => ({
    id: v.id,
    rate: Number(v.rate),
    from: v.effective_from,
    until: v.effective_to,
    note: v.notes,
    by: v.by ?? null,
    state: versionState(v, now),
  }));
  const current = history.find((h) => h.state === 'CURRENT') ?? null;
  return {
    globalRate,
    /** Rate this store pays today. */
    effectiveRate: current ? current.rate : globalRate,
    current: current ? { rate: current.rate, from: current.from, until: current.until, note: current.note } : null,
    history,
  };
}
