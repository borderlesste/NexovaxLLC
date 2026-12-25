import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppError, conflict, notFound } from '../common/errors';
import { fromMinor, Minor, toMinor } from '../common/money';
import { DbService, Queryable } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import type { ShippingOption } from '../shipping/shipping.service';
import {
  boxCodeText, HUB_CARRIER, HUB_DELIVERY_TABLES, HUB_PACKAGE_OPEN, HUB_SERVICE, HUB_SIZES, HUB_TAKES_PART, HubDeliverySettings, hubFee, hubOptionCode, HubPackageStatus, HubSize, HubSnapshot,
  hubSnapshot, hubStoreCountries, newBoxCode, packageSize, sortByDistance,
} from './hub-delivery';
import { HUB_MONEY_TABLES, HubFeeAgreement } from './hub-money';
import { HubCountry } from './hub-program';
import { HubsService } from './hubs.service';

export interface HubOfferGroup {
  sellerId: string;
  lines: { productId: string; quantity: number }[];
  /** Price of those products after the store's coupon. */
  value: Minor;
  /** Hub already chosen by the buyer: always kept in the list while it can take the package. */
  chosen?: string;
}
export interface HubReservation {
  sessionId: string;
  userId: string;
  countryCode: string;
  currency: string;
  expiresAt: Date;
  groups: { sellerId: string; hubId: string; lines: { productId: string; quantity: number }[]; value: Minor; fee: Minor }[];
}

/** Hubs listed per store at checkout. */
const MAX_OFFERS = 15;

/** The person in charge of Hub `h` also buys the order or belongs to the store: nobody would be checking anybody. */
export const HUB_SELF_SQL = (hub: string, buyer: string, seller: string) => `(${hub}.user_id = ${buyer}
  or exists (select 1 from public.sellers own where own.id = ${seller} and own.owner_user_id = ${hub}.user_id)
  or exists (select 1 from public.seller_members m where m.seller_id = ${seller} and m.user_id = ${hub}.user_id and m.status = 'ACTIVE'))`;

/** Lost or back at the store, and the buyer has not got the money back yet. */
export const HUB_UNREFUNDED = (k: string) => `(${k}.status in ('LOST','RETURNED') and not exists (select 1 from public.nx_hub_refunds rf where rf.package_id = ${k}.id and rf.finished_at is not null)
  and exists (select 1 from public.seller_orders uso where uso.id = ${k}.seller_order_id and (uso.lifecycle_status <> 'CANCELLED' or exists (select 1 from public.nx_hub_refunds rf where rf.package_id = ${k}.id))))`;

/** What needs a person: a locked code, a box that arrived damaged, one nobody collected, one that never arrives or (`money`: its tables exist) one to refund. */
export const HUB_ATTENTION = (k: string, days: string, money: boolean) => `(${money ? `${HUB_UNREFUNDED(k)} or ` : ''}${k}.status in ('AT_HUB','TO_RETURN') and (${k}.locked_at is not null or ${k}.condition = 'DAMAGED' or ${k}.status = 'TO_RETURN')
  or ${k}.status = 'SENT' and ${k}.sent_at < now() - make_interval(days => ${days}::int))`;

/** Photos still kept (a replaced one leaves at the next cleaning). */
export const LIVE_FILE = (f: string) => `${f}.deleted_at is null and (${f}.purge_after is null or ${f}.purge_after > now())`;

/** Shown at checkout and sent back when another method is tried. */
/** `cardOnly`: the refund goes back the way the money came, without anybody's bank data. MonCash does too (it is only offered in its countries). */
export const HUB_PAYMENT_METHODS = ['CARD', 'MONCASH'];
export const HUB_CARD_ONLY = 'Las compras que se retiran en un Hub se pagan con tarjeta.';
export const HUB_CARD_OR_MONCASH = 'Las compras que se retiran en un Hub se pagan con tarjeta o con MonCash.';

const unavailable = () => conflict('SHIPPING_OPTION_UNAVAILABLE', 'Una opción de envío ya no está disponible. Revisa los métodos de envío.');
const hubFull = () => conflict('HUB_FULL', 'El Hub que elegiste ya no puede recibir este paquete. Elige otro Hub u otro método de envío.');

/**
 * Pickup points («Hubs»), order side: which Hubs a cart can use and at what price, what the buyer accepted, and the
 * package every order gets from it. The package is created after the payment (background job, or when someone opens
 * the order), never inside it. Until migration 20261224050000 runs, no Hub is offered and nothing else changes.
 */
@Injectable()
export class HubDeliveryService {
  private readonly logger = new Logger(HubDeliveryService.name);
  private readyAt = 0;
  private isReady = false;
  private moneyAt = 0;
  private isMoneyReady = false;

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly hubs: HubsService,
  ) {}

  /** The migration has run (asked again every minute until it has). */
  async ready() {
    if (this.isReady || Date.now() - this.readyAt < 60_000) return this.isReady;
    this.readyAt = Date.now();
    try {
      const r = await this.db.one<{ n: number }>(`select count(*)::int as n from unnest($1::text[]) t where to_regclass('public.' || t) is not null`, [HUB_DELIVERY_TABLES]);
      this.isReady = r?.n === HUB_DELIVERY_TABLES.length && (await this.hubs.ready());
    } catch (e: any) {
      this.logger.warn(`ready: ${e?.message}`);
    }
    return this.isReady;
  }

  async requireReady() {
    if (!(await this.ready())) throw new AppError('HUBS_UNAVAILABLE', 'Los Hubs aún no están disponibles. Inténtalo más tarde.', HttpStatus.SERVICE_UNAVAILABLE);
  }

  /** The migration of the Hubs' money has run too (20261224070000). */
  async moneyReady() {
    if (this.isMoneyReady || Date.now() - this.moneyAt < 60_000) return this.isMoneyReady;
    if (!(await this.ready())) return false;
    this.moneyAt = Date.now();
    try {
      const r = await this.db.one<{ n: number }>(`select count(*)::int as n from unnest($1::text[]) t where to_regclass('public.' || t) is not null`, [HUB_MONEY_TABLES]);
      this.isMoneyReady = r?.n === HUB_MONEY_TABLES.length;
    } catch (e: any) {
      this.logger.warn(`moneyReady: ${e?.message}`);
    }
    return this.isMoneyReady;
  }

  config(): Promise<HubDeliverySettings> {
    return this.settings.get('hubs.delivery');
  }

  // ------------------------------------------------------------------ product size (store)
  async productSize(sellerId: string, productId: string) {
    const product = await this.db.one(`select id from public.products where id = $1 and seller_id = $2`, [productId, sellerId]);
    if (!product) throw notFound('Producto');
    const s = await this.config();
    const countries = hubStoreCountries(s);
    const from = countries.length && (await this.ready())
      ? await this.db.many<{ c: HubCountry }>(`select distinct country_code as c from public.seller_ship_from_addresses where seller_id = $1 and status = 'ACTIVE' and country_code = any($2::text[])`, [sellerId, countries])
      : [];
    /** `open`: buyers can already choose a Hub; before that the store is only getting ready. */
    const base = { open: from.some((x) => s.countries.includes(x.c)), sizes: s.sizes, unitsPerSize: s.unitsPerSize };
    if (!from.length) return { available: false, size: null, ...base };
    const row = await this.db.one<{ size: HubSize }>(`select size from public.nx_product_hub_size where product_id = $1`, [productId]);
    return { available: true, size: row?.size ?? null, ...base };
  }

  /** `size` null: the product is not sent through Hubs. */
  async setProductSize(sellerId: string, productId: string, size: HubSize | null, actorId: string) {
    await this.requireReady();
    const product = await this.db.one(`select id from public.products where id = $1 and seller_id = $2`, [productId, sellerId]);
    if (!product) throw notFound('Producto');
    if (!size) await this.db.exec(`delete from public.nx_product_hub_size where product_id = $1 and seller_id = $2`, [productId, sellerId]);
    else
      await this.db.exec(
        `insert into public.nx_product_hub_size (product_id, seller_id, size, updated_by) values ($1,$2,$3,$4)
         on conflict (product_id) do update set size = excluded.size, seller_id = excluded.seller_id, updated_by = excluded.updated_by, updated_at = now()`,
        [productId, sellerId, size, actorId],
      );
    return this.productSize(sellerId, productId);
  }

  private async sizesOf(productIds: string[], c?: Queryable) {
    const rows = await this.db.many<{ product_id: string; size: HubSize }>(`select product_id, size from public.nx_product_hub_size where product_id = any($1::uuid[])`, [[...new Set(productIds)]], c);
    return new Map(rows.map((r) => [r.product_id, r.size]));
  }

  // ------------------------------------------------------------------ checkout
  /**
   * Packages and value a Hub already answers for: the ones on their way or stored there, and the ones promised to
   * a checkout that is still being paid or whose package has not been created yet.
   */
  private readonly LOAD = `
    select x.hub_id, count(*)::int as packages, coalesce(sum(x.value), 0)::text as value from (
      select k.hub_id, k.declared_value as value from public.nx_hub_packages k where k.hub_id = any($1::uuid[]) and k.status = any($2::text[])
      union all
      select ch.hub_id, ch.declared_value from public.nx_hub_checkout_choices ch
       where ch.hub_id = any($1::uuid[]) and ch.created_at > now() - interval '60 days'
         and case when exists (select 1 from public.payments p where p.checkout_session_id = ch.checkout_session_id and p.order_id is not null)
           then exists (select 1 from public.payments p join public.seller_orders so on so.order_id = p.order_id and so.seller_id = ch.seller_id
                         where p.checkout_session_id = ch.checkout_session_id and so.lifecycle_status <> 'CANCELLED'
                           and not exists (select 1 from public.nx_hub_packages k where k.seller_order_id = so.id))
           else ch.expires_at > now() and exists (select 1 from public.checkout_sessions cs where cs.id = ch.checkout_session_id and cs.status not in ('CANCELLED','EXPIRED','FAILED','ABANDONED')) end
    ) x group by x.hub_id`;

  private async loads(hubIds: string[], c?: Queryable) {
    const rows = await this.db.many<{ hub_id: string; packages: number; value: string }>(this.LOAD, [hubIds, HUB_PACKAGE_OPEN], c);
    return new Map(rows.map((r) => [r.hub_id, { packages: r.packages, value: toMinor(r.value) }]));
  }

  /** Extra checkout options, per store: the Hubs of the buyer's country that can take that store's package now. */
  async offers(input: { userId: string; address: { country_code: string; city?: string | null; region?: string | null }; currency: string; groups: HubOfferGroup[] }): Promise<Map<string, ShippingOption[]>> {
    const out = new Map<string, ShippingOption[]>();
    const s = await this.config();
    if (!input.groups.length || !s?.countries.includes(input.address.country_code as HubCountry) || !(await this.moneyReady())) return out;
    const sizes = await this.sizesOf(input.groups.flatMap((g) => g.lines.map((l) => l.productId)));
    const sized = input.groups
      .map((g) => ({ ...g, size: packageSize(g.lines.map((l) => ({ size: sizes.get(l.productId), quantity: l.quantity })), s.unitsPerSize) }))
      .filter((g): g is typeof g & { size: HubSize } => !!g.size);
    if (!sized.length) return out;
    const hubs = await this.db.many(
      `select h.*, array(select x.id from unnest($4::uuid[]) as x(id) where ${HUB_SELF_SQL('h', '$3::uuid', 'x.id')}) as conflicted
         from public.nx_hubs h where h.status = 'ACTIVE' and h.country_code = $1 and h.currency_code = $2 and ${HUB_TAKES_PART('h', '$5')}`,
      [input.address.country_code, input.currency, input.userId, sized.map((g) => g.sellerId), s.pilotHubs],
    );
    if (!hubs.length) return out;
    const loads = await this.loads(hubs.map((h) => h.id));
    const near = sortByDistance(hubs as any[], input.address);
    const { keepFeeNotCollected } = await this.settings.get('hubs.money');
    for (const g of sized) {
      const able = near.filter((h) => {
        const load = loads.get(h.id) ?? { packages: 0, value: 0n };
        return !h.conflicted.includes(g.sellerId) && g.value <= toMinor(h.max_package_value) && load.packages < h.capacity_packages && load.value + g.value <= toMinor(h.max_held_value);
      });
      const list = able.slice(0, MAX_OFFERS);
      const kept = able.find((h) => h.id === g.chosen);
      if (kept && !list.includes(kept)) list.push(kept);
      out.set(g.sellerId, list.map((h) => this.option(h, g.size, fromMinor(hubFee(g.value, s.sizes[g.size])), input.currency, s.storageDays, keepFeeNotCollected)));
    }
    return out;
  }

  private option(h: any, size: HubSize, amount: string, currency: string, storageDays: number, feeKept: boolean): ShippingOption {
    return {
      code: hubOptionCode(h.id), provider: 'MARKETPLACE', carrierCode: HUB_CARRIER, carrierName: 'Hub NexovaX', serviceToken: HUB_SERVICE, serviceName: String(h.name).slice(0, 120),
      description: `${h.address_line}, ${h.sector}, ${h.city}`, amount, currency, estimatedDays: null, providerRateId: null, providerShipmentId: null, providerAmount: null, providerCurrency: null,
      attributes: [], carrierLogo: null,
      hub: { id: h.id, name: h.name, countryCode: h.country_code, region: h.region, city: h.city, sector: h.sector, addressLine: h.address_line, reference: h.reference, hours: h.hours, size, storageDays, feeKept },
    };
  }

  /**
   * Writes what the buyer accepted, inside the checkout. The Hub's row is locked first, so two buyers can't both
   * take its last place, and everything is checked again: size, price, limits and that it still accepts packages.
   */
  async reserve(c: Queryable, r: HubReservation) {
    const s = await this.config();
    if (!s.countries.includes(r.countryCode as HubCountry) || !(await this.moneyReady())) throw unavailable();
    const money = await this.settings.get('hubs.money');
    const agreed: HubFeeAgreement = { hubShare: money.hubSharePercent, keepIfNotCollected: money.keepFeeNotCollected };
    const ids = [...new Set(r.groups.map((g) => g.hubId))];
    const hubs = new Map((await this.db.many(`select * from public.nx_hubs where id = any($1::uuid[]) order by id for update`, [ids], c)).map((h) => [h.id as string, h]));
    const loads = await this.loads(ids, c);
    const sizes = await this.sizesOf(r.groups.flatMap((g) => g.lines.map((l) => l.productId)), c);
    for (const g of r.groups) {
      const h = hubs.get(g.hubId);
      if (!h || h.status !== 'ACTIVE' || h.country_code !== r.countryCode || h.currency_code !== r.currency) throw unavailable();
      const out = await this.db.one(
        `select 1 from public.nx_hubs h where h.id = $1 and (${HUB_SELF_SQL('h', '$2::uuid', '$3::uuid')} or not ${HUB_TAKES_PART('h', '$4')})`,
        [h.id, r.userId, g.sellerId, s.pilotHubs],
        c,
      );
      if (out) throw unavailable();
      const size = packageSize(g.lines.map((l) => ({ size: sizes.get(l.productId), quantity: l.quantity })), s.unitsPerSize);
      if (!size) throw unavailable();
      const terms = s.sizes[size];
      if (hubFee(g.value, terms) !== g.fee) throw conflict('CHECKOUT_TOTAL_CHANGED', 'El total de tu pedido cambió mientras lo confirmabas. Revisa el resumen e inténtalo de nuevo.');
      const load = loads.get(h.id) ?? { packages: 0, value: 0n };
      if (g.value > toMinor(h.max_package_value) || load.packages >= h.capacity_packages || load.value + g.value > toMinor(h.max_held_value)) throw hubFull();
      loads.set(h.id, { packages: load.packages + 1, value: load.value + g.value });
      await this.db.exec(
        `insert into public.nx_hub_checkout_choices (checkout_session_id, seller_id, hub_id, size, units, currency_code, declared_value, fee, fee_terms, hub_snapshot, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
        [r.sessionId, g.sellerId, h.id, size, g.lines.reduce((n, l) => n + l.quantity, 0), r.currency, fromMinor(g.value), fromMinor(g.fee), JSON.stringify({ ...terms, ...agreed }),
         JSON.stringify(hubSnapshot(h)), r.expiresAt],
        c,
      );
    }
  }

  // ------------------------------------------------------------------ packages
  event(e: { packageId: string; actorId?: string | null; role: 'SYSTEM' | 'SELLER' | 'HUB' | 'ADMIN'; action: string; details?: unknown }, c?: Queryable) {
    return this.db.exec(
      `insert into public.nx_hub_package_events (package_id, actor_id, actor_role, action, details) values ($1,$2,$3,$4,$5::jsonb)`,
      [e.packageId, e.actorId ?? null, e.role, e.action, e.details == null ? null : JSON.stringify(e.details)],
      c,
    );
  }

  /**
   * Gives every paid order its package (one per store) and closes the ones of cancelled orders. Safe to run at any
   * time and more than once. Returns how many packages it created or closed.
   */
  async sync(orderId?: string) {
    if (!(await this.ready())) return 0;
    const missing = await this.db.many(
      `select distinct on (so.id) ch.*, so.id as seller_order_id, so.order_id
         from public.nx_hub_checkout_choices ch
         join public.payments p on p.checkout_session_id = ch.checkout_session_id and p.order_id is not null
         join public.seller_orders so on so.order_id = p.order_id and so.seller_id = ch.seller_id
        where ($1::uuid is null or p.order_id = $1::uuid) and ($1::uuid is not null or ch.created_at > now() - interval '60 days')
          and not exists (select 1 from public.nx_hub_packages k where k.seller_order_id = so.id)
        order by so.id limit 200`,
      [orderId ?? null],
    );
    let n = 0;
    for (const m of missing) if (await this.createPackage(m)) n++;
    const cancelled = await this.db.many<{ id: string }>(
      `update public.nx_hub_packages k set status = 'CANCELLED', closed_at = now(), updated_at = now()
         from public.seller_orders so
        where so.id = k.seller_order_id and k.status = 'CREATED' and ($1::uuid is null or k.order_id = $1::uuid)
          and (so.lifecycle_status = 'CANCELLED' or exists (select 1 from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('APPROVED','REFUNDED')))
        returning k.id`,
      [orderId ?? null],
    );
    for (const k of cancelled) await this.event({ packageId: k.id, role: 'SYSTEM', action: 'CANCEL' });
    return n + cancelled.length;
  }

  private async createPackage(m: any) {
    // Another box may already have the code (1 in 594 million) and another request may be creating this same package.
    for (let attempt = 0; attempt < 5; attempt++) {
      const created = await this.db.one<{ id: string }>(
        `insert into public.nx_hub_packages (seller_order_id, order_id, seller_id, hub_id, box_code, size, currency_code, declared_value, fee, fee_terms, hub_snapshot)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb) on conflict do nothing returning id`,
        [m.seller_order_id, m.order_id, m.seller_id, m.hub_id, newBoxCode(), m.size, m.currency_code, m.declared_value, m.fee, JSON.stringify(m.fee_terms), JSON.stringify(m.hub_snapshot)],
      );
      if (created) {
        await this.event({ packageId: created.id, role: 'SYSTEM', action: 'CREATE' });
        return true;
      }
      if (await this.db.one(`select 1 from public.nx_hub_packages where seller_order_id = $1`, [m.seller_order_id])) return false;
    }
    throw new Error(`No box code for seller order ${m.seller_order_id}`);
  }

  /** The packages of an order by store order, as the reader may see them. Codes go only to who has to say them. */
  async forOrder(orderId: string, reader: 'customer' | 'seller' | 'admin') {
    const out = new Map<string, ReturnType<HubDeliveryService['view']>>();
    if (!(await this.ready())) return out;
    await this.sync(orderId).catch((e) => this.logger.warn(`sync ${orderId}: ${e?.message}`));
    const rows = await this.db.many(
      `select k.*, h.phone as live_phone, h.hours as live_hours, h.reference as live_reference, h.status as hub_status,
              coalesce((select json_agg(json_build_object('id', f.id, 'kind', f.kind, 'at', f.created_at) order by f.created_at) from public.nx_hub_package_files f
                         where f.package_id = k.id and ${LIVE_FILE('f')}), '[]') as files
         from public.nx_hub_packages k join public.nx_hubs h on h.id = k.hub_id where k.order_id = $1`,
      [orderId],
    );
    for (const k of rows) out.set(k.seller_order_id, this.view(k, reader));
    return out;
  }

  private view(k: any, reader: 'customer' | 'seller' | 'admin') {
    const place = k.hub_snapshot as HubSnapshot;
    const status = k.status as HubPackageStatus;
    return {
      id: k.id as string,
      status,
      boxCode: boxCodeText(k.box_code),
      size: k.size as HubSize,
      hub: {
        name: place.name, countryCode: place.countryCode, region: place.region, city: place.city, sector: place.sector, addressLine: place.addressLine,
        reference: (k.live_reference ?? place.reference) as string | null, phone: k.live_phone as string, hours: k.live_hours as HubSnapshot['hours'],
        contactName: reader === 'customer' ? undefined : place.contactName, active: k.hub_status === 'ACTIVE',
      },
      locked: !!k.locked_at,
      damaged: k.condition === 'DAMAGED',
      conditionNote: (k.condition_note ?? null) as string | null,
      sentAt: k.sent_at, receivedAt: k.received_at, deadline: k.pickup_deadline, deliveredAt: k.delivered_at,
      pickupCode: reader === 'customer' && status === 'AT_HUB' && !k.locked_at ? (k.pickup_code as string) : null,
      returnCode: reader === 'seller' && status === 'TO_RETURN' ? (k.return_code as string) : null,
      // The buyer compares the box they are given with the one the store sent.
      files: (k.files as { id: string; kind: 'DROPOFF' | 'CHECKIN'; at: string }[]),
    };
  }

  /** The package to dispatch: it must exist, be waiting for the store, have its photo, and go to a Hub that is open. */
  async toShip(sellerOrderId: string, c: Queryable) {
    const k = await this.db.one(
      `select k.*, h.status as hub_status, exists (select 1 from public.nx_hub_package_files f where f.package_id = k.id and f.kind = 'DROPOFF' and ${LIVE_FILE('f')}) as photographed
         from public.nx_hub_packages k join public.nx_hubs h on h.id = k.hub_id where k.seller_order_id = $1`,
      [sellerOrderId],
      c,
    );
    if (!k) throw conflict('HUB_PACKAGE_MISSING', 'El paquete para el Hub se está preparando. Inténtalo de nuevo en un momento.');
    if (k.status === 'CANCELLED') throw conflict('ORDER_CANCELLED', 'Esta compra fue cancelada: no la prepares ni la envíes.');
    if (k.hub_status !== 'ACTIVE') throw conflict('HUB_NOT_ACTIVE', 'El Hub que eligió el comprador no está recibiendo paquetes ahora. No lo envíes y escribe a soporte.');
    if (!k.photographed) throw conflict('HUB_PHOTO_REQUIRED', 'Antes de enviarlo, escribe el código en la caja y sube una foto donde se lea.');
    return { id: k.id as string, status: k.status as HubPackageStatus, boxCode: k.box_code as string, hub: k.hub_snapshot as HubSnapshot };
  }

  async markSent(packageId: string, actorId: string, c: Queryable) {
    const n = await this.db.exec(`update public.nx_hub_packages set status = 'SENT', sent_at = now(), updated_at = now() where id = $1 and status = 'CREATED'`, [packageId], c);
    if (n) await this.event({ packageId, actorId, role: 'SELLER', action: 'SEND' }, c);
  }

  /** Tells the Hub that a package is on its way. */
  async tellIncoming(packageId: string) {
    const k = await this.db.one(`select k.box_code, h.user_id, h.name from public.nx_hub_packages k join public.nx_hubs h on h.id = k.hub_id where k.id = $1`, [packageId]);
    if (!k) return;
    const box = boxCodeText(k.box_code);
    await this.hubs.tell(k.user_id, {
      category: 'ACCOUNT', eventType: 'HUB_PACKAGE_INCOMING', title: 'Un paquete va en camino a tu Hub', body: `Caja ${box}`,
      localized: {
        en: { title: 'A package is on its way to your Hub', body: `Box ${box}` },
        fr: { title: 'Un colis est en route vers votre Hub', body: `Colis ${box}` },
        ht: { title: 'Yon pakè sou wout pou Hub ou a', body: `Bwat ${box}` },
        pt: { title: 'Um pacote está a caminho do seu Hub', body: `Caixa ${box}` },
      },
      url: '/cuenta/hub/paquetes', entityType: 'HUB_PACKAGE', entityId: packageId, dedupeKey: `hub-package:${packageId}:incoming`,
    });
  }

  /** Hubs that buyers can choose now. */
  async receiving() {
    const s = await this.config();
    if (!s.countries.length || !(await this.moneyReady())) return [];
    return this.db.many<{ id: string; user_id: string; name: string }>(
      `select h.id, h.user_id, h.name from public.nx_hubs h where h.status = 'ACTIVE' and h.country_code = any($1::text[]) and ${HUB_TAKES_PART('h', '$2')}`,
      [s.countries, s.pilotHubs],
    );
  }

  /** The settings changed: tells the Hubs that buyers can choose from now on, and could not `before`. They were promised a notice. */
  async tellOpened(before: string[]) {
    const hubs = (await this.receiving()).filter((h) => !before.includes(h.id));
    const day = new Date().toISOString().slice(0, 10);
    for (const h of hubs)
      await this.hubs.tell(h.user_id, {
        category: 'ACCOUNT', eventType: 'HUB_COUNTRY_OPENED', title: 'Tu Hub ya puede recibir paquetes', body: `Los compradores ya pueden elegir ${h.name} al pagar. Ten tu horario al día.`,
        localized: {
          en: { title: 'Your Hub can now receive packages', body: `Buyers can now choose ${h.name} at checkout. Keep your opening hours up to date.` },
          fr: { title: 'Votre Hub peut maintenant recevoir des colis', body: `Les acheteurs peuvent choisir ${h.name} au moment de payer. Gardez vos horaires à jour.` },
          ht: { title: 'Hub ou a ka resevwa pakè kounye a', body: `Achtè yo ka chwazi ${h.name} lè y ap peye. Kenbe orè ou ajou.` },
          pt: { title: 'Seu Hub já pode receber pacotes', body: `Os compradores já podem escolher ${h.name} ao pagar. Mantenha seu horário atualizado.` },
        },
        url: '/cuenta/hub/paquetes', entityType: 'HUB', entityId: h.id, dedupeKey: `hub-open:${h.id}:${day}`,
      });
    return hubs.length;
  }

  /** Packages the team has to look at (badge of the admin menu). */
  async attentionCount() {
    if (!(await this.ready())) return 0;
    const s = await this.config();
    const money = await this.moneyReady();
    return (await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_hub_packages k where ${HUB_ATTENTION('k', '$1', money)}`, [s.transitDays]))?.n ?? 0;
  }

  /** Packages and value a Hub answers for now (also the ones being paid): with any, it can't be closed nor its address changed. */
  async load(hubId: string, c?: Queryable) {
    const l = (await this.ready()) ? (await this.loads([hubId], c)).get(hubId) : undefined;
    return { packages: l?.packages ?? 0, value: Number(fromMinor(l?.value ?? 0n)) };
  }
}

export const isHubSize = (v: unknown): v is HubSize => (HUB_SIZES as readonly unknown[]).includes(v);
