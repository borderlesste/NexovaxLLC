import { applyRate, Minor, toMinor } from '../common/money';

/**
 * Pickup points («Hubs»): money rules (Admin → Hubs → Ajustes → Dinero de los Hubs, setting `hubs.money`).
 * Buyers can only choose a Hub once the three launch checks are ticked: see `hubLaunchReady`.
 */
export const HUB_LAUNCH_CHECKS = ['processor', 'legal', 'rehearsal'] as const;
export type HubLaunchCheck = (typeof HUB_LAUNCH_CHECKS)[number];

export interface HubMoneySettings {
  /** Part of the package fee that belongs to the Hub; the rest is the marketplace's. Fixed with each purchase. */
  hubSharePercent: number;
  /** Days without claims before the Hub's part of a package can be paid. */
  holdDays: number;
  /** Smallest payment to a Hub (0 = no minimum). A closed Hub is paid whatever is left. */
  minimumPayout: number;
  /** Guarantee built little by little instead of a deposit: part of what the Hub earns stays unpaid until it reaches `guaranteeAmount`. */
  guaranteePercent: number;
  guaranteeAmount: number;
  /** The buyer who does not collect the package gets the products back, but not the fee: the Hub did its part. */
  keepFeeNotCollected: boolean;
  /** What must be confirmed outside the system before a country can be opened. */
  checks: Record<HubLaunchCheck, boolean>;
}

export const HUB_MONEY_LIMITS = { hubSharePercent: [0, 100], holdDays: [0, 90], minimumPayout: [0, 1000], guaranteePercent: [0, 100], guaranteeAmount: [0, 5000] } as const;

export const DEFAULT_HUB_MONEY: HubMoneySettings = {
  hubSharePercent: 80,
  holdDays: 7,
  minimumPayout: 25,
  guaranteePercent: 20,
  guaranteeAmount: 50,
  keepFeeNotCollected: true,
  checks: { processor: false, legal: false, rehearsal: false },
};

type Range = readonly [number, number];
const num = (v: unknown) => (v == null || v === '' ? NaN : Number(v));
const inside = (v: unknown, [min, max]: Range) => Number.isFinite(num(v)) && num(v) >= min && num(v) <= max;
const cents = (v: unknown, r: Range, def: number) => (inside(v, r) ? Math.round(num(v) * 100) / 100 : def);

export function normalizeHubMoney(v: unknown): HubMoneySettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<HubMoneySettings>;
  const d = DEFAULT_HUB_MONEY;
  const L = HUB_MONEY_LIMITS;
  return {
    hubSharePercent: cents(o.hubSharePercent, L.hubSharePercent, d.hubSharePercent),
    holdDays: Math.round(cents(o.holdDays, L.holdDays, d.holdDays)),
    minimumPayout: cents(o.minimumPayout, L.minimumPayout, d.minimumPayout),
    guaranteePercent: cents(o.guaranteePercent, L.guaranteePercent, d.guaranteePercent),
    guaranteeAmount: cents(o.guaranteeAmount, L.guaranteeAmount, d.guaranteeAmount),
    keepFeeNotCollected: typeof o.keepFeeNotCollected === 'boolean' ? o.keepFeeNotCollected : d.keepFeeNotCollected,
    checks: Object.fromEntries(HUB_LAUNCH_CHECKS.map((k) => [k, o.checks?.[k] === true])) as Record<HubLaunchCheck, boolean>,
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidHubMoney(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de los Hubs inválida.';
  const o = v as Partial<HubMoneySettings>;
  const L = HUB_MONEY_LIMITS;
  if (!inside(o.hubSharePercent, L.hubSharePercent)) return `La parte del Hub debe estar entre ${L.hubSharePercent[0]} y ${L.hubSharePercent[1]} %.`;
  if (!inside(o.holdDays, L.holdDays)) return `Los días sin reclamos deben estar entre ${L.holdDays[0]} y ${L.holdDays[1]}.`;
  if (!inside(o.minimumPayout, L.minimumPayout)) return `El pago mínimo a un Hub debe estar entre ${L.minimumPayout[0]} y ${L.minimumPayout[1]}.`;
  if (!inside(o.guaranteePercent, L.guaranteePercent) || !inside(o.guaranteeAmount, L.guaranteeAmount))
    return `La garantía debe estar entre ${L.guaranteePercent[0]} y ${L.guaranteePercent[1]} %, hasta un máximo de ${L.guaranteeAmount[1]}.`;
  return null;
}

/** Everything that depends on people outside the system is confirmed: buyers may be offered a Hub. */
export const hubLaunchReady = (s: HubMoneySettings) => HUB_LAUNCH_CHECKS.every((k) => s.checks[k]);

/** Fee of a package split in exact cents: what is left after the Hub's rounded part goes to the marketplace. */
export function splitHubFee(fee: Minor, sharePercent: number): { hub: Minor; platform: Minor } {
  const hub = applyRate(fee < 0n ? 0n : fee, (sharePercent / 100).toFixed(6));
  return { hub, platform: fee - hub };
}

/** What the buyer accepted about the fee, copied to the package. Older packages do not say it. */
export interface HubFeeAgreement { hubShare?: number; keepIfNotCollected?: boolean }

export interface HubFigures {
  /** Hub's part of packages past the wait and without claims. */
  matured: Minor;
  /** Already paid to the Hub or used to pay what it owed. */
  used: Minor;
  /** What the Hub owes the marketplace. */
  debt: Minor;
}

/** What can be paid now. The guarantee is released when the Hub closes. */
export function hubBalance(f: HubFigures, s: HubMoneySettings, closed: boolean) {
  const balance = f.matured > f.used ? f.matured - f.used : 0n;
  const goal = applyRate(f.matured, (s.guaranteePercent / 100).toFixed(6));
  const cap = toMinor(s.guaranteeAmount);
  const target = closed ? 0n : goal < cap ? goal : cap;
  const free = balance > f.debt ? balance - f.debt : 0n;
  const guarantee = free < target ? free : target;
  const payable = free - guarantee;
  const minimum = closed ? 0n : toMinor(s.minimumPayout);
  return { balance, guarantee, payable, minimum, canPay: payable > 0n && payable >= minimum };
}

/** Who answers for the value of a package that did not reach the buyer. */
export const HUB_LIABLE = ['STORE', 'HUB', 'PLATFORM'] as const;
export type HubLiable = (typeof HUB_LIABLE)[number];

/**
 * Default way out of a package that ended without delivery. Until the Hub receives the box the store answers for it;
 * from then on, the Hub. A package nobody collected goes back to the store, so nobody owes anything.
 */
export function hubRefundDefaults(k: { status: string; received: boolean; damaged: boolean; expired: boolean; keepAgreed: boolean }) {
  const liable: HubLiable = k.status === 'LOST' && k.received ? 'HUB' : 'STORE';
  return { liable, refundFee: k.status !== 'RETURNED' || !k.expired || k.damaged || !k.keepAgreed, restock: k.status === 'RETURNED' && !k.damaged };
}
/** The fee can only be kept from a buyer who was told so and had the package waiting. */
export const mustRefundFee = (k: { status: string; keepAgreed: boolean; liable: HubLiable }) => k.status !== 'RETURNED' || !k.keepAgreed || k.liable !== 'STORE';

export const HUB_MOVEMENTS = ['PAYOUT', 'LOSS', 'CHARGE', 'OFFSET', 'DEBT_PAYMENT', 'DEBT_WAIVER'] as const;
export type HubMovement = (typeof HUB_MOVEMENTS)[number];
export const HUB_MONEY_TABLES = ['nx_hub_earnings', 'nx_hub_movements', 'nx_hub_refunds'];
/** Owner of the Hub's accounts in the ledger. */
export const hubLedgerOwner = (hubId: string) => `HUB:${hubId}`;
