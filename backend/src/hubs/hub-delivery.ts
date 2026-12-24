import { randomInt } from 'node:crypto';
import { applyRate, fromMinor, Minor, toMinor } from '../common/money';
import type { HoursRange } from '../messaging/seller-replies.service';
import { HUB_COUNTRIES, HubCountry } from './hub-program';

/**
 * Pickup points («Hubs»): rules of the package (Admin → Hubs → Ajustes, setting `hubs.delivery`).
 * With no country in `countries` no Hub is offered at checkout and nothing about it is shown.
 */

/** Carrier and service stored on orders and shipments that go through a Hub (never PICKUP: that is the store's own counter). */
export const HUB_CARRIER = 'HUB';
export const HUB_SERVICE = 'NX_HUB';
export const HUB_OPTION_PREFIX = 'HUB:';
export const hubOptionCode = (hubId: string) => `${HUB_OPTION_PREFIX}${hubId}`;
export const isHubOption = (code: string | null | undefined): code is string => !!code && code.startsWith(HUB_OPTION_PREFIX);

/** Where the Hub's days start and end. */
export const HUB_TIMEZONE: Record<string, string> = { DO: 'America/Santo_Domingo', HT: 'America/Port-au-Prince' };

export const HUB_SIZES = ['S', 'M', 'L'] as const;
export type HubSize = (typeof HUB_SIZES)[number];
export interface HubFeeTerms { percent: number; min: number; max: number }

export interface HubDeliverySettings {
  /** Countries where buyers can choose a Hub (empty = off). Address, store and Hub must all be in the same one. */
  countries: HubCountry[];
  /** Countries getting ready: their stores can already say which products fit in a box; buyers see nothing. */
  prepareCountries: HubCountry[];
  /** Hubs of the pilot (ids). A country with any of its Hubs here offers only those; the rest wait. */
  pilotHubs: string[];
  /** Purchases collected at a Hub are only paid by card: refunds go back the same way, without anybody's bank data. */
  cardOnly: boolean;
  /** Fee the buyer pays per package: percentage of the store's products after the coupon, between a minimum and a maximum. */
  sizes: Record<HubSize, HubFeeTerms>;
  /** Units that fit in one package of the declared size; with more, the package counts as the next size. */
  unitsPerSize: number;
  /** Wrong codes before the package is locked. */
  codeAttempts: number;
  /** Days the package waits at the Hub before going back to the store. */
  storageDays: number;
  /** Days before that deadline when the buyer is reminded (0 = no reminder). */
  reminderDays: number;
  /** Days a package may take to reach the Hub before the team is warned. */
  transitDays: number;
  /** Days the photos of the box are kept after the package ends. */
  photoDays: number;
}

export const HUB_DELIVERY_LIMITS = {
  percent: [0, 50], amount: [0, 1000], unitsPerSize: [1, 50], codeAttempts: [1, 5], storageDays: [1, 30], reminderDays: [0, 15], transitDays: [1, 30], photoDays: [7, 365],
} as const;

export const DEFAULT_HUB_DELIVERY: HubDeliverySettings = {
  countries: [],
  prepareCountries: [],
  pilotHubs: [],
  cardOnly: true,
  sizes: { S: { percent: 5, min: 1.5, max: 5 }, M: { percent: 8, min: 3, max: 12 }, L: { percent: 12, min: 6, max: 25 } },
  unitsPerSize: 4,
  codeAttempts: 3,
  storageDays: 7,
  reminderDays: 2,
  transitDays: 5,
  photoDays: 90,
};

export const MAX_PILOT_HUBS = 50;
/** Countries whose stores can prepare their products. */
export const hubStoreCountries = (s: Pick<HubDeliverySettings, 'countries' | 'prepareCountries'>) => HUB_COUNTRIES.filter((c) => s.countries.includes(c) || s.prepareCountries.includes(c));

type Range = readonly [number, number];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isCountries = (v: unknown): v is HubCountry[] => Array.isArray(v) && v.every((c) => (HUB_COUNTRIES as readonly string[]).includes(c));
const isPilot = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_PILOT_HUBS && v.every((id) => typeof id === 'string' && UUID.test(id));
const num = (v: unknown) => (v == null || v === '' ? NaN : Number(v));
const inside = (v: unknown, [min, max]: Range) => Number.isFinite(num(v)) && num(v) >= min && num(v) <= max;
const cents = (v: unknown, r: Range, def: number) => (inside(v, r) ? Math.round(num(v) * 100) / 100 : def);
const whole = (v: unknown, r: Range, def: number) => (inside(v, r) ? Math.round(num(v)) : def);

/** `open`: the launch checks of the Hubs' money are complete (hubLaunchReady). Without them no country counts, whatever was saved. */
export function normalizeHubDelivery(v: unknown, open = false): HubDeliverySettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<HubDeliverySettings>;
  const d = DEFAULT_HUB_DELIVERY;
  const L = HUB_DELIVERY_LIMITS;
  const storageDays = whole(o.storageDays, L.storageDays, d.storageDays);
  return {
    countries: open && Array.isArray(o.countries) ? HUB_COUNTRIES.filter((c) => (o.countries as string[]).includes(c)) : [],
    prepareCountries: Array.isArray(o.prepareCountries) ? HUB_COUNTRIES.filter((c) => (o.prepareCountries as string[]).includes(c)) : [],
    pilotHubs: isPilot(o.pilotHubs) ? [...new Set(o.pilotHubs)] : [],
    cardOnly: typeof o.cardOnly === 'boolean' ? o.cardOnly : d.cardOnly,
    sizes: Object.fromEntries(HUB_SIZES.map((s) => {
      const t = (o.sizes?.[s] ?? {}) as Partial<HubFeeTerms>;
      const min = cents(t.min, L.amount, d.sizes[s].min);
      return [s, { percent: cents(t.percent, L.percent, d.sizes[s].percent), min, max: Math.max(min, cents(t.max, L.amount, d.sizes[s].max)) }];
    })) as Record<HubSize, HubFeeTerms>,
    unitsPerSize: whole(o.unitsPerSize, L.unitsPerSize, d.unitsPerSize),
    codeAttempts: whole(o.codeAttempts, L.codeAttempts, d.codeAttempts),
    storageDays,
    reminderDays: Math.min(storageDays - 1, whole(o.reminderDays, L.reminderDays, d.reminderDays)),
    transitDays: whole(o.transitDays, L.transitDays, d.transitDays),
    photoDays: whole(o.photoDays, L.photoDays, d.photoDays),
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidHubDelivery(v: unknown, open = false): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de los Hubs inválida.';
  const o = v as Partial<HubDeliverySettings>;
  const L = HUB_DELIVERY_LIMITS;
  if (!isCountries(o.countries) || (o.prepareCountries != null && !isCountries(o.prepareCountries))) return 'Los Hubs solo pueden abrirse en República Dominicana y Haití.';
  if (o.pilotHubs != null && !isPilot(o.pilotHubs)) return `Elige como máximo ${MAX_PILOT_HUBS} Hubs para el piloto.`;
  if (o.countries.length && !open) return 'Todavía no se puede abrir un país: completa primero las comprobaciones en Dinero de los Hubs.';
  for (const s of HUB_SIZES) {
    const t = o.sizes?.[s];
    if (!t || !inside(t.percent, L.percent)) return `El porcentaje de la tarifa debe estar entre ${L.percent[0]} y ${L.percent[1]}.`;
    if (!inside(t.min, L.amount) || !inside(t.max, L.amount) || num(t.min) > num(t.max)) return `El mínimo y el máximo de la tarifa deben estar entre ${L.amount[0]} y ${L.amount[1]}, y el máximo no puede ser menor que el mínimo.`;
  }
  if (!inside(o.unitsPerSize, L.unitsPerSize)) return `Las unidades por paquete deben estar entre ${L.unitsPerSize[0]} y ${L.unitsPerSize[1]}.`;
  if (!inside(o.codeAttempts, L.codeAttempts)) return `Los intentos del código deben estar entre ${L.codeAttempts[0]} y ${L.codeAttempts[1]}.`;
  if (!inside(o.storageDays, L.storageDays)) return `Los días de espera en el Hub deben estar entre ${L.storageDays[0]} y ${L.storageDays[1]}.`;
  if (!inside(o.reminderDays, L.reminderDays) || num(o.reminderDays) >= num(o.storageDays)) return 'El recordatorio debe salir antes de que termine el plazo de espera.';
  if (!inside(o.transitDays, L.transitDays)) return `Los días para llegar al Hub deben estar entre ${L.transitDays[0]} y ${L.transitDays[1]}.`;
  if (!inside(o.photoDays, L.photoDays)) return `Las fotos deben guardarse entre ${L.photoDays[0]} y ${L.photoDays[1]} días.`;
  return null;
}

/** Size of the package with all of a store's products: the largest one, one step up each time the units outgrow a box (null = too much for a Hub). */
export function packageSize(lines: { size: HubSize | null | undefined; quantity: number }[], unitsPerSize: number): HubSize | null {
  if (!lines.length || lines.some((l) => !l.size)) return null;
  let level = Math.max(...lines.map((l) => HUB_SIZES.indexOf(l.size!)));
  let units = lines.reduce((n, l) => n + l.quantity, 0);
  const per = Math.max(1, unitsPerSize);
  // One unit per box: any second unit is one step more.
  for (; units > per; units = per === 1 ? units - 1 : Math.ceil(units / per)) level++;
  return HUB_SIZES[level] ?? null;
}

/** Fee of one package: exact cents, percentage of what the products cost after the coupon. */
export function hubFee(value: Minor, terms: HubFeeTerms): Minor {
  const fee = applyRate(value < 0n ? 0n : value, (terms.percent / 100).toFixed(6));
  const min = toMinor(terms.min);
  const max = toMinor(terms.max);
  return fee < min ? min : fee > max ? max : fee;
}
export const hubFeeText = (value: Minor, terms: HubFeeTerms) => fromMinor(hubFee(value, terms));

// ------------------------------------------------------------------ codes
/** No 0/O, 1/I/L, 2/Z or 5/S pairs: people read these codes from a box and over the phone. */
const BOX_ALPHABET = '23456789ABCDEFGHJKMNPQRTUVWXY';
const checkChar = (six: string) => BOX_ALPHABET[[...six].reduce((sum, ch, i) => sum + (i + 1) * BOX_ALPHABET.indexOf(ch), 0) % BOX_ALPHABET.length];

export function newBoxCode(): string {
  const six = Array.from({ length: 6 }, () => BOX_ALPHABET[randomInt(BOX_ALPHABET.length)]).join('');
  return six + checkChar(six);
}
/** As people type it: spaces, dashes, lower case, S for 5 and Z for 2. */
export const cleanBoxCode = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/S/g, '5').replace(/Z/g, '2');
/** A single wrong character, or two of the first six swapped, never passes (weighted sum over a prime). */
export const validBoxCode = (code: string) => code.length === 7 && [...code].every((ch) => BOX_ALPHABET.includes(ch)) && checkChar(code.slice(0, 6)) === code[6];
export const boxCodeText = (code: string) => `${code.slice(0, 3)}-${code.slice(3)}`;
export const newDeliveryCode = () => String(randomInt(1_000_000)).padStart(6, '0');

// ------------------------------------------------------------------ package
export const HUB_PACKAGE_STATUSES = ['CREATED', 'SENT', 'AT_HUB', 'DELIVERED', 'TO_RETURN', 'RETURNED', 'CANCELLED', 'LOST'] as const;
export type HubPackageStatus = (typeof HUB_PACKAGE_STATUSES)[number];
/** Counted against the Hub's capacity and guarantee, and the reason a Hub can't be closed. */
export const HUB_PACKAGE_OPEN: HubPackageStatus[] = ['CREATED', 'SENT', 'AT_HUB', 'TO_RETURN'];

/** The Hub's place as the buyer accepted it: the order keeps it even if the Hub changes later. */
export interface HubSnapshot {
  name: string;
  countryCode: string;
  region: string | null;
  city: string;
  sector: string;
  addressLine: string;
  reference: string | null;
  phone: string;
  contactName: string;
  hours: HoursRange[];
}
export const hubSnapshot = (h: any): HubSnapshot => ({
  name: h.name, countryCode: h.country_code, region: h.region ?? null, city: h.city, sector: h.sector, addressLine: h.address_line, reference: h.reference ?? null,
  phone: h.phone, contactName: h.contact_name, hours: h.hours as HoursRange[],
});

/** What the buyer sees of a Hub before paying (its phone comes with the order). */
export interface HubOffer {
  id: string;
  name: string;
  countryCode: string;
  region: string | null;
  city: string;
  sector: string;
  addressLine: string;
  reference: string | null;
  hours: HoursRange[];
  size: HubSize;
  storageDays: number;
  /** The fee is not refunded when the buyer does not collect the package in time. */
  feeKept: boolean;
}

/** Hub `h` takes part: with Hubs of its country in the pilot list (`$pilot`), only those do. */
export const HUB_TAKES_PART = (h: string, pilot: string) => `(${h}.id = any(${pilot}::uuid[]) or not exists (select 1 from public.nx_hubs pilot where pilot.id = any(${pilot}::uuid[]) and pilot.country_code = ${h}.country_code))`;

export const HUB_DELIVERY_TABLES = ['nx_product_hub_size', 'nx_hub_checkout_choices', 'nx_hub_packages', 'nx_hub_package_files', 'nx_hub_package_events'];

const plain = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Hubs of the buyer's city first, then the ones of the region, then the rest; by name inside each. */
export function sortByDistance<T extends { city: string; region: string | null; name: string }>(hubs: T[], to: { city?: string | null; region?: string | null }): T[] {
  const rank = (h: T) => (plain(h.city) === plain(to.city) ? 0 : plain(h.region) && plain(h.region) === plain(to.region) ? 1 : 2);
  return [...hubs].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
