/**
 * Store pickup: the buyer collects the order at the store's address (shipping option PICKUP).
 * The method exists while it has a rate in Admin → Configuración → Envíos; each store turns it on or off for itself.
 */
export const STORE_PICKUP = 'PICKUP';
/** Shipping option of one address of the store, when the buyer chooses where to collect: PICKUP:<location id>. */
const POINT_PREFIX = `${STORE_PICKUP}:`;
export const pickupPointCode = (locationId: string) => `${POINT_PREFIX}${locationId}`;
export const isPickupPoint = (code: string | null | undefined): code is string => !!code && code.startsWith(POINT_PREFIX);
export const pickupPointLocation = (code: string | null | undefined) => (isPickupPoint(code) ? code.slice(POINT_PREFIX.length) : null);

/** Admin → Configuración → Envíos → Retiro en tienda (setting shipping.pickup). */
export interface StorePickupSettings {
  /** Days the buyer has to collect the order once the store says it is ready. */
  collectDays: number;
  /** Reminder this many days before the deadline (0 = none). */
  reminderDays: number;
  /** Days added each time the store gives more time. */
  extendDays: number;
  /** How many times the store may give more time (0 = never). */
  maxExtensions: number;
  /** New stores start with pickup on. */
  newStoresEnabled: boolean;
  /** The buyer chooses at which address of the store to collect, and sees the distance. Off: the system picks it. */
  chooseLocation: boolean;
}

export const DEFAULT_STORE_PICKUP: StorePickupSettings = { collectDays: 7, reminderDays: 2, extendDays: 7, maxExtensions: 2, newStoresEnabled: true, chooseLocation: false };
export const STORE_PICKUP_LIMITS = { collectDays: [1, 60], reminderDays: [0, 30], extendDays: [1, 60], maxExtensions: [0, 10] } as const;

const within = (v: unknown, [lo, hi]: readonly [number, number]) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export function normalizeStorePickup(v: any): StorePickupSettings {
  const d = DEFAULT_STORE_PICKUP;
  const n = (k: keyof typeof STORE_PICKUP_LIMITS) => (within(v?.[k], STORE_PICKUP_LIMITS[k]) ? (v[k] as number) : d[k]);
  const collectDays = n('collectDays');
  return {
    collectDays, reminderDays: Math.min(n('reminderDays'), collectDays - 1), extendDays: n('extendDays'), maxExtensions: n('maxExtensions'),
    newStoresEnabled: typeof v?.newStoresEnabled === 'boolean' ? v.newStoresEnabled : d.newStoresEnabled,
    chooseLocation: v?.chooseLocation === true,
  };
}

/** Message of the first problem of the setting an administrator is saving, or null. */
export function storePickupProblem(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Retiro en tienda: configuración inválida.';
  const L = STORE_PICKUP_LIMITS;
  if (!within(v.collectDays, L.collectDays)) return 'Retiro en tienda: el plazo para recoger debe ser un número entero entre 1 y 60 días.';
  if (!within(v.reminderDays, L.reminderDays) || v.reminderDays >= v.collectDays) return 'Retiro en tienda: el recordatorio debe ser menor que el plazo para recoger (0 = sin recordatorio).';
  if (!within(v.extendDays, L.extendDays)) return 'Retiro en tienda: el tiempo extra debe ser un número entero entre 1 y 60 días.';
  if (!within(v.maxExtensions, L.maxExtensions)) return 'Retiro en tienda: las veces que la tienda puede dar más tiempo deben estar entre 0 y 10.';
  if (typeof v.newStoresEnabled !== 'boolean' || (v.chooseLocation !== undefined && typeof v.chooseLocation !== 'boolean')) return 'Retiro en tienda: configuración inválida.';
  return null;
}

/** A shipment left ready at the store that nobody has collected yet. */
export const WAITING_PICKUP_SQL = (sh: string) =>
  `(${sh}.actual_carrier_code is not distinct from 'PICKUP' and ${sh}.shipped_at is not null and ${sh}.picked_up_at is null and ${sh}.status not in ('DELIVERED','RETURNED','LOST','CANCELLED'))`;

/** How a location (inventory_locations row) offers pickup; readable before migration 20261226200000 too. */
export const LOCATION_PICKUP_SQL = (il: string) => `coalesce((to_jsonb(${il})->>'pickup_enabled')::boolean, true)`;

/** Whether the store hands orders over at this address (seller_ship_from_addresses row): every active location there allows it. */
export const ADDRESS_PICKUP_SQL = (a: string) =>
  `coalesce((select bool_and(${LOCATION_PICKUP_SQL('pl')}) from public.inventory_locations pl where pl.ship_from_address_id = ${a}.id and pl.status = 'ACTIVE'), true)`;
