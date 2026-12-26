import type { PoolClient } from 'pg';
import type { DbService } from '../db/db.service';

/**
 * The addresses of a store: each one is a ship-from address with its own stock location (inventory_locations row).
 * The main one is the default ship-from address and has the lowest fulfillment priority. Admin → Configuración →
 * Envíos → «Varias direcciones por tienda» lets stores add more; addresses that already exist keep working when it is off.
 */
export interface StoreLocationsSettings {
  /** Stores may add more addresses. */
  enabled: boolean;
  /** Addresses a store may have, the main one included. */
  maxPerStore: number;
}

export const DEFAULT_STORE_LOCATIONS: StoreLocationsSettings = { enabled: false, maxPerStore: 5 };
export const STORE_LOCATIONS_LIMITS = [2, 50] as const;

/** Priority of the main address; every other one starts at OTHER_PRIORITY. */
export const MAIN_PRIORITY = 10;
export const OTHER_PRIORITY = 100;

const validMax = (v: unknown) => Number.isInteger(v) && (v as number) >= STORE_LOCATIONS_LIMITS[0] && (v as number) <= STORE_LOCATIONS_LIMITS[1];

export function normalizeStoreLocations(v: any): StoreLocationsSettings {
  return { enabled: v?.enabled === true, maxPerStore: validMax(v?.maxPerStore) ? v.maxPerStore : DEFAULT_STORE_LOCATIONS.maxPerStore };
}

/** Message of the first problem of the setting an administrator is saving, or null. */
export function storeLocationsProblem(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.enabled !== 'boolean') return 'Varias direcciones por tienda: configuración inválida.';
  if (!validMax(v.maxPerStore)) return 'Varias direcciones por tienda: el máximo debe ser un número entero entre 2 y 50.';
  return null;
}

/** Units of a variant that can be sold from one location. */
export interface LocationStock {
  variantId: string;
  locationId: string;
  /** Country of the address the units leave from. */
  country: string | null;
  /** fulfillment_priority: lower goes first. */
  priority: number;
  available: number;
}

/**
 * Order in which the locations of ONE store are used for its lines of a cart, so that they leave from as few places as
 * possible and, when there is a choice, from the buyer's country:
 *   1. one location of the buyer's country that has everything;
 *   2. the locations of the buyer's country, when together they have everything;
 *   3. one location of any country that has everything;
 *   4. the buyer's country first, then the rest.
 * The store's own order (main address first) decides every tie. Quote and order use this same function: they must agree.
 */
export function locationOrder(lines: readonly { variantId: string; qty: number }[], stock: readonly LocationStock[], destination?: string | null): string[] {
  const need = new Map<string, number>();
  for (const l of lines) need.set(l.variantId, (need.get(l.variantId) ?? 0) + Number(l.qty));
  const places = new Map<string, { id: string; home: boolean; priority: number; has: Map<string, number> }>();
  for (const s of stock) {
    if (!need.has(s.variantId) || s.available <= 0) continue;
    if (!places.has(s.locationId)) places.set(s.locationId, { id: s.locationId, home: !!destination && s.country === destination, priority: s.priority, has: new Map() });
    places.get(s.locationId)!.has.set(s.variantId, s.available);
  }
  const all = [...places.values()].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1));
  const covers = (list: typeof all) => [...need].every(([v, qty]) => list.reduce((sum, p) => sum + (p.has.get(v) ?? 0), 0) >= qty);
  const home = all.filter((p) => p.home);
  const byCountry = [...home, ...all.filter((p) => !p.home)];
  const first = home.find((p) => covers([p])) ?? (home.length && covers(home) ? home[0] : all.find((p) => covers([p])));
  return (first ? [first, ...byCountry.filter((p) => p !== first)] : byCountry).map((p) => p.id);
}

/** Where the units of each line of ONE store leave from (see locationOrder). `missing` > 0: there isn't enough stock. */
export function allocateStock<L, S extends LocationStock>(lines: readonly { variantId: string; qty: number; line: L }[], stock: readonly S[], destination?: string | null) {
  const order = locationOrder(lines, stock, destination);
  const left = new Map(stock.map((s) => [s, s.available] as const));
  return lines.map(({ variantId, qty, line }) => {
    const taken: { from: S; qty: number }[] = [];
    let need = Number(qty);
    for (const id of order) {
      if (need <= 0) break;
      const from = stock.find((s) => s.locationId === id && s.variantId === variantId);
      const take = from ? Math.min(need, left.get(from)!) : 0;
      if (!from || take <= 0) continue;
      left.set(from, left.get(from)! - take);
      taken.push({ from, qty: take });
      need -= take;
    }
    return { line, taken, missing: need };
  });
}

/**
 * Address a returned parcel goes to: the one its products left from while the store keeps it, otherwise the main one.
 * `rr` is the alias of a return_requests row.
 */
export const RETURN_ADDRESS_SQL = (rr: string) =>
  `select a.* from public.seller_ship_from_addresses a where a.seller_id = ${rr}.seller_id and a.status = 'ACTIVE'
    order by (a.id = (select g.ship_from_address_id from public.return_items ri
                        join public.order_shipping_group_items gi on gi.order_item_id = ri.order_item_id
                        join public.order_shipping_groups g on g.id = gi.order_shipping_group_id
                       where ri.return_request_id = ${rr}.id order by gi.quantity desc, g.created_at limit 1)) desc nulls last,
             a.is_default desc, a.created_at limit 1`;

/**
 * Stock row that receives units coming back from a cancelled or returned order: the location given while it is open,
 * otherwise the store's main one (the row is created if the variant never had stock there). Locks it.
 */
export async function restockRow(db: DbService, c: PoolClient, sellerId: string, variantId: string, locationId: string | null): Promise<{ id: string; on_hand: number } | null> {
  // Shared lock: nobody closes an address while units are going back to it.
  const open = await db.many<{ id: string; priority: number }>(
    `select id, fulfillment_priority as priority from public.inventory_locations where seller_id = $1 and status = 'ACTIVE' order by id for share`, [sellerId], c);
  const target = open.find((l) => l.id === locationId) ?? [...open].sort((a, b) => a.priority - b.priority)[0];
  if (target)
    await db.exec(
      `insert into public.inventory_items (seller_id, variant_id, location_id, on_hand, reserved, low_stock_threshold)
       select $1, $2, $3, 0, 0, coalesce((select max(low_stock_threshold) from public.inventory_items where variant_id = $2), 5)
        where not exists (select 1 from public.inventory_items where variant_id = $2 and location_id = $3)
       on conflict (variant_id, location_id) do nothing`,
      [sellerId, variantId, target.id], c);
  return db.one(
    `select id, on_hand::int as on_hand from public.inventory_items where variant_id = $1 and seller_id = $2
      order by (location_id = $3) desc nulls last, on_hand desc, created_at limit 1 for update`,
    [variantId, sellerId, target?.id ?? locationId], c);
}

/**
 * What goes back to each location of a cancelled order. Rows: one per order item and shipping group it left in, with the
 * units of that group (`part`). Never more than the units of the order item: more would be phantom stock.
 */
export function restockParts(rows: readonly { id: string; variant_id: string; seller_id: string; qty: number; part: number | null; location: string | null }[]) {
  const out: { variant_id: string; seller_id: string; location: string | null; qty: number }[] = [];
  for (const id of new Set(rows.map((r) => r.id))) {
    const parts = rows.filter((r) => r.id === id);
    let left = parts[0].qty;
    const first = out.length;
    for (const p of parts) {
      const qty = Math.min(left, p.part ?? left);
      if (qty <= 0) continue;
      const same = out.slice(first).find((o) => o.location === p.location);
      if (same) same.qty += qty;
      else out.push({ variant_id: p.variant_id, seller_id: p.seller_id, location: p.location, qty });
      left -= qty;
    }
    if (left > 0 && out.length > first) out[first].qty += left;
  }
  return out;
}
