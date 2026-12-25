/**
 * MonCash (Digicel, Haiti): rules of the payment method and of the payout methods
 * (Admin → Configuración → Pagos → MonCash, setting `payments.moncash`). Everything is off by default.
 * The keys of the merchant account are secrets of the server, never a setting:
 *   MONCASH_CLIENT_ID, MONCASH_CLIENT_SECRET, MONCASH_ENV (sandbox | live).
 */
export const MONCASH_CURRENCY = 'HTG';

export interface MoncashSettings {
  /** Buyers can pay with MonCash (needs the keys, a current rate of the gourde and the merchant commission). */
  enabled: boolean;
  /** Delivery countries where the method is offered (ISO alpha-2). */
  countries: string[];
  /** Largest purchase in gourdes: MonCash accounts cannot hold more than their own limit. */
  maxAmountHtg: number;
  /** Commission of the MonCash merchant contract, booked with every payment. Null until the contract says it. */
  feePercent: number | null;
  /** Payout methods stores, affiliates and Hubs can choose. The team pays them by hand and records the reference. */
  payouts: { moncash: boolean; natcash: boolean };
}

export const MONCASH_LIMITS = { maxAmountHtg: [100, 1_000_000], feePercent: [0, 20], countries: 50 } as const;

export const DEFAULT_MONCASH: MoncashSettings = {
  enabled: false,
  countries: ['HT'],
  maxAmountHtg: 100_000,
  feePercent: null,
  payouts: { moncash: false, natcash: false },
};

const inside = (v: unknown, [min, max]: readonly [number, number]) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isCountries = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= MONCASH_LIMITS.countries && v.every((c) => typeof c === 'string' && /^[A-Z]{2}$/.test(c));

export function normalizeMoncash(v: unknown): MoncashSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<MoncashSettings>;
  const d = DEFAULT_MONCASH;
  const feePercent = inside(o.feePercent, MONCASH_LIMITS.feePercent) ? Math.round(o.feePercent! * 100) / 100 : null;
  return {
    enabled: o.enabled === true && feePercent !== null,
    countries: isCountries(o.countries) ? [...new Set(o.countries)] : d.countries,
    maxAmountHtg: inside(o.maxAmountHtg, MONCASH_LIMITS.maxAmountHtg) ? Math.floor(o.maxAmountHtg!) : d.maxAmountHtg,
    feePercent,
    payouts: { moncash: o.payouts?.moncash === true, natcash: o.payouts?.natcash === true },
  };
}

/** Message for the admin when a value is not acceptable (null = valid). */
export function invalidMoncash(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de MonCash inválida.';
  const o = v as Partial<MoncashSettings>;
  const L = MONCASH_LIMITS;
  if (typeof o.enabled !== 'boolean' || typeof o.payouts?.moncash !== 'boolean' || typeof o.payouts?.natcash !== 'boolean') return 'Configuración de MonCash inválida.';
  if (!isCountries(o.countries)) return 'Elige al menos un país de entrega para MonCash.';
  if (!inside(o.maxAmountHtg, L.maxAmountHtg)) return `El máximo por compra con MonCash debe estar entre ${L.maxAmountHtg[0]} y ${L.maxAmountHtg[1]} gourdes.`;
  if (o.feePercent != null && !inside(o.feePercent, L.feePercent)) return `La comisión de MonCash debe estar entre ${L.feePercent[0]} y ${L.feePercent[1]} %.`;
  if (o.enabled && o.feePercent == null) return 'Escribe la comisión que cobra MonCash antes de activarlo: está en tu contrato.';
  return null;
}

/** Payout methods of Haiti that are open now. */
export const HAITI_WALLETS = ['MONCASH', 'NATCASH'] as const;
export type HaitiWallet = (typeof HAITI_WALLETS)[number];
export const isHaitiWallet = (v: unknown): v is HaitiWallet => (HAITI_WALLETS as readonly unknown[]).includes(v);
export const openHaitiWallets = (s: Pick<MoncashSettings, 'payouts'>): HaitiWallet[] => [...(s.payouts.moncash ? ['MONCASH' as const] : []), ...(s.payouts.natcash ? ['NATCASH' as const] : [])];

/** Haitian phone as MonCash and NatCash know it, 509 + 8 digits («3712 3456», «+509 3712-3456»); null when it is not one. */
export function haitianPhone(v: string | null | undefined): string | null {
  const digits = String(v ?? '').replace(/\D/g, '');
  const local = digits.length === 11 && digits.startsWith('509') ? digits.slice(3) : digits;
  return /^[2-5]\d{7}$/.test(local) ? `509${local}` : null;
}
/** +509 3712 3456 */
export const haitianPhoneText = (v: string) => `+509 ${v.slice(-8, -4)} ${v.slice(-4)}`;

/** Whole gourdes to charge for an amount of the marketplace currency: always rounded up, so the rate never loses money. */
export function gourdesFor(amountMinor: bigint, rate: string | number): bigint {
  const [i, f = ''] = decimal(rate).split('.');
  const scale = 10n ** BigInt(f.length) * 100n;
  const num = amountMinor * BigInt(`${i}${f}`);
  return num <= 0n ? 0n : (num + scale - 1n) / scale;
}
/** A rate as plain decimal text (never 1e-7), with at most 8 decimals like the table that keeps it. */
export const decimal = (v: string | number) => (typeof v === 'number' ? v.toFixed(8) : v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

/** Gourdes of a refund: its share of what was charged. `before` = already refunded, so that all the parts add up to the total. */
export function gourdesOfRefund(p: { baseMinor: bigint; htgMinor: bigint }, refundMinor: bigint, beforeMinor = 0n): bigint {
  if (p.baseMinor <= 0n) return 0n;
  const at = (m: bigint) => {
    const part = m < 0n ? 0n : m > p.baseMinor ? p.baseMinor : m;
    return (p.htgMinor * part * 2n + p.baseMinor) / (p.baseMinor * 2n);
  };
  return at(beforeMinor + refundMinor) - at(beforeMinor);
}
