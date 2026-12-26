import { Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { RequestUser } from '../auth/auth';
import { badRequest, conflict, notFound } from '../common/errors';
import { normalizeAddress, resolveCityId } from '../common/geo';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MAIN_PRIORITY, OTHER_PRIORITY } from '../shipping/store-locations';
import { LOCATION_PICKUP_SQL, STORE_PICKUP, WAITING_PICKUP_SQL } from '../shipping/store-pickup';
import { SellerService, ShipFromInput } from './seller.service';

export interface LocationInput extends ShipFromInput {
  label: string;
  pickupEnabled: boolean;
  pickupHours?: string;
  pickupInstructions?: string;
}

/** Orders the store still has to hand over from a location: not shipped yet, or waiting for the buyer to collect them. */
const PENDING_SQL = (location: string) => `(select count(distinct so.id)::int from public.order_shipping_groups g join public.seller_orders so on so.id = g.seller_order_id
    where g.inventory_location_id = ${location} and so.lifecycle_status not in ('CANCELLED','CLOSED')
      and (so.fulfillment_status in ('UNFULFILLED','FULFILLED','PARTIALLY_FULFILLED')
           or exists (select 1 from public.shipments sh where sh.order_shipping_group_id = g.id and ${WAITING_PICKUP_SQL('sh')})))`;

/**
 * The addresses of a store (Vendedor → Configuración → «Direcciones de la tienda»). Each one is a ship-from address with
 * its own stock location, always created, edited and closed together. Rules in shipping/store-locations.ts.
 */
@Injectable()
export class SellerLocationsService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly seller: SellerService,
  ) {}

  /** `full`: with street, contact and phone, only for members who can change the store's settings. */
  async list(sellerId: string, full: boolean) {
    const [all, rows] = await Promise.all([
      this.settings.all(),
      this.db.many(
        `select il.id, coalesce(a.label, il.name) as label, a.is_default, a.contact_name, a.line1, a.line2, a.city, a.region, a.postal_code, a.country_code, a.phone,
                ${LOCATION_PICKUP_SQL('il')} as pickup_enabled, to_jsonb(il)->>'pickup_hours' as pickup_hours, to_jsonb(il)->>'pickup_instructions' as pickup_instructions,
                st.on_hand, st.reserved, st.skus, ${PENDING_SQL('il.id')} as pending
           from public.inventory_locations il join public.seller_ship_from_addresses a on a.id = il.ship_from_address_id and a.status = 'ACTIVE'
           left join lateral (select coalesce(sum(ii.on_hand),0)::int as on_hand, coalesce(sum(ii.reserved),0)::int as reserved, count(*) filter (where ii.on_hand > 0)::int as skus
                                from public.inventory_items ii where ii.location_id = il.id) st on true
          where il.seller_id = $1 and il.status = 'ACTIVE' order by a.is_default desc, il.fulfillment_priority, a.created_at, il.id`,
        [sellerId],
      ),
    ]);
    const { enabled, maxPerStore } = all['shipping.locations'];
    const { collectDays, reminderDays, extendDays, maxExtensions, chooseLocation } = all['shipping.pickup'];
    return {
      /** Stores may add addresses (Admin → Configuración → Envíos). Those they already have keep working when it is off. */
      enabled,
      max: maxPerStore,
      canAdd: enabled && rows.length < maxPerStore,
      /** The marketplace offers store pickup (it has a rate). */
      pickupOffered: (all['shipping.rates'] ?? []).some((r) => r.code === STORE_PICKUP),
      /** Buyers choose at which address they collect. */
      buyerChooses: chooseLocation === true,
      terms: { collectDays, reminderDays, extendDays, maxExtensions },
      locations: rows.map((r: any) => ({
        id: r.id,
        label: r.label,
        main: !!r.is_default,
        city: r.city,
        region: r.region,
        countryCode: r.country_code,
        ...(full ? { contactName: r.contact_name, line1: r.line1, line2: r.line2, postalCode: r.postal_code, phone: r.phone } : {}),
        pickup: { enabled: r.pickup_enabled !== false, hours: r.pickup_hours ?? '', instructions: r.pickup_instructions ?? '' },
        units: r.on_hand,
        reserved: r.reserved,
        skus: r.skus,
        /** Orders to hand over from here. */
        pending: r.pending,
      })),
    };
  }

  /** One change of a store's addresses at a time: the limit, the names and the main one are checked against the rest. */
  private lock(c: PoolClient, sellerId: string) {
    return this.db.one(`select pg_advisory_xact_lock(hashtext('nexovax:locations:' || $1::text)) as locked`, [sellerId], c);
  }

  private async checkLabel(c: PoolClient, sellerId: string, label: string, except: string | null) {
    const taken = await this.db.one(
      `select 1 from public.inventory_locations il join public.seller_ship_from_addresses a on a.id = il.ship_from_address_id
        where il.seller_id = $1 and il.status = 'ACTIVE' and a.status = 'ACTIVE' and lower(btrim(coalesce(a.label, il.name))) = lower($2) and ($3::uuid is null or il.id <> $3) limit 1`,
      [sellerId, label, except], c);
    if (taken) throw conflict('STORE_LOCATION_NAME_TAKEN', 'Ya tienes una dirección con ese nombre. Usa otro para distinguirlas.');
  }

  /** An open location of the store with its address, locked for the change. */
  private async own(c: PoolClient, sellerId: string, id: string) {
    const row = await this.db.one<{ id: string; address_id: string; is_default: boolean; label: string }>(
      `select il.id, a.id as address_id, a.is_default, coalesce(a.label, il.name) as label
         from public.inventory_locations il join public.seller_ship_from_addresses a on a.id = il.ship_from_address_id and a.status = 'ACTIVE'
        where il.id = $1 and il.seller_id = $2 and il.status = 'ACTIVE' for update of il, a`,
      [id, sellerId], c);
    if (!row) throw notFound('Dirección');
    return row;
  }

  async create(sellerId: string, input: LocationInput) {
    const geo = await normalizeAddress(this.db, input);
    const cityId = await resolveCityId(this.db, geo.countryCode, geo.city, geo.region);
    const label = input.label.trim();
    await this.db.tx(async (c) => {
      await this.lock(c, sellerId);
      const { enabled, maxPerStore } = await this.settings.get('shipping.locations');
      if (!enabled) throw conflict('STORE_LOCATIONS_OFF', 'Por ahora cada tienda usa una sola dirección.');
      const seller = await this.db.one<{ status: string; name: string | null }>(
        `select s.status, ssp.display_name as name from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = $1`, [sellerId], c);
      if (!seller || ['SUSPENDED', 'CLOSED', 'REJECTED'].includes(seller.status)) throw conflict('SELLER_NOT_ALLOWED', 'Tu tienda no puede agregar direcciones en este momento.');
      const open = await this.db.one<{ n: number; last: number | null }>(
        `select count(*)::int as n, max(fulfillment_priority) as last from public.inventory_locations where seller_id = $1 and status = 'ACTIVE'`, [sellerId], c);
      if (!open?.n) throw conflict('NO_INVENTORY_LOCATION', 'Configura tu almacén antes de crear productos.');
      if (open.n >= maxPerStore) throw conflict('STORE_LOCATIONS_LIMIT', `Puedes tener hasta ${maxPerStore} direcciones.`);
      await this.checkLabel(c, sellerId, label, null);
      const code = `LOC-${randomBytes(4).toString('hex').toUpperCase()}`;
      const addr = await this.db.one<{ id: string }>(
        `insert into public.seller_ship_from_addresses (seller_id, label, warehouse_code, contact_name, company_name, line1, line2, city, city_id, region, postal_code, country_code, phone, is_default)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false) returning id`,
        [sellerId, label, code, input.contactName.trim(), seller.name?.trim() || null, input.line1.trim(), input.line2?.trim() || null, geo.city, cityId, geo.region, geo.postalCode, geo.countryCode, geo.phone],
        c,
      );
      await this.db.exec(
        `insert into public.inventory_locations (seller_id, ship_from_address_id, code, name, location_type, fulfillment_priority, pickup_enabled, pickup_hours, pickup_instructions)
         values ($1,$2,$3,$4,'WAREHOUSE',$5,$6,$7,$8)`,
        [sellerId, addr!.id, code, label, Math.max(OTHER_PRIORITY, (open.last ?? 0) + 1), input.pickupEnabled, input.pickupHours?.trim() || null, input.pickupInstructions?.trim() || null],
        c,
      );
    });
    return this.list(sellerId, true);
  }

  /** Orders already bought keep the address of the day of the purchase; labels not printed yet use the new one. */
  async update(sellerId: string, id: string, input: LocationInput) {
    const geo = await normalizeAddress(this.db, input);
    const cityId = await resolveCityId(this.db, geo.countryCode, geo.city, geo.region);
    const label = input.label.trim();
    await this.db.tx(async (c) => {
      await this.lock(c, sellerId);
      const row = await this.own(c, sellerId, id);
      if (label.toLowerCase() !== row.label.trim().toLowerCase()) await this.checkLabel(c, sellerId, label, id);
      await this.db.exec(
        `update public.seller_ship_from_addresses set label = $2, contact_name = $3, line1 = $4, line2 = $5, city = $6, city_id = $7, region = $8, postal_code = $9,
                country_code = $10, phone = $11, validation_status = 'NOT_VALIDATED', validated_at = null, updated_at = now() where id = $1`,
        [row.address_id, label, input.contactName.trim(), input.line1.trim(), input.line2?.trim() || null, geo.city, cityId, geo.region, geo.postalCode, geo.countryCode, geo.phone],
        c,
      );
      await this.db.exec(
        `update public.inventory_locations set name = $2, pickup_enabled = $3, pickup_hours = $4, pickup_instructions = $5, updated_at = now() where id = $1`,
        [id, label, input.pickupEnabled, input.pickupHours?.trim() || null, input.pickupInstructions?.trim() || null],
        c,
      );
    });
    return this.list(sellerId, true);
  }

  /** The main address goes first when an order can leave from several, and receives what has nowhere else to go back to. */
  async makeMain(sellerId: string, id: string) {
    await this.db.tx(async (c) => {
      await this.lock(c, sellerId);
      const row = await this.own(c, sellerId, id);
      if (row.is_default) return;
      // One default per store (unique index): the old one leaves first.
      await this.db.exec(`update public.seller_ship_from_addresses set is_default = false, updated_at = now() where seller_id = $1 and is_default`, [sellerId], c);
      await this.db.exec(`update public.seller_ship_from_addresses set is_default = true, updated_at = now() where id = $1`, [row.address_id], c);
      await this.db.exec(
        `update public.inventory_locations il set updated_at = now(), fulfillment_priority = case when il.id = $2 then ${MAIN_PRIORITY} else ${OTHER_PRIORITY} + o.n end
           from (select id, (row_number() over (order by fulfillment_priority, created_at, id))::int as n from public.inventory_locations
                  where seller_id = $1 and status = 'ACTIVE' and id <> $2 union all select $2::uuid, 0) o
          where o.id = il.id`,
        [sellerId, id], c);
    });
    return this.list(sellerId, true);
  }

  /** Closes an address. Its stock goes to another one of the store; it can't be the main one nor have orders to hand over. */
  async close(user: RequestUser, sellerId: string, id: string, moveTo?: string) {
    await this.db.tx(async (c) => {
      await this.lock(c, sellerId);
      const row = await this.own(c, sellerId, id);
      if (row.is_default) throw conflict('STORE_LOCATION_IS_MAIN', 'Es tu dirección principal. Elige otra como principal antes de cerrarla.');
      const target = moveTo && moveTo !== id ? await this.own(c, sellerId, moveTo) : null;
      // Every stock row of both addresses, in id order like the checkout, before looking at the units.
      await this.db.many(`select id from public.inventory_items where location_id = any($1::uuid[]) order by id for update`, [[id, ...(target ? [target.id] : [])]], c);
      const s = await this.db.one<{ on_hand: number; reserved: number; pending: number }>(
        `select coalesce(sum(on_hand),0)::int as on_hand, coalesce(sum(reserved),0)::int as reserved, ${PENDING_SQL('$1')} as pending from public.inventory_items where location_id = $1`, [id], c);
      if (s!.reserved > 0 || s!.pending > 0)
        throw conflict('STORE_LOCATION_HAS_ORDERS', 'Hay pedidos que salen de esta dirección. Entrégalos o cancélalos antes de cerrarla.');
      if (s!.on_hand > 0) {
        if (!target) throw badRequest('STORE_LOCATION_HAS_STOCK', 'Esta dirección tiene stock. Elige a qué dirección pasarlo.');
        await this.moveAll(c, user.id, sellerId, row, target);
      }
      await this.db.exec(`update public.inventory_locations set status = 'ARCHIVED', fulfillment_enabled = false, archived_at = now(), updated_at = now() where id = $1`, [id], c);
      await this.db.exec(`update public.seller_ship_from_addresses set status = 'ARCHIVED', archived_at = now(), updated_at = now() where id = $1`, [row.address_id], c);
    });
    return this.list(sellerId, true);
  }

  /** Everything of one address to another: one audited adjustment out and one in, whatever the number of products. */
  private async moveAll(c: PoolClient, actor: string, sellerId: string, from: { id: string; label: string }, to: { id: string; label: string }) {
    await this.db.exec(
      `insert into public.inventory_items (seller_id, variant_id, location_id, on_hand, reserved, low_stock_threshold)
       select seller_id, variant_id, $2, 0, 0, low_stock_threshold from public.inventory_items where location_id = $1 and on_hand > 0
       on conflict (variant_id, location_id) do nothing`,
      [from.id, to.id], c);
    const correlation = randomUUID();
    const adjustment = async (type: string, text: string) => (await this.db.one<{ id: string }>(
      `insert into public.inventory_adjustments (seller_id, adjustment_type, status, reason_code, reason_text, requested_by_user_id, approved_by_user_id, requested_at, approved_at, correlation_id)
       values ($1,$2,'APPROVED','TRANSFER',$3,$4,$4,now(),now(),$5) returning id`, [sellerId, type, text, actor, correlation], c))!.id;
    const apply = (id: string) => this.db.exec(`select public.apply_inventory_adjustment($1,$2,$3)`, [id, actor, correlation], c);
    const out = await adjustment('STOCK_CORRECTION', `Traslado a ${to.label}`);
    await this.db.exec(
      `insert into public.inventory_adjustment_items (adjustment_id, inventory_item_id, seller_id, quantity_delta, expected_on_hand)
       select $1, id, seller_id, -on_hand, on_hand from public.inventory_items where location_id = $2 and on_hand > 0`, [out, from.id], c);
    const into = await adjustment('STOCK_IN', `Traslado desde ${from.label}`);
    await this.db.exec(
      `insert into public.inventory_adjustment_items (adjustment_id, inventory_item_id, seller_id, quantity_delta, expected_on_hand)
       select $1, t.id, t.seller_id, -x.quantity_delta, t.on_hand
         from public.inventory_adjustment_items x join public.inventory_items s on s.id = x.inventory_item_id
         join public.inventory_items t on t.variant_id = s.variant_id and t.location_id = $3
        where x.adjustment_id = $2`, [into, out, to.id], c);
    await apply(out);
    await apply(into);
  }

  /** Moves units of one variant between two addresses of the store. Reserved units stay for the orders that hold them. */
  async transfer(user: RequestUser, sellerId: string, input: { variantId: string; fromLocationId: string; toLocationId: string; quantity: number; requestId?: string }) {
    if (input.fromLocationId === input.toLocationId) throw badRequest('TRANSFER_SAME_LOCATION', 'Elige dos direcciones distintas.');
    return this.db.tx(async (c) => {
      const v = await this.db.one(`select id from public.product_variants where id = $1 and seller_id = $2`, [input.variantId, sellerId], c);
      if (!v) throw notFound('Variante');
      const open = await this.db.many<{ id: string; name: string }>(
        `select id, name from public.inventory_locations where id = any($1::uuid[]) and seller_id = $2 and status = 'ACTIVE' order by id for share`,
        [[input.fromLocationId, input.toLocationId], sellerId], c);
      const from = open.find((l) => l.id === input.fromLocationId);
      const to = open.find((l) => l.id === input.toLocationId);
      if (!from || !to) throw notFound('Dirección');
      for (const l of open) await this.seller.lockStock(c, input.variantId, l.id);
      if (input.requestId && (await this.db.one(`select 1 as ok from public.inventory_adjustments where seller_id = $1 and correlation_id = $2::uuid limit 1`, [sellerId, input.requestId], c)))
        return { ok: true, replayed: true };
      const items = await this.db.many<{ location_id: string; on_hand: number; reserved: number; low_stock_threshold: number | null }>(
        `select location_id, on_hand::int as on_hand, reserved::int as reserved, low_stock_threshold::int as low_stock_threshold
           from public.inventory_items where variant_id = $1 and location_id = any($2::uuid[]) order by id for update`, [input.variantId, [from.id, to.id]], c);
      const source = items.find((i) => i.location_id === from.id);
      const target = items.find((i) => i.location_id === to.id);
      if (!source || source.on_hand - source.reserved < input.quantity)
        throw badRequest('TRANSFER_TOO_MUCH', 'No hay tantas unidades libres en esa dirección.');
      const correlation = input.requestId ?? randomUUID();
      await this.seller.setStock(c, user.id, sellerId, input.variantId, from.id, source.on_hand - input.quantity, 'STOCK_CORRECTION', 'TRANSFER', `Traslado a ${to.name}`, correlation);
      await this.seller.setStock(c, user.id, sellerId, input.variantId, to.id, (target?.on_hand ?? 0) + input.quantity, 'STOCK_IN', 'TRANSFER', `Traslado desde ${from.name}`, correlation);
      if (!target && source.low_stock_threshold != null)
        await this.db.exec(`update public.inventory_items set low_stock_threshold = $3 where variant_id = $1 and location_id = $2`, [input.variantId, to.id, source.low_stock_threshold], c);
      return { ok: true };
    });
  }
}
