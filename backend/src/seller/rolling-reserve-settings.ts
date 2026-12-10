/**
 * Rolling reserve (Admin → Configuración → Comisiones → Reserva de seguridad).
 *
 * When a sale's money becomes available, `percent` % of it stays held for `holdDays` days before the
 * store can withdraw it, to cover refunds, returns and disputes that arrive after the release.
 * With scope NEW it only applies while the store is "new": younger than `newStoreDays` days OR with fewer
 * than `newStoreOrders` released sales. With scope ALL it applies to every store. The team can exempt a
 * store or give it its own % and days (Admin → Vendedores → tienda → Saldo y ajustes).
 */
export type ReserveScope = 'NEW' | 'ALL';

export interface RollingReserveSettings {
  enabled: boolean;
  scope: ReserveScope;
  /** Share of each released sale that is held, in % (0–100). */
  percent: number;
  /** Days each held share waits before it can be withdrawn. */
  holdDays: number;
  /** A store stops being "new" after this many days since it was activated… */
  newStoreDays: number;
  /** …and once it has this many released sales (both conditions must be met). */
  newStoreOrders: number;
}

export const ROLLING_RESERVE_LIMITS = { percent: [0, 50], holdDays: [1, 180], newStoreDays: [0, 730], newStoreOrders: [0, 1000], customHoldDays: [1, 365] } as const;

export const DEFAULT_ROLLING_RESERVE: RollingReserveSettings = {
  enabled: true,
  scope: 'NEW',
  percent: 10,
  holdDays: 30,
  newStoreDays: 90,
  newStoreOrders: 20,
};

const clamp = (v: unknown, [min, max]: readonly [number, number], dflt: number, decimals = 0) => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return dflt;
  const f = 10 ** decimals;
  return Math.min(max, Math.max(min, Math.round(n * f) / f));
};

export function normalizeRollingReserve(v: unknown): RollingReserveSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<RollingReserveSettings>;
  const d = DEFAULT_ROLLING_RESERVE;
  const L = ROLLING_RESERVE_LIMITS;
  return {
    enabled: o.enabled === undefined ? d.enabled : o.enabled === true,
    scope: o.scope === 'ALL' ? 'ALL' : 'NEW',
    percent: clamp(o.percent, L.percent, d.percent, 2),
    holdDays: clamp(o.holdDays, L.holdDays, d.holdDays),
    newStoreDays: clamp(o.newStoreDays, L.newStoreDays, d.newStoreDays),
    newStoreOrders: clamp(o.newStoreOrders, L.newStoreOrders, d.newStoreOrders),
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidRollingReserve(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de la reserva de seguridad inválida.';
  const o = v as Record<string, unknown>;
  const L = ROLLING_RESERVE_LIMITS;
  const check = (k: string, [min, max]: readonly [number, number], msg: string) => {
    if (o[k] == null) return null;
    const n = Number(o[k]);
    return !Number.isFinite(n) || n < min || n > max ? `${msg} debe estar entre ${min} y ${max}.` : null;
  };
  if (o.scope != null && o.scope !== 'NEW' && o.scope !== 'ALL') return 'Indica a qué tiendas se aplica la reserva.';
  return (
    check('percent', L.percent, 'El porcentaje retenido') ??
    check('holdDays', L.holdDays, 'Los días de retención') ??
    check('newStoreDays', L.newStoreDays, 'Los días como tienda nueva') ??
    check('newStoreOrders', L.newStoreOrders, 'Las ventas como tienda nueva')
  );
}
