import { DEFAULT_SECURITY_CONTROLS } from '../common/security-controls';
import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { clampPage, clampPageSize } from '../common/paging';
import { mediaUrl } from '../catalog/catalog.sql';
import { CARRIERS, sellerFreeShippingLabelError, ShippingService } from '../shipping/shipping.service';
import { SELLER_FREE_SHIPPING } from '../shipping/free-shipping';
import { DEFAULT_STORE_PICKUP, STORE_PICKUP, WAITING_PICKUP_SQL } from '../shipping/store-pickup';
import { orderRef, parseOrderRef, paymentRef, returnRef, ticketRef } from '../common/refs';
import { fromMinor, toMinor } from '../common/money';
import { decrypt } from '../common/crypto';
import { SettingsService } from '../settings/settings.service';
import { receiptTaxIdAllowed } from './receipt-tax-id';
import { carrierEventText, isPackageMoving } from '../common/carrier-events';
import { carrierTrackingUrl, isKnownCarrier, safeExternalUrl, trackingLink } from '../common/tracking-links';
import { ShippingSettlementService } from '../shipping/shipping-settlement.service';
import { CANCELLABLE_SQL, CancellationsService } from './cancellations.service';
import { realOrder } from '../common/live-orders';
import { orderFxSnapshot } from '../fx/fx-snapshot';
import { boxCodeText, HUB_CARRIER, HUB_SERVICE, HubSnapshot } from '../hubs/hub-delivery';
import { HubDeliveryService } from '../hubs/hub-delivery.service';

export type OrderScope = { kind: 'customer'; userId: string } | { kind: 'seller'; sellerId: string } | { kind: 'admin' };

type ShipmentActor =
  | Exclude<OrderScope, { kind: 'seller' | 'admin' }>
  | { kind: 'admin'; userId?: string }
  | { kind: 'seller'; sellerId: string; userId: string };

export { CARRIERS };

/** Wrong store-pickup codes a seller may enter before the buyer or support has to confirm. */
const PICKUP_CODE_MAX_ATTEMPTS = 5;

const TRACKING_LABELS: Record<string, string> = {
  UNKNOWN: 'Estado en actualización',
  PRE_TRANSIT: 'Guía generada',
  IN_TRANSIT: 'En tránsito',
  OUT_FOR_DELIVERY: 'Salió a entrega',
  DELIVERED: 'Entregado',
  EXCEPTION: 'Incidencia en el envío',
  FAILURE: 'Entrega fallida',
  RETURNED: 'Devuelto al remitente',
};

/** Store pickup reads as pickup, not as a parcel: labels and the sentences older events were saved with. */
const PICKUP_LABELS: Record<string, string> = { IN_TRANSIT: 'Listo para retirar', OUT_FOR_DELIVERY: 'Listo para retirar', DELIVERED: 'Retirado en la tienda', RETURNED: 'No se retiró' };
const PICKUP_READY_DETAIL = 'La tienda dejó el pedido listo para retirar.';
const PICKUP_BUYER_CONFIRMED_DETAIL = 'El comprador confirmó que retiró el pedido en la tienda.';
/** Left ready at the store and not collected yet (a row of the shipments of an order). */
const waitingPickup = (s: any) => s.actual_carrier_code === 'PICKUP' && !!s.shipped_at && !s.picked_up_at
  && !['DELIVERED', 'RETURNED', 'LOST', 'CANCELLED'].includes(s.status) && !['DELIVERED', 'RETURNED'].includes(s.current_status);
const pickupEventDetail = (detail: string | null) =>
  !detail ? detail
    : /^El vendedor despachó el paquete con /.test(detail) ? PICKUP_READY_DETAIL
      : detail === 'El comprador confirmó que recibió el paquete.' ? PICKUP_BUYER_CONFIRMED_DETAIL
        : detail;

/** When the order started to be prepared: the first store that did it, by its last preparation (it can be undone). */
const preparedAt = (history: { code: string; detail?: string | null; at: string }[]): string | null => {
  const last = new Map<string, string>(); // history comes newest first
  for (const h of history) if (h.code === 'PREPARED' && !last.has(h.detail ?? '')) last.set(h.detail ?? '', h.at);
  return [...last.values()].sort((a, b) => +new Date(a) - +new Date(b))[0] ?? null;
};

/** Through a pickup point («Hub»): the buyer collects it there. */
const HUB_LABELS: Record<string, string> = { IN_TRANSIT: 'En camino al Hub', OUT_FOR_DELIVERY: 'Listo para retirar', DELIVERED: 'Retirado en el Hub', EXCEPTION: 'Incidencia con el paquete', RETURNED: 'Devuelto a la tienda' };
const hubShipment = () => conflict('HUB_SHIPMENT', 'Este envío va por un Hub: se actualiza cuando el Hub lo recibe y lo entrega con el código del comprador.');

const RETURN_LABELS: Record<string, string> = {
  REQUESTED: 'Solicitada', UNDER_REVIEW: 'En revisión', APPROVED: 'Aprobada', AWAITING_SHIPMENT: 'Esperando envío del cliente', IN_TRANSIT: 'En camino a la tienda',
  RECEIVED: 'Recibida por la tienda', INSPECTING: 'En inspección', REFUND_PENDING: 'Reembolso pendiente', CLOSED: 'Cerrada', REJECTED: 'Rechazada', CANCELLED: 'Cancelada',
};
const RETURN_OPEN = ['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'AWAITING_SHIPMENT', 'IN_TRANSIT', 'RECEIVED', 'INSPECTING', 'REFUND_PENDING'];
const TICKET_LABELS: Record<string, string> = {
  OPEN: 'Pendiente', IN_PROGRESS: 'En proceso', PENDING_CUSTOMER: 'Esperando al usuario', PENDING_INTERNAL: 'En revisión interna', RESOLVED: 'Resuelto', CLOSED: 'Cerrado', CANCELLED: 'Cancelado',
};
const DISPUTE_OPEN = ['OPEN', 'UNDER_REVIEW', 'INQUIRY_OPEN'];

/** Destination of a parcel that goes through a Hub: the point, in the name of the person who will collect it. */
const hubAddress = (h: HubSnapshot, buyer: { recipient_name: string }) => ({
  recipient_name: buyer.recipient_name, company_name: h.name.slice(0, 120), line1: h.addressLine, line2: [h.sector, h.reference].filter(Boolean).join(' · ').slice(0, 200) || null,
  city: h.city, region: h.region, postal_code: null, country_code: h.countryCode, phone: h.phone,
});

/**
 * Seller's public fiscal identity in the order detail: legal name, entity type and country. The tax ID is
 * never part of it (sellers and staff read this response too); the buyer's receipt gets it, only for
 * allowed business entity types, from receiptTaxIds().
 */
function sellerLegal(so: any) {
  if (!so.legal_name) return null;
  return { name: so.legal_name as string, entityType: so.entity_type_code as string | null, countryCode: so.registration_country_code as string | null };
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  constructor(
    private readonly db: DbService,
    private readonly mail: MailService,
    private readonly shipping: ShippingService,
    private readonly settlement: ShippingSettlementService,
    private readonly cancellations: CancellationsService,
    private readonly settings?: SettingsService,
    private readonly hubDelivery?: HubDeliveryService,
  ) {}

  // ------------------------------------------------------------------ listings
  /**
   * Whether this viewer sees the platform commission. Staff always do; a store only when the admin keeps
   * «Mostrar el desglose de comisión al vendedor» on (Admin → Configuración → Comisiones). Buyers never.
   */
  private async seesCommission(scope: OrderScope) {
    if (scope.kind === 'customer') return false;
    if (scope.kind !== 'seller' || !this.settings) return true;
    return (await this.settings.get('features.seller_commission_breakdown')) === true;
  }

  async list(scope: OrderScope, q: { status?: string; search?: string; page?: number; pageSize?: number; from?: string; to?: string; sellerId?: string }) {
    const params: unknown[] = [];
    const add = (v: unknown) => (params.push(v), `$${params.length}`);
    const where: string[] = [];
    if (scope.kind === 'customer') where.push(`o.customer_id = ${add(scope.userId)}`);
    if (scope.kind === 'seller') where.push(`so.seller_id = ${add(scope.sellerId)}`);
    if (scope.kind === 'admin' && q.sellerId) where.push(`so.seller_id = ${add(q.sellerId)}`);
    if (q.status) where.push(statusFilter(q.status, add));
    if (q.search?.trim()) {
      const t = add(`%${q.search.trim().replace(/^#?RD-?/i, '')}%`);
      where.push(`(o.public_number::text ilike ${t} or coalesce(up.display_name, u.email::text) ilike ${t} or coalesce(ssp.display_name, s.slug) ilike ${t})`);
    }
    if (q.from) where.push(`o.placed_at >= ${add(q.from)}`);
    if (q.to) where.push(`o.placed_at < ${add(q.to)}`);
    const pageSize = clampPageSize(q.pageSize, 20, 100);
    const page = clampPage(q.page);
    const showCommission = await this.seesCommission(scope);
    // One row per seller order (customer view groups them back by order).
    const rows = await this.db.many(
      `select so.id as seller_order_id, so.public_number as seller_order_number, so.lifecycle_status, so.fulfillment_status,
              o.id as order_id, o.public_number as order_number, o.placed_at, o.payment_status, o.lifecycle_status as order_lifecycle,
              o.fulfillment_status as order_fulfillment, o.currency_code, o.customer_id,
              coalesce(up.display_name, nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')),''), u.email::text) as customer_name,
              u.email::text as customer_email,
              s.id as seller_id, s.slug as seller_slug, coalesce(ssp.display_name, s.slug) as seller_name,
              sofs.customer_total::text as total, sofs.product_net_amount::text as subtotal, sofs.shipping_amount::text as shipping,
              sofs.tax_amount::text as tax, sofs.platform_commission_total::text as commission,
              (sofs.seller_entitlement_estimate - sofs.referral_commission_total)::text as seller_net,
              (select count(*) from public.order_items oi where oi.seller_order_id = so.id)::int as item_lines,
              (select coalesce(sum(oi.quantity),0) from public.order_items oi where oi.seller_order_id = so.id)::int as units,
              (select ois.product_title from public.order_items oi join public.order_item_snapshots ois on ois.order_item_id = oi.id
                 where oi.seller_order_id = so.id order by oi.created_at limit 1) as first_title,
              (select pm.asset_id from public.order_items oi join public.product_media pm on pm.product_id = oi.product_id
                 where oi.seller_order_id = so.id order by pm.is_primary desc, pm.sort_order limit 1) as image_id,
              (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) as cancel_status,
              count(*) over() as total_count
         from public.seller_orders so
         join public.orders o on o.id = so.order_id
         join public.users u on u.id = o.customer_id
         left join public.user_profiles up on up.user_id = u.id
         join public.sellers s on s.id = so.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
        ${where.length ? 'where ' + where.join(' and ') : ''}
        order by o.placed_at desc, so.id
        limit ${pageSize} offset ${(page - 1) * pageSize}`,
      params,
    );
    return {
      items: rows.map((r: any) => ({
        sellerOrderId: r.seller_order_id,
        sellerOrderNumber: `V-${r.seller_order_number}`,
        orderId: r.order_id,
        orderNumber: orderRef(r.order_number),
        placedAt: r.placed_at,
        status: displayStatus(r),
        paymentStatus: r.payment_status,
        fulfillmentStatus: r.fulfillment_status,
        currency: r.currency_code,
        customer: { id: r.customer_id, name: r.customer_name, email: scope.kind === 'customer' ? r.customer_email : maskEmail(r.customer_email, scope.kind) },
        seller: { id: r.seller_id, slug: r.seller_slug, name: r.seller_name },
        total: r.total,
        subtotal: r.subtotal,
        shipping: r.shipping,
        tax: r.tax,
        commission: showCommission ? r.commission : undefined,
        sellerNet: scope.kind === 'customer' ? undefined : r.seller_net,
        itemLines: r.item_lines,
        units: r.units,
        firstTitle: r.first_title,
        imageUrl: r.image_id ? mediaUrl(r.image_id) : null,
      })),
      total: rows[0] ? Number(rows[0].total_count) : 0,
      page,
      pageSize,
    };
  }

  async statusCounts(scope: OrderScope) {
    const params: unknown[] = [];
    let where = '';
    if (scope.kind === 'seller') {
      params.push(scope.sellerId);
      where = 'where so.seller_id = $1';
    }
    if (scope.kind === 'customer') {
      params.push(scope.userId);
      where = 'where o.customer_id = $1';
    }
    const r = await this.db.one(
      `select count(*)::int as total,
              count(*) filter (where o.payment_status = 'PENDING')::int as pending_payment,
              count(*) filter (where so.fulfillment_status = 'UNFULFILLED' and so.lifecycle_status not in ('CANCELLED','CLOSED') and (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) is null)::int as to_prepare,
              count(*) filter (where so.fulfillment_status in ('FULFILLED','PARTIALLY_FULFILLED') and (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) is null)::int as preparing,
              count(*) filter (where (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) = 'REQUESTED')::int as cancel_requested,
              count(*) filter (where (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) = 'APPROVED')::int as cancelling,
              count(*) filter (where so.fulfillment_status in ('SHIPPED','PARTIALLY_SHIPPED','PARTIALLY_DELIVERED'))::int as shipped,
              count(*) filter (where so.fulfillment_status = 'DELIVERED')::int as delivered,
              count(*) filter (where so.lifecycle_status = 'CANCELLED')::int as cancelled
         from public.seller_orders so join public.orders o on o.id = so.order_id ${where}`,
      params,
    );
    return r;
  }

  // ------------------------------------------------------------------ detail
  /**
   * Tax IDs for the buyer's own receipt only: decrypted just for sellers whose entity type an admin allowed
   * (businesses; never individuals, sole proprietors or "other"). Everyone else gets nothing.
   */
  async receiptTaxIds(userId: string, orderId: string) {
    const o = await this.db.one<{ id: string; customer_id: string }>(
      `select id, customer_id from public.orders where id::text = $1 or public_number::text = $1`,
      [parseOrderRef(orderId)],
    );
    if (!o || o.customer_id !== userId) throw notFound('Pedido');
    const allow = await this.settings!.get('receipts.seller_tax_id');
    const rows = await this.db.many<{ id: string; entity_type_code: string | null; tax_identifier_ciphertext: Buffer }>(
      `select so.id, coalesce(snap.entity_type_code, slp.entity_type_code) as entity_type_code,
              case when snap.seller_order_id is not null then snap.tax_identifier_ciphertext else slp.tax_identifier_ciphertext end as tax_identifier_ciphertext
         from public.seller_orders so
         left join public.nx_seller_order_legal_snapshots snap on snap.seller_order_id = so.id
         left join public.seller_legal_profiles slp on slp.seller_id = so.seller_id
        where so.order_id = $1
          and (case when snap.seller_order_id is not null then snap.tax_identifier_ciphertext else slp.tax_identifier_ciphertext end) is not null`,
      [o.id],
    );
    const sellers: { sellerOrderId: string; taxId: string }[] = [];
    for (const r of rows) {
      if (!receiptTaxIdAllowed(r.entity_type_code, allow)) continue;
      try {
        sellers.push({ sellerOrderId: r.id, taxId: decrypt(r.tax_identifier_ciphertext) });
      } catch {
        // Undecryptable (rotated key): leave it off the receipt.
      }
    }
    return { sellers };
  }

  async detail(scope: OrderScope, orderId: string) {
    const o = await this.db.one(
      `select o.*, o.public_number::text as number, ofs.grand_total::text as grand_total, ofs.product_gross_amount::text as gross_subtotal, ofs.discount_total::text as discount_total, ofs.product_net_amount::text as subtotal,
              ofs.shipping_total::text as shipping_total, ofs.tax_total::text as tax_total,
              ofs.platform_commission_total::text as commission_total, ofs.calculation_breakdown->'tax' as tax_info,
              coalesce(up.display_name, u.email::text) as customer_name, u.email::text as customer_email, up.phone as customer_phone,
              public.order_display_status(o.id) as display_status
         from public.orders o
         join public.users u on u.id = o.customer_id
         left join public.user_profiles up on up.user_id = u.id
         left join public.order_financial_snapshots ofs on ofs.order_id = o.id
        where o.id::text = $1 or o.public_number::text = $1`,
      [parseOrderRef(orderId)],
    );
    if (!o) throw notFound('Pedido');
    if (scope.kind === 'customer' && o.customer_id !== scope.userId) throw notFound('Pedido');
    const sellerFilter = scope.kind === 'seller' ? scope.sellerId : null;
    if (sellerFilter) {
      const own = await this.db.one(`select 1 from public.seller_orders where order_id = $1 and seller_id = $2`, [o.id, sellerFilter]);
      if (!own) throw notFound('Pedido');
    }
    const [address, sellerOrders, items, shipments, payment] = await Promise.all([
      this.db.one(`select * from public.order_address_snapshots where order_id = $1 and address_type = 'SHIPPING'`, [o.id]),
      this.db.many(
        `select so.id, so.public_number, so.seller_id, so.lifecycle_status, so.fulfillment_status, s.slug, coalesce(ssp.display_name, s.slug) as name,
                ssp.support_phone, ssp.support_email,
                case when snap.seller_order_id is not null then snap.legal_name else slp.legal_name end as legal_name,
                case when snap.seller_order_id is not null then snap.entity_type_code else slp.entity_type_code end as entity_type_code,
                case when snap.seller_order_id is not null then snap.registration_country_code else slp.registration_country_code end as registration_country_code,
                sofs.customer_total::text as total, sofs.product_net_amount::text as subtotal, sofs.shipping_amount::text as shipping,
                sofs.tax_amount::text as tax, sofs.platform_commission_total::text as commission, sofs.seller_entitlement_estimate::text as seller_net,
                sofs.product_gross_amount::text as gross_subtotal, sofs.discount_total::text as discount,
                (select string_agg(pc.code::text, ', ') from public.order_promotion_snapshots ops join public.promotion_codes pc on pc.id = ops.promotion_code_id
                  where ops.order_id = so.order_id and ops.application_snapshot->>'sellerId' = so.seller_id::text) as coupon,
                sofs.referral_commission_total::text as affiliate,
                osg.id as shipping_group_id, osg.service_name, osg.carrier_name, osg.service_token, osg.customer_shipping_amount::text as shipping_amount,
                exists (select 1 from public.order_shipping_groups g where g.seller_order_id = so.id and g.service_token = $3) as seller_free_shipping,
                osg.estimated_days, osg.shipping_provider_code, org.city as origin_city, org.region as origin_region, org.country_code as origin_country,
                org.line1 as origin_line1, org.line2 as origin_line2, org.postal_code as origin_postal_code, pl.hours as pickup_hours, pl.instructions as pickup_instructions,
                ${CANCELLABLE_SQL('so', 'o')} as cancellable
           from public.seller_orders so join public.orders o on o.id = so.order_id join public.sellers s on s.id = so.seller_id
           left join public.seller_store_profiles ssp on ssp.seller_id = s.id
           left join public.seller_legal_profiles slp on slp.seller_id = s.id
           left join public.nx_seller_order_legal_snapshots snap on snap.seller_order_id = so.id
           left join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
           left join lateral (select * from public.order_shipping_groups g where g.seller_order_id = so.id order by g.created_at limit 1) osg on true
           left join public.seller_ship_from_addresses sfa on sfa.id = osg.ship_from_address_id
           -- The address of the day of the purchase: it doesn't move when the store changes its own.
           left join lateral (
             select x.* from jsonb_to_record(osg.ship_from_snapshot) as x(city text, region text, country_code text, line1 text, line2 text, postal_code text) where x.country_code is not null
             union all
             select sfa.city, sfa.region, sfa.country_code, sfa.line1, sfa.line2, sfa.postal_code where osg.ship_from_snapshot->>'country_code' is null) org on true
           left join lateral (select to_jsonb(il)->>'pickup_hours' as hours, to_jsonb(il)->>'pickup_instructions' as instructions from public.inventory_locations il
                               where il.ship_from_address_id = osg.ship_from_address_id and il.status = 'ACTIVE' order by il.fulfillment_priority limit 1) pl on true
          where so.order_id = $1 and ($2::uuid is null or so.seller_id = $2)
          order by so.created_at`,
        [o.id, sellerFilter, SELLER_FREE_SHIPPING],
      ),
      this.db.many(
        `select oi.id, oi.seller_order_id, oi.product_id, oi.variant_id, oi.quantity::int as quantity,
                oi.fulfilled_quantity::int as fulfilled, oi.shipped_quantity::int as shipped, oi.delivered_quantity::int as delivered,
                ois.product_title, ois.variant_title, ois.sku, ois.variant_attributes, p.slug,
                oifs.unit_price::text as unit_price, oifs.product_net_amount::text as line_total, oifs.tax_amount::text as tax,
                (select pm.asset_id from public.product_media pm where pm.product_id = oi.product_id order by pm.is_primary desc, pm.sort_order limit 1) as image_id,
                exists (select 1 from public.product_reviews r where r.order_item_id = oi.id) as reviewed
           from public.order_items oi
           left join public.order_item_snapshots ois on ois.order_item_id = oi.id
           left join public.order_item_financial_snapshots oifs on oifs.order_item_id = oi.id
           left join public.products p on p.id = oi.product_id
          where oi.order_id = $1 and ($2::uuid is null or oi.seller_id = $2)
          order by oi.created_at`,
        [o.id, sellerFilter],
      ),
      this.db.many(
        `select sh.id, sh.public_number, sh.seller_order_id, sh.status, sh.shipped_at, sh.delivered_at, sh.picked_up_at, sh.actual_carrier_code, sh.pickup_code, sh.actual_carrier_name,
                (to_jsonb(sh)->>'pickup_deadline')::timestamptz as pickup_deadline, coalesce((to_jsonb(sh)->>'pickup_extensions')::int, 0) as pickup_extensions, sh.actual_service_name,
                sh.shipping_provider_code,
                st.id as tracking_id, st.tracking_number, st.tracking_url, st.carrier_code, st.current_status, st.provider_tracking_id, st.source_code,
                fa.city as from_city, fa.country_code as from_country, ta.city as to_city, ta.country_code as to_country,
                lb.provider_label_url as label_url, lb.actual_cost_amount::text as label_cost, lb.currency_code as label_currency,
                lb.provider_messages->>'commercial_invoice_url' as invoice_url, (lb.provider_messages->>'test')::boolean as label_test,
                coalesce((select json_agg(json_build_object('status', te.normalized_status, 'at', te.event_at, 'detail', te.status_detail,
                                                            'city', te.location_city, 'substatus', te.provider_substatus) order by te.event_at)
                            from public.tracking_events te where te.tracking_id = st.id), '[]') as events
           from public.shipments sh left join public.shipment_trackings st on st.shipment_id = sh.id
           left join public.shipment_address_snapshots fa on fa.shipment_id = sh.id and fa.address_type = 'FROM'
           left join public.shipment_address_snapshots ta on ta.shipment_id = sh.id and ta.address_type = 'TO'
           left join lateral (select * from public.shipping_labels l where l.shipment_id = sh.id and l.status = 'PURCHASED' order by l.purchased_at desc limit 1) lb on true
          where sh.order_id = $1 and ($2::uuid is null or sh.seller_id = $2) and sh.status <> 'CANCELLED'
          order by sh.created_at`,
        [o.id, sellerFilter],
      ),
      this.db.one(
        `select p.public_number, p.status, p.provider_code, p.captured_amount::text as captured, p.paid_at,
                (select pi.sanitized_metadata from public.payment_provider_intents pi where pi.payment_id = p.id order by pi.created_at desc limit 1) as meta
           from public.payments p where p.order_id = $1 order by p.created_at desc limit 1`,
        [o.id],
      ),
    ]);

    const pickup = (await this.settings?.get('shipping.pickup')) ?? DEFAULT_STORE_PICKUP;
    const cancellations = await this.cancellations.forOrder(o.id, scope.kind === 'admin' ? 'staff' : scope.kind);
    const activity = await this.orderActivity(scope, o.id, sellerFilter);
    // Only the requesting store's cancellations (sellerOrders is already scoped to it).
    const ownIds = new Set(sellerOrders.map((so: any) => so.id));
    const scopedCancellations = Object.fromEntries(Object.entries(cancellations).filter(([soId]) => ownIds.has(soId)));
    const history = await this.orderHistory(scope, o, sellerOrders, scopedCancellations, activity.issues);
    // Store pickup only: once shipped, what the seller actually registered decides (a pickup order sent
    // with a carrier or a label keeps the carrier steps); before that, what the buyer chose at checkout.
    const pickupOnly = shipments.length > 0
      ? shipments.every((s: any) => s.actual_carrier_code === 'PICKUP')
      : sellerOrders.length > 0 && sellerOrders.every((so: any) => so.service_token === 'PICKUP');
    // Same rule for a pickup point («Hub»); its package holds the codes, the place and the deadline.
    const viaHub = sellerOrders.some((so: any) => so.service_token === HUB_SERVICE);
    const hubPackages = viaHub && this.hubDelivery ? await this.hubDelivery.forOrder(o.id, scope.kind) : new Map();
    const hubOnly = viaHub && (shipments.length > 0 ? shipments.every((s: any) => s.actual_carrier_code === HUB_CARRIER) : sellerOrders.every((so: any) => so.service_token === HUB_SERVICE));
    const timeline = this.buildTimeline(o, shipments, preparedAt(history), pickupOnly, hubOnly);
    // A seller only sees its own part of a multi-store order: its seller-order totals,
    // never the whole basket, and no payment instrument details.
    const sum = (k: string) => fromMinor(sellerOrders.reduce((acc: bigint, so: any) => acc + BigInt(toMinor(so[k] ?? 0)), 0n));
    const showCommission = await this.seesCommission(scope);
    const totals =
      scope.kind === 'seller'
        ? { subtotal: sum('gross_subtotal'), discount: sum('discount'), shipping: sum('shipping'), tax: sum('tax'), total: sum('total'), commission: showCommission ? sum('commission') : undefined, affiliate: sum('affiliate') }
        : { subtotal: o.gross_subtotal ?? o.subtotal, discount: o.discount_total ?? '0', shipping: o.shipping_total, tax: o.tax_total, total: o.grand_total, commission: scope.kind === 'customer' ? undefined : o.commission_total,
            affiliate: scope.kind === 'customer' ? undefined : sum('affiliate') };
    const paymentView = !payment
      ? null
      : scope.kind === 'seller'
        ? { status: payment.status, paidAt: payment.paid_at }
        : { number: paymentRef(payment.public_number), status: payment.status, method: payment.meta?.method ?? 'CARD', brand: payment.meta?.brand, last4: payment.meta?.last4, paidAt: payment.paid_at,
            amountHtg: payment.meta?.amountHtg }; // MonCash: what was charged in gourdes
    return {
      id: o.id,
      number: orderRef(o.number),
      placedAt: o.placed_at,
      paidAt: o.paid_at,
      status: o.display_status,
      lifecycleStatus: o.lifecycle_status,
      paymentStatus: o.payment_status,
      fulfillmentStatus: o.fulfillment_status,
      currency: o.currency_code,
      tax: o.tax_info ? { name: o.tax_info.code ?? 'Tax', rate: o.tax_info.rate != null ? Number(o.tax_info.rate) : null, country: o.tax_info.country ?? null } : null,
      totals,
      // Approximate amount in the buyer's local currency at the day's rate when the order was placed (charged in `currency`).
      localEquivalent: await orderFxSnapshot(this.db, o.id),
      customer: { id: o.customer_id, name: o.customer_name, email: scope.kind === 'customer' ? o.customer_email : maskEmail(o.customer_email, scope.kind), phone: o.customer_phone },
      shippingAddress: address
        ? { recipientName: address.recipient_name, line1: address.line1, line2: address.line2, city: address.city, region: address.region, postalCode: address.postal_code, countryCode: address.country_code, phone: address.phone }
        : null,
      payment: paymentView,
      sellerOrders: sellerOrders.map((so: any) => ({
        id: so.id,
        number: `V-${so.public_number}`,
        seller: { id: so.seller_id, slug: so.slug, name: so.name, phone: so.support_phone, email: so.support_email ?? null, legal: sellerLegal(so) },
        lifecycleStatus: so.lifecycle_status,
        fulfillmentStatus: so.fulfillment_status,
        cancellation: cancellations[so.id] ?? null,
        // Cancellable now (nothing shipped, no label/refund/return) and no request open.
        canCancel: !!so.cancellable && !['REQUESTED', 'APPROVED', 'REFUNDED'].includes(cancellations[so.id]?.status),
        cancelNeedsApproval: so.fulfillment_status !== 'UNFULFILLED',
        // Ready at the store and not collected yet: cancelling it undoes the sale, and once it is late the store can do it.
        ...(() => {
          const waiting = shipments.filter((s: any) => s.seller_order_id === so.id && waitingPickup(s));
          return { pickupWaiting: waiting.length > 0, pickupLate: waiting.length > 0 && waiting.every((s: any) => s.pickup_deadline && new Date(s.pickup_deadline) <= new Date()) };
        })(),
        coupon: so.coupon ?? null,
        totals: { subtotal: so.gross_subtotal ?? so.subtotal, discount: so.discount ?? '0', shipping: so.shipping, tax: so.tax, total: so.total, commission: showCommission ? so.commission : undefined,
          affiliate: scope.kind === 'customer' ? undefined : so.affiliate,
          sellerNet: scope.kind === 'customer' ? undefined : fromMinor(toMinor(so.seller_net) - toMinor(so.affiliate ?? 0)) },
        shippingMethod: { name: so.service_name, carrier: so.carrier_name, code: so.service_token, provider: so.shipping_provider_code ?? 'MARKETPLACE', sellerArrangedFree: so.seller_free_shipping, amount: so.shipping_amount, estimatedDays: so.estimated_days },
        // The street is only shared for store pickup, where the buyer has to go to it; otherwise city/country is enough.
        origin: so.origin_country
          ? { city: so.origin_city, region: so.origin_region, countryCode: so.origin_country,
              ...(so.service_token === 'PICKUP' ? { line1: so.origin_line1, line2: so.origin_line2, postalCode: so.origin_postal_code, hours: so.pickup_hours, instructions: so.pickup_instructions } : {}) }
          : null,
        hub: hubPackages.get(so.id) ?? null,
        items: items
          .filter((i: any) => i.seller_order_id === so.id)
          .map((i: any) => ({
            id: i.id,
            productId: i.product_id,
            slug: i.slug,
            title: i.product_title,
            variantTitle: i.variant_title,
            sku: i.sku,
            attributes: i.variant_attributes,
            quantity: i.quantity,
            fulfilled: i.fulfilled,
            shipped: i.shipped,
            delivered: i.delivered,
            unitPrice: i.unit_price,
            lineTotal: i.line_total,
            imageUrl: i.image_id ? mediaUrl(i.image_id) : null,
            reviewed: i.reviewed,
          })),
        shipments: shipments
          .filter((s: any) => s.seller_order_id === so.id)
          .map((s: any) => ({
            id: s.id,
            number: `ENV-${s.public_number}`,
            status: s.status,
            carrier: s.actual_carrier_name,
            service: s.actual_service_name,
            provider: s.shipping_provider_code,
            from: { city: s.from_city, countryCode: s.from_country },
            to: { city: s.to_city, countryCode: s.to_country },
            toCity: s.to_city,
            automaticTracking: !!s.provider_tracking_id,
            label: scope.kind === 'customer' || !s.label_url ? null : { url: s.label_url, invoiceUrl: s.invoice_url, cost: s.label_cost, currency: s.label_currency, test: !!s.label_test },
            trackingNumber: s.tracking_number,
            ...(() => {
              const l = trackingLink(s);
              return { trackingUrl: l.url, trackingUrlExternal: l.external, trackingHost: l.host };
            })(),
            trackingStatus: s.current_status,
            shippedAt: s.shipped_at,
            // Store pickup: the buyer shows their code at the store and the seller confirms with it.
            storePickup: s.actual_carrier_code === 'PICKUP',
            pickedUpAt: s.picked_up_at,
            // Through a Hub: nobody updates it by hand, only the Hub when it receives it and hands it over.
            viaHub: s.actual_carrier_code === HUB_CARRIER,
            ...(() => {
              const open = waitingPickup(s);
              const deadline = open ? s.pickup_deadline : null;
              return scope.kind === 'customer'
                ? { pickupCode: open ? s.pickup_code : null, pickupDeadline: deadline }
                : { canConfirmPickup: open, pickupDeadline: deadline, canExtendPickup: open && !!deadline && (scope.kind === 'admin' || s.pickup_extensions < pickup.maxExtensions) };
            })(),
            deliveredAt: s.delivered_at,
            events: (s.events ?? []).map((e: any) =>
              s.actual_carrier_code === 'PICKUP'
                ? { ...e, label: PICKUP_LABELS[e.status] ?? TRACKING_LABELS[e.status] ?? e.status, detail: pickupEventDetail(e.detail) }
                : s.actual_carrier_code === HUB_CARRIER
                ? { ...e, label: HUB_LABELS[e.status] ?? TRACKING_LABELS[e.status] ?? e.status }
                : { ...e, label: TRACKING_LABELS[e.status] ?? e.status, ...carrierEventText(e) }),
          })),
      })),
      timeline,
      ...activity,
      history,
    };
  }

  /**
   * What happened to the order, newest first: placed, paid, prepared by the store, cancellation,
   * refunds, returns and completion. Carrier events are added by the client from the shipments.
   * A store only sees the history of its own part of the order.
   */
  private async orderHistory(scope: OrderScope, o: any, sellerOrders: any[], cancellations: Record<string, any>, issues: any[]) {
    const multi = sellerOrders.length > 1 && scope.kind !== 'seller';
    const storeOf = new Map(sellerOrders.map((so: any) => [so.id, so.name]));
    const ids = sellerOrders.map((so: any) => so.id);
    const [orderRows, storeRows, refunds] = await Promise.all([
      this.db.many(
        `select state_dimension as d, from_status as f, to_status as t, changed_at as at from public.order_state_history
          where order_id = $1 and state_dimension in ('PAYMENT','LIFECYCLE') order by changed_at`,
        [o.id],
      ),
      this.db.many(
        `select seller_order_id as so, state_dimension as d, from_status as f, to_status as t, changed_at as at from public.seller_order_state_history
          where seller_order_id = any($1::uuid[]) and state_dimension in ('FULFILLMENT','LIFECYCLE') order by changed_at`,
        [ids],
      ),
      this.db.many(
        `select f.refund_amount::text as amount, f.currency_code, f.status, coalesce(f.completed_at, f.updated_at) as at from public.refunds f
          where f.order_id = $1 and f.status = 'COMPLETED' and ($2::uuid[] is null or f.seller_order_id = any($2::uuid[])) order by f.created_at`,
        [o.id, scope.kind === 'seller' ? ids : null],
      ).catch(() => [] as any[]),
    ]);
    const out: { code: string; label: string; detail?: string | null; amount?: string; currency?: string; at: string; tone: 'ok' | 'info' | 'warn' }[] = [];
    const store = (soId: string) => (multi ? storeOf.get(soId) ?? null : null);
    out.push({ code: 'PLACED', label: 'Pedido realizado', at: o.placed_at, tone: 'info' });
    if (scope.kind !== 'seller') {
      for (const r of orderRows) {
        if (r.d === 'PAYMENT' && r.t === 'PAID') out.push({ code: 'PAID', label: 'Pago confirmado', at: r.at, tone: 'ok' });
        if (r.d === 'PAYMENT' && r.t === 'FAILED') out.push({ code: 'PAYMENT_FAILED', label: 'El pago no se pudo completar', at: r.at, tone: 'warn' });
        if (r.d === 'LIFECYCLE' && r.t === 'CANCELLED') out.push({ code: 'CANCELLED', label: 'Pedido cancelado', at: r.at, tone: 'warn' });
        if (r.d === 'LIFECYCLE' && ['COMPLETED', 'CLOSED'].includes(r.t) && !out.some((e) => e.code === 'COMPLETED')) out.push({ code: 'COMPLETED', label: 'Pedido completado', at: r.at, tone: 'ok' });
      }
    } else if (o.paid_at) out.push({ code: 'PAID', label: 'Pago confirmado', at: o.paid_at, tone: 'ok' });
    for (const r of storeRows) {
      if (r.d === 'FULFILLMENT' && ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(r.t) && r.f === 'UNFULFILLED')
        out.push({ code: 'PREPARED', label: 'La tienda preparó el pedido', detail: store(r.so), at: r.at, tone: 'info' });
      if (r.d === 'FULFILLMENT' && r.t === 'UNFULFILLED' && r.f && r.f !== 'UNFULFILLED')
        out.push({ code: 'UNPREPARED', label: 'La tienda anuló la preparación', detail: store(r.so), at: r.at, tone: 'warn' });
      if ((scope.kind === 'seller' || multi) && r.d === 'LIFECYCLE' && r.t === 'CANCELLED') out.push({ code: 'CANCELLED', label: multi ? 'Parte del pedido cancelada' : 'Pedido cancelado', detail: store(r.so), at: r.at, tone: 'warn' });
    }
    for (const [soId, c] of Object.entries(cancellations)) {
      if (c.createdAt && c.status !== 'CANCELLED' && c.decidedAt && +new Date(c.decidedAt) - +new Date(c.createdAt) > 1000)
        out.push({ code: 'CANCEL_REQUESTED', label: 'Cancelación solicitada', detail: store(soId), at: c.createdAt, tone: 'warn' });
      else if (c.createdAt && c.status === 'REQUESTED') out.push({ code: 'CANCEL_REQUESTED', label: 'Cancelación solicitada', detail: store(soId), at: c.createdAt, tone: 'warn' });
      if (c.decidedAt && c.status === 'REJECTED') out.push({ code: 'CANCEL_REJECTED', label: 'Cancelación rechazada', detail: store(soId), at: c.decidedAt, tone: 'info' });
    }
    for (const f of refunds) out.push({ code: 'REFUNDED', label: 'Reembolso realizado', amount: f.amount, currency: f.currency_code, at: f.at, tone: 'ok' });
    for (const i of issues)
      if (i.kind === 'RETURN') out.push({ code: 'RETURN', label: 'Devolución solicitada', detail: i.ref, at: i.requestedAt ?? i.at, tone: 'warn' });
    return out.filter((e) => e.at).sort((a, b) => +new Date(b.at) - +new Date(a.at));
  }

  /**
   * Real incidents and conversations of an order for the "Incidencias y mensajes" card:
   * returns, problem reports (buyer and staff only), bank disputes (store and staff only)
   * and the buyer-store conversations about the order.
   */
  private async orderActivity(scope: OrderScope, orderId: string, sellerId: string | null) {
    const [returns, tickets, disputes, conversations] = await Promise.all([
      this.db.many(
        `select rr.id, rr.public_number, rr.status, rr.seller_id, rr.requested_at, coalesce(rr.updated_at, rr.requested_at) as at
           from public.return_requests rr where rr.order_id = $1 and ($2::uuid is null or rr.seller_id = $2) order by rr.requested_at desc limit 20`,
        [orderId, sellerId],
      ),
      scope.kind === 'seller'
        ? Promise.resolve([])
        : this.db.many(
            `select t.id, t.public_number, t.status, t.subject, t.updated_at as at from public.support_tickets t
              where t.order_id = $1 and ($2::uuid is null or t.requester_user_id = $2) order by t.created_at desc limit 20`,
            [orderId, scope.kind === 'customer' ? scope.userId : null],
          ),
      scope.kind === 'customer'
        ? Promise.resolve([])
        : this.db.many(`select d.id, d.status, d.reason_code, d.disputed_amount::text as amount, d.currency_code, d.updated_at as at from public.payment_disputes d where d.order_id = $1 order by d.created_at desc limit 10`, [orderId]),
      this.db.many(
        `select c.id, c.status, c.seller_id, coalesce(ssp.display_name, s.slug) as store, coalesce(c.last_message_at, c.created_at) as at,
                (select count(*) from public.conversation_messages m where m.conversation_id = c.id and m.status = 'SENT')::int as messages,
                ${scope.kind === 'customer' ? `(select count(*) from public.conversation_messages m
                   where m.conversation_id = c.id and m.status = 'SENT' and m.sender_user_id is distinct from $3
                     and m.sequence_number > coalesce((select lr.sequence_number from public.conversation_participants cp
                                                        join public.conversation_messages lr on lr.id = cp.last_read_message_id
                                                       where cp.conversation_id = c.id and cp.user_id = $3), 0))::int` : 'null::int'} as unread
           from public.conversations c left join public.sellers s on s.id = c.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where c.order_id = $1 and ($2::uuid is null or c.seller_id = $2) and c.status <> 'ARCHIVED'
          order by coalesce(c.last_message_at, c.created_at) desc limit 10`,
        scope.kind === 'customer' ? [orderId, sellerId, scope.userId] : [orderId, sellerId],
      ),
    ]);
    return {
      issues: [
        ...returns.map((r: any) => ({ kind: 'RETURN', id: r.id, ref: returnRef(r.public_number), sellerId: r.seller_id, status: r.status, statusLabel: RETURN_LABELS[r.status] ?? r.status, open: RETURN_OPEN.includes(r.status), at: r.at, requestedAt: r.requested_at })),
        ...tickets.map((r: any) => ({ kind: 'TICKET', id: r.id, ref: ticketRef(r.public_number), title: r.subject, status: r.status, statusLabel: TICKET_LABELS[r.status] ?? r.status, open: !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(r.status), at: r.at })),
        ...disputes.map((r: any) => ({ kind: 'DISPUTE', id: r.id, status: r.status, statusLabel: DISPUTE_OPEN.includes(r.status) ? 'Abierta' : 'Cerrada', amount: r.amount, currency: r.currency_code, open: DISPUTE_OPEN.includes(r.status), at: r.at })),
      ],
      conversations: conversations.map((c: any) => ({ id: c.id, sellerId: c.seller_id, store: c.store, lastMessageAt: c.at, messages: c.messages, unread: c.unread })),
    };
  }

  private buildTimeline(o: any, shipments: any[], prepared: string | null, pickupOnly = false, hubOnly = false) {
    const isPrepared = ['FULFILLED', 'PARTIALLY_FULFILLED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(o.fulfillment_status);
    // A step can be reached without a known date (`at` null): it is marked, but shows no date.
    const steps: { code: string; label: string; at: any; reached?: boolean }[] = [
      { code: 'CONFIRMED', label: 'Pedido confirmado', at: o.paid_at },
      { code: 'PREPARING', label: 'Preparando', at: isPrepared ? prepared : null, reached: isPrepared },
      { code: 'SHIPPED', label: 'Enviado', at: shipments.find((s) => s.shipped_at)?.shipped_at ?? null },
      { code: 'OUT_FOR_DELIVERY', label: 'En ruta', at: null as any },
      { code: 'DELIVERED', label: 'Entregado', at: shipments.length && shipments.every((s) => s.delivered_at) ? shipments[shipments.length - 1].delivered_at : null },
    ];
    // «En ruta» starts when the carrier has the package, not when its label is bought. A package collected at the
    // store or at a Hub does not travel to the buyer: there this step only means that it can be collected.
    const moving = shipments
      .flatMap((s) => (s.events ?? []).filter((e: any) => (['PICKUP', HUB_CARRIER].includes(s.actual_carrier_code) ? e.status === 'OUT_FOR_DELIVERY' : isPackageMoving(e))))
      .sort((a: any, b: any) => +new Date(a.at) - +new Date(b.at))[0];
    if (moving) steps[3].at = moving.at;
    if (steps[4].at && !steps[3].at) steps[3].at = steps[4].at;
    let current = 0;
    steps.forEach((s, i) => (s.at || s.reached) && (current = i));
    const all = steps.map(({ reached, ...s }, i) => ({ ...s, done: !!s.at || !!reached || i < current }));
    if (hubOnly) {
      const labels: Record<string, string> = { SHIPPED: 'En camino al Hub', OUT_FOR_DELIVERY: 'Listo para retirar', DELIVERED: 'Retirado' };
      return { steps: all.map((s) => ({ ...s, label: labels[s.code] ?? s.label })), current: steps[current].code };
    }
    if (!pickupOnly) return { steps: all, current: steps[current].code };
    // Pickup: confirmed → preparing → ready for pickup → picked up (no "on the way" step).
    const pickupSteps = all
      .filter((s) => s.code !== 'OUT_FOR_DELIVERY')
      .map((s) => (s.code === 'SHIPPED' ? { ...s, label: 'Listo para retirar' } : s.code === 'DELIVERED' ? { ...s, label: 'Retirado' } : s));
    return { steps: pickupSteps, current: steps[current].code === 'OUT_FOR_DELIVERY' ? 'SHIPPED' : steps[current].code };
  }

  // ------------------------------------------------------------------ fulfillment (seller)
  private async sellerOrderFor(sellerId: string, sellerOrderId: string, c: PoolClient) {
    const so = await this.db.one(
      `select so.*, o.lifecycle_status as order_lifecycle from public.seller_orders so join public.orders o on o.id = so.order_id
        where so.id = $1 for update of so`,
      [sellerOrderId],
      c,
    );
    if (!so || so.seller_id !== sellerId) throw notFound('Pedido');
    if (['CANCELLED', 'CLOSED'].includes(so.lifecycle_status)) throw conflict('ORDER_CLOSED', 'El pedido está cerrado o cancelado.');
    const cancel = await this.db.one(`select status from public.nx_order_cancellations where seller_order_id = $1 and status in ('REQUESTED','APPROVED','REFUNDED')`, [so.id], c);
    if (cancel?.status === 'REQUESTED') throw conflict('ORDER_CANCELLATION_PENDING', 'El cliente pidió cancelar esta compra: acepta o rechaza la solicitud antes de prepararla o enviarla.');
    if (cancel) throw conflict('ORDER_CANCELLED', 'Esta compra fue cancelada: no la prepares ni la envíes.');
    return so;
  }

  /** Creates and confirms a fulfillment for all remaining quantities ("Preparar pedido"). */
  async prepare(sellerId: string, sellerOrderId: string, actorUserId: string) {
    await this.db.tx(async (c) => {
      const so = await this.sellerOrderFor(sellerId, sellerOrderId, c);
      const groups = await this.db.many(`select id from public.order_shipping_groups where seller_order_id = $1`, [so.id], c);
      let created = 0;
      for (const g of groups) {
        const remaining = await this.db.many(
          `select oi.id, (oi.quantity - oi.cancelled_quantity
                    - coalesce((select sum(fi.quantity) from public.fulfillment_items fi join public.fulfillments f on f.id = fi.fulfillment_id
                                 where fi.order_item_id = oi.id and f.status <> 'CANCELLED'), 0))::int as qty
             from public.order_items oi
             join public.order_shipping_group_items gi on gi.order_item_id = oi.id and gi.order_shipping_group_id = $1`,
          [g.id],
          c,
        );
        const todo = remaining.filter((r: any) => r.qty > 0);
        if (!todo.length) continue;
        const f = await this.db.one(
          `insert into public.fulfillments (order_id, seller_order_id, seller_id, order_shipping_group_id, status, created_by_user_id, correlation_id)
           values ($1,$2,$3,$4,'DRAFT',$5,$6) returning id`,
          [so.order_id, so.id, sellerId, g.id, actorUserId, randomUUID()],
          c,
        );
        for (const r of todo)
          await this.db.exec(`insert into public.fulfillment_items (fulfillment_id, order_item_id, quantity) values ($1,$2,$3)`, [f!.id, r.id, r.qty], c);
        await this.db.exec(`select public.confirm_fulfillment($1)`, [f!.id], c);
        created++;
      }
      if (!created) throw conflict('NOTHING_TO_PREPARE', 'Este pedido ya fue preparado.');
      await this.db.exec(
        `update public.seller_orders set lifecycle_status = 'PROCESSING', processing_started_at = coalesce(processing_started_at, now())
          where id = $1 and lifecycle_status = 'NEW'`,
        [so.id],
        c,
      ).catch(() => undefined);
    });
    return { ok: true };
  }

  /** Packs ready fulfillments into a shipment, registers tracking and dispatches it. */
  /**
   * Ships a prepared seller order.
   * - LABEL: buys a Shippo label for every pending shipment (groups paid with a Shippo rate).
   * - MANUAL: the seller enters carrier + tracking (any carrier, or own delivery / pickup).
   * Shipment rows are created once; a failed label purchase can be retried safely.
   */
  async ship(
    sellerId: string,
    sellerOrderId: string,
    actorUserId: string,
    input: { mode?: 'LABEL' | 'MANUAL'; carrierCode?: string; carrierName?: string; trackingNumber?: string; trackingUrl?: string },
  ) {
    const { pending, mode, hub } = await this.db.tx(async (c) => {
      const so = await this.sellerOrderFor(sellerId, sellerOrderId, c);
      // Bought with delivery at a Hub: the parcel goes there with its box code, and with nothing else.
      const viaHub = !!(await this.db.one(`select 1 from public.order_shipping_groups where seller_order_id = $1 and service_token = $2 limit 1`, [so.id, HUB_SERVICE], c));
      const hub = viaHub ? await this.hubDelivery!.toShip(so.id, c) : null;
      const fulfillments = await this.db.many(
        `select f.id, f.order_shipping_group_id from public.fulfillments f
          where f.seller_order_id = $1 and f.status in ('READY','PARTIALLY_PACKED')
            and not exists (select 1 from public.shipments s where s.fulfillment_id = f.id and s.status <> 'CANCELLED')`,
        [so.id],
        c,
      );
      const to = await this.db.one(`select * from public.order_address_snapshots where order_id = $1 and address_type = 'SHIPPING'`, [so.order_id], c);
      const customer = await this.db.one(`select u.email::text as email from public.orders o join public.users u on u.id = o.customer_id where o.id = $1`, [so.order_id], c);
      if (hub) Object.assign(to, hubAddress(hub.hub, to));
      for (const f of fulfillments) {
        const g = await this.db.one(`select * from public.order_shipping_groups where id = $1`, [f.order_shipping_group_id], c);
        const from = await this.db.one(
          `select a.*, coalesce(ssp.support_email, u.email::text) as contact_email
             from public.seller_ship_from_addresses a join public.sellers s on s.id = a.seller_id join public.users u on u.id = s.owner_user_id
             left join public.seller_store_profiles ssp on ssp.seller_id = s.id where a.id = $1`,
          [g.ship_from_address_id],
          c,
        );
        // The buyer goes to the address of the purchase, even if the store changed its own since then. Labels need the current one.
        if (from && g.service_token === STORE_PICKUP && g.ship_from_snapshot?.line1)
          for (const k of ['contact_name', 'company_name', 'line1', 'line2', 'city', 'region', 'postal_code', 'country_code', 'phone']) from[k] = g.ship_from_snapshot[k] ?? null;
        const sh = await this.db.one(
          `insert into public.shipments (fulfillment_id, seller_order_id, order_id, seller_id, order_shipping_group_id, shipping_provider_code,
                   requested_carrier_code, requested_service_token, requested_service_name, actual_carrier_code, actual_carrier_name,
                   actual_service_token, actual_service_name, correlation_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,$10,$8,$9,$11) returning id`,
          [f.id, so.id, so.order_id, sellerId, g.id, g.shipping_provider_code ?? 'MARKETPLACE', g.carrier_code, g.service_token, g.service_name,
           g.carrier_name, randomUUID()],
          c,
        );
        const shipmentId = sh!.id;
        await this.db.exec(
          `insert into public.shipment_address_snapshots (shipment_id, address_type, recipient_name, company_name, line1, line2, city, region, postal_code, country_code, phone, email)
           values ($1,'FROM',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [shipmentId, from.contact_name, from.company_name, from.line1, from.line2, from.city, from.region, from.postal_code, from.country_code, from.phone, from.contact_email],
          c,
        );
        await this.db.exec(
          `insert into public.shipment_address_snapshots (shipment_id, address_type, recipient_name, company_name, line1, line2, city, region, postal_code, country_code, phone, email)
           values ($1,'TO',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [shipmentId, to.recipient_name, to.company_name, to.line1, to.line2, to.city, to.region, to.postal_code, to.country_code, to.phone, hub ? null : customer?.email],
          c,
        );
        const pkgSrc = await this.db.one(
          `select cp.* from public.checkout_packages cp join public.checkout_package_plans pp on pp.id = cp.package_plan_id
            where pp.fulfillment_group_id = $1 and pp.status = 'READY' order by cp.package_sequence limit 1`,
          [g.source_checkout_fulfillment_group_id],
          c,
        );
        const pkg = await this.db.one(
          `insert into public.shipment_packages (shipment_id, package_sequence, weight_value, weight_unit, length_value, width_value, height_value,
                   dimension_unit, declared_value_amount, declared_value_currency)
           values ($1,1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [shipmentId, pkgSrc?.weight_value ?? 1, pkgSrc?.weight_unit ?? 'kg', pkgSrc?.length_value ?? 30, pkgSrc?.width_value ?? 20,
           pkgSrc?.height_value ?? 10, pkgSrc?.dimension_unit ?? 'cm', pkgSrc?.declared_value_amount ?? null, pkgSrc?.declared_value_currency ?? null],
          c,
        );
        const fitems = await this.db.many(`select order_item_id, quantity from public.fulfillment_items where fulfillment_id = $1`, [f.id], c);
        for (const fi of fitems)
          await this.db.exec(
            `insert into public.shipment_package_items (shipment_package_id, shipment_id, order_item_id, quantity) values ($1,$2,$3,$4)`,
            [pkg!.id, shipmentId, fi.order_item_id, fi.quantity],
            c,
          );
        await this.db.exec(`select public.mark_shipment_ready($1)`, [shipmentId], c);
      }
      const ready = await this.db.many<{ id: string; shipping_provider_code: string; from_city: string; seller_free_shipping: boolean }>(
        `select sh.id, sh.shipping_provider_code, sa.city as from_city,
                ($2 in (sh.requested_service_token, g.service_token)) is true as seller_free_shipping
           from public.shipments sh join public.order_shipping_groups g on g.id = sh.order_shipping_group_id
           left join public.shipment_address_snapshots sa on sa.shipment_id = sh.id and sa.address_type = 'FROM'
          where sh.seller_order_id = $1 and sh.status in ('READY_TO_SHIP','LABEL_CREATED')
            and not exists (select 1 from public.shipment_trackings st where st.shipment_id = sh.id)
          order by sh.created_at`,
        [so.id, SELLER_FREE_SHIPPING],
        c,
      );
      if (!ready.length && !fulfillments.length) throw conflict('NOTHING_TO_SHIP', 'Primero marca el pedido como "En preparación".');
      if (hub) return { pending: ready, mode: 'MANUAL' as const, hub };
      const sellerFree = ready.some((shipment) => shipment.seller_free_shipping);
      if (input.mode === 'LABEL' && sellerFree) throw sellerFreeShippingLabelError();
      if (sellerFree && input.carrierCode === 'PICKUP') {
        throw badRequest('SELLER_FREE_SHIPPING_REQUIRES_DELIVERY', 'El comprador eligió entrega a domicilio. Selecciona una transportadora o entrega propia.');
      }
      const usePlatformLabel = !sellerFree && this.shipping.shippoEnabled && ready.some((shipment) => shipment.shipping_provider_code === 'SHIPPO');
      return { pending: ready, mode: input.mode ?? (usePlatformLabel ? 'LABEL' : 'MANUAL'), hub: null };
    });

    const results: any[] = [];
    if (hub) {
      for (const [i, p] of pending.entries()) {
        // One box even when its products left from several shelves: the other shipments repeat its code.
        const tracking = i ? `${boxCodeText(hub.boxCode)}/${i + 1}` : boxCodeText(hub.boxCode);
        await this.db.tx(async (c) => {
          await this.db.exec(`update public.shipments set actual_carrier_code = $2, actual_carrier_name = $3 where id = $1`, [p.id, HUB_CARRIER, hub.hub.name], c);
          await this.db.exec(`select public.register_external_tracking($1,$2,$3,$4,null,'EXTERNAL_MANUAL')`, [p.id, p.shipping_provider_code ?? 'MARKETPLACE', HUB_CARRIER, tracking], c);
          await this.db.exec(`select public.dispatch_shipment($1)`, [p.id], c);
          const tr = await this.db.one(`select id from public.shipment_trackings where shipment_id = $1 order by created_at desc limit 1`, [p.id], c);
          await this.trackingEvent(c, tr!.id, 'IN_TRANSIT', 'La tienda envió el paquete al Hub.', p.from_city, { sellerUserId: actorUserId });
          await this.hubDelivery!.markSent(hub.id, actorUserId, c);
        });
        results.push({ shipmentId: p.id, trackingNumber: tracking, carrier: hub.hub.name });
      }
      this.mail.fire(() => this.mail.sellerOrderShipped(sellerOrderId));
      this.mail.fire(() => this.hubDelivery!.tellIncoming(hub.id));
      return { ok: true, mode, shipments: results };
    }
    for (const p of pending) {
      if (mode === 'LABEL') {
        const label = await this.shipping.buyLabel(p.id);
        await this.db.tx(async (c) => {
          await this.db.exec(`select public.dispatch_shipment($1)`, [p.id], c);
        });
        await this.settlement.settle(p.id, actorUserId);
        results.push({ shipmentId: p.id, ...label });
      } else {
        const carrier = CARRIERS.find((x) => x.code === input.carrierCode);
        if (!carrier) throw badRequest('CARRIER_INVALID', 'Selecciona una transportadora válida.');
        const carrierName = carrier.code === 'OTHER' ? input.carrierName?.trim() : carrier.name;
        if (!carrierName) throw badRequest('CARRIER_NAME_REQUIRED', 'Indica el nombre de la transportadora.');
        const internal = ['OWN_DELIVERY', 'PICKUP'].includes(carrier.code);
        const tracking = input.trackingNumber?.trim() || (internal ? `NX-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1e4)}` : '');
        if (!tracking) throw badRequest('TRACKING_REQUIRED', 'Indica el número de guía de la transportadora.');
        // Known carriers: the link is derived from the tracking number. Others: https only.
        let trackingUrl: string | null = null;
        if (isKnownCarrier(carrier.code)) trackingUrl = carrierTrackingUrl(carrier.code, tracking);
        else if (input.trackingUrl?.trim()) {
          trackingUrl = safeExternalUrl(input.trackingUrl);
          if (!trackingUrl) throw badRequest('TRACKING_URL_INVALID', 'El enlace de rastreo debe ser una dirección https válida.');
        }
        const provider = this.shipping.manualTrackingProvider(carrier.code);
        if (!internal) {
          // A guide number belongs to one parcel: it can't be reused for another shipment.
          const reused = await this.db.one(
            `select 1 from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id
              where upper(st.tracking_number) = upper($1) and st.shipment_id <> $2 and sh.status <> 'CANCELLED' limit 1`,
            [tracking, p.id],
          );
          if (reused) throw conflict('TRACKING_NUMBER_IN_USE', 'Ese número de guía ya está registrado en otro envío.');
        }
        await this.db.tx(async (c) => {
          await this.db.exec(
            `update public.shipments set actual_carrier_code = $2, actual_carrier_name = $3 where id = $1`,
            [p.id, carrier.code, carrierName],
            c,
          );
          await this.db.exec(
            `select public.register_external_tracking($1,$2,$3,$4,$5,'EXTERNAL_MANUAL')`,
            [p.id, p.shipping_provider_code ?? 'MARKETPLACE', carrier.code, tracking, trackingUrl],
            c,
          );
          await this.db.exec(`select public.dispatch_shipment($1)`, [p.id], c);
          const tr = await this.db.one(`select id from public.shipment_trackings where shipment_id = $1 order by created_at desc limit 1`, [p.id], c);
          if (carrier.code === STORE_PICKUP) {
            const { collectDays } = (await this.settings?.get('shipping.pickup')) ?? DEFAULT_STORE_PICKUP;
            await this.db.exec(`update public.shipments set pickup_deadline = now() + make_interval(days => $2::int) where id = $1`, [p.id, collectDays], c);
          }
          if (provider) await this.db.exec(`update public.shipment_trackings set provider_tracking_id = $2 where id = $1`, [tr!.id, provider], c);
          await this.trackingEvent(c, tr!.id, 'IN_TRANSIT', carrier.code === 'PICKUP' ? PICKUP_READY_DETAIL : `El vendedor despachó el paquete con ${carrierName}.`, p.from_city, { sellerUserId: actorUserId });
        });
        await this.settlement.settle(p.id, actorUserId);
        if (provider) this.shipping.watchManualTracking(provider, tracking, p.id).catch(() => undefined);
        results.push({ shipmentId: p.id, trackingNumber: tracking, carrier: carrierName });
      }
    }
    this.mail.fire(() => this.mail.sellerOrderShipped(sellerOrderId));
    return { ok: true, mode, shipments: results };
  }

  /** Pulls carrier tracking (Shippo) for one shipment and applies new events. */
  async refreshShipmentTracking(scope: ShipmentActor, shipmentId: string) {
    const s = await this.db.one(
      `select sh.id, sh.seller_id, sh.order_id, o.customer_id, st.id as tracking_id, st.provider_tracking_id
         from public.shipments sh join public.orders o on o.id = sh.order_id
         left join lateral (select * from public.shipment_trackings x where x.shipment_id = sh.id order by x.created_at desc limit 1) st on true
        where sh.id = $1`,
      [shipmentId],
    );
    if (!s) throw notFound('Envío');
    if (scope.kind === 'seller' && s.seller_id !== scope.sellerId) throw notFound('Envío');
    if (scope.kind === 'customer' && s.customer_id !== scope.userId) throw notFound('Envío');
    if (!s.tracking_id || !s.provider_tracking_id) throw conflict('TRACKING_NOT_AUTOMATIC', 'Este envío se actualiza manualmente por el vendedor.');
    const allowTestProgress = scope.kind === 'seller' && scope.userId !== s.customer_id;
    return (await this.syncTracking(s.tracking_id, allowTestProgress)) ?? { applied: 0, delivered: false, status: 'UNCHANGED' };
  }

  /** Applies provider tracking for one tracking row and runs delivery side effects. */
  private async syncTracking(trackingId: string, allowTestProgress = false) {
    const r = await this.shipping.refreshTracking(trackingId, allowTestProgress);
    if (r?.applied) await this.afterTrackingApplied(trackingId, r.delivered);
    return r;
  }

  /** Webhook entry (Shippo `track_updated`). */
  async ingestShippoTrack(payload: any) {
    const data = payload?.data ?? payload;
    const carrier = data?.carrier;
    const number = data?.tracking_number;
    if (!carrier || !number) return { ignored: true };
    const t = await this.db.one(
      `select st.id, st.shipment_id, sh.order_id from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id
        where st.tracking_number = $1 and st.provider_tracking_id = $2 order by st.created_at desc limit 1`,
      [number, carrier],
    );
    if (!t) return { ignored: true };
    const r = await this.shipping.applyTrack(t, await this.shipping.webhookEvents(carrier, number, data));
    if (r.applied) await this.afterTrackingApplied(t.id, r.delivered);
    return { applied: r.applied };
  }

  private async afterTrackingApplied(trackingId: string, delivered: boolean) {
    if (!delivered) return;
    const t = await this.db.one(`select st.shipment_id, sh.order_id from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id where st.id = $1`, [trackingId]);
    if (!t) return;
    await this.db.tx((c) => this.releaseDeliveredFunds(c, t.order_id));
    this.mail.fire(() => this.mail.shipmentDelivered(t.shipment_id));
  }

  /** Background job: refreshes tracking of shipments with automatic (Shippo) tracking. */
  async pollTracking() {
    const rows = await this.shipping.pendingTrackings(25);
    let n = 0;
    for (const r of rows) {
      try {
        const res = await this.syncTracking(r.id);
        if (res?.applied) n++;
      } catch (e: any) {
        this.logger.warn(`Tracking refresh failed for ${r.id}: ${e?.message}`);
      }
    }
    return n;
  }

  /**
   * Store pickup: the seller confirms that the buyer collected the order at the store, with the
   * code the buyer shows (staff may confirm without it). Counts as the delivery: the shipment is
   * delivered, the dispute window starts and the buyer is notified. Wrong codes are limited.
   */
  async confirmPickup(scope: ShipmentActor, shipmentId: string, code?: string) {
    if (scope.kind === 'customer') throw forbidden();
    const entered = (code ?? '').replace(/\D/g, '');
    const r = await this.db.tx(async (c) => {
      const s = await this.db.one(
        `select sh.id, sh.seller_id, sh.order_id, sh.seller_order_id, sh.status, sh.shipped_at, sh.picked_up_at, sh.actual_carrier_code, sh.pickup_code,
                sh.pickup_code_attempts, st.id as tracking_id, st.current_status,
                (exists (select 1 from public.sellers own where own.id = sh.seller_id and own.owner_user_id = o.customer_id)
                 or exists (select 1 from public.seller_members m where m.seller_id = sh.seller_id and m.user_id = o.customer_id and m.status = 'ACTIVE'))
                  as customer_controls_seller
           from public.shipments sh join public.shipment_trackings st on st.shipment_id = sh.id
           join public.orders o on o.id = sh.order_id
          -- Lock order st → sh, the same as updateTracking() and apply_tracking_event(): the opposite
          -- order deadlocked against the buyer's own confirmation (shipment-pickup-postgres.spec.ts P2).
          where sh.id = $1 order by st.created_at desc limit 1 for update of st, sh`,
        [shipmentId],
        c,
      );
      if (!s) throw notFound('Envío');
      if (scope.kind === 'seller' && s.seller_id !== scope.sellerId) throw notFound('Envío');
      if (s.actual_carrier_code !== 'PICKUP') throw conflict('NOT_STORE_PICKUP', 'Este pedido no es de retiro en tienda.');
      if (s.picked_up_at || s.status === 'DELIVERED' || s.current_status === 'DELIVERED') return { applied: false, at: s.picked_up_at };
      if (['RETURNED', 'LOST', 'CANCELLED'].includes(s.status) || s.current_status === 'RETURNED') throw conflict('SHIPMENT_CLOSED', 'Este envío está cerrado.');
      if (!s.shipped_at) throw conflict('SHIPMENT_NOT_DISPATCHED', 'Primero despacha el envío.');
      if (scope.kind === 'seller') {
        // An order the store placed on itself: whoever reads the buyer's code also runs the store,
        // so the code proves nothing (same rule as the buyer's own delivery confirmation). Staff only.
        if (s.customer_controls_seller) throw conflict('PICKUP_SELF_ORDER', 'Este pedido lo hizo alguien de tu tienda: solo soporte puede confirmar el retiro.');
        if (s.pickup_code_attempts >= PICKUP_CODE_MAX_ATTEMPTS)
          throw conflict('PICKUP_CODE_LOCKED', 'Demasiados intentos con un código incorrecto. El comprador puede confirmar la recepción desde su pedido o contactar a soporte.');
        if (!entered || entered !== s.pickup_code) {
          await this.db.exec(`update public.shipments set pickup_code_attempts = pickup_code_attempts + 1 where id = $1`, [s.id], c);
          return { wrong: true };
        }
      }
      // Who confirmed: the store member, or the staff user (recorded for the audit trail).
      const actorId = scope.kind === 'seller' || scope.kind === 'admin' ? scope.userId ?? null : null;
      const actor = scope.kind === 'seller' ? { sellerUserId: scope.userId } : actorId ? { staffUserId: actorId } : undefined;
      await this.trackingEvent(c, s.tracking_id, 'DELIVERED', 'El comprador retiró el pedido en la tienda.', null, actor);
      const u = await this.db.one(
        `update public.shipments set picked_up_at = now(), picked_up_by_user_id = $2 where id = $1 returning picked_up_at`,
        [s.id, actorId],
        c,
      );
      await this.db.exec(
        `insert into public.outbox_events (aggregate_type, aggregate_id, event_type, correlation_id) values ('SHIPMENT', $1, 'ShipmentPickedUpInStore', $2)`,
        [s.id, randomUUID()],
        c,
      );
      await this.cancellations.withdrawCollected(c, s.seller_order_id);
      await this.releaseDeliveredFunds(c, s.order_id);
      return { applied: true, at: u!.picked_up_at };
    });
    if ('wrong' in r) throw badRequest('PICKUP_CODE_INVALID', 'El código de retiro no es correcto.');
    if (r.applied) {
      await this.settlement?.settle(shipmentId, null); // a pickup with a price is the store's once the buyer has the order
      this.mail.fire(() => this.mail.shipmentDelivered(shipmentId));
    }
    return { ok: true, pickedUpAt: r.at };
  }

  /** Store pickup: more days for the buyer. The store has a limited number of times (Admin → Configuración → Envíos); staff don't. */
  async extendPickup(scope: ShipmentActor, shipmentId: string) {
    if (scope.kind === 'customer') throw forbidden();
    const { extendDays, maxExtensions } = (await this.settings?.get('shipping.pickup')) ?? DEFAULT_STORE_PICKUP;
    const deadline = await this.db.tx(async (c) => {
      const s = await this.db.one(
        `select sh.id, sh.seller_id, sh.actual_carrier_code, sh.pickup_extensions, ${WAITING_PICKUP_SQL('sh')} as waiting,
                exists (select 1 from public.nx_order_cancellations x where x.seller_order_id = sh.seller_order_id and x.status in ('APPROVED','REFUNDED')) as cancelled
           from public.shipments sh where sh.id = $1 for update of sh`,
        [shipmentId],
        c,
      );
      if (!s || (scope.kind === 'seller' && s.seller_id !== scope.sellerId)) throw notFound('Envío');
      if (s.actual_carrier_code !== STORE_PICKUP) throw conflict('NOT_STORE_PICKUP', 'Este pedido no es de retiro en tienda.');
      if (!s.waiting || s.cancelled) throw conflict('SHIPMENT_CLOSED', 'Este envío está cerrado.');
      if (scope.kind === 'seller' && s.pickup_extensions >= maxExtensions)
        throw conflict('PICKUP_EXTENSIONS_USED', 'Ya diste todo el tiempo extra permitido para este pedido. Si el comprador necesita más, soporte puede dárselo.');
      const u = await this.db.one<{ pickup_deadline: string }>(
        `update public.shipments set pickup_deadline = greatest(now(), coalesce(pickup_deadline, now())) + make_interval(days => $2::int), pickup_extensions = pickup_extensions + 1,
                pickup_reminded_at = null, pickup_expired_notified_at = null where id = $1 returning pickup_deadline`,
        [s.id, extendDays],
        c,
      );
      return u!.pickup_deadline;
    });
    this.mail.fire(() => this.mail.storePickupBuyer(shipmentId, 'EXTENDED', new Date(deadline).toISOString()));
    return { ok: true, pickupDeadline: deadline };
  }

  /** Hourly: tells buyers their pickup order is still waiting, and both sides when its time is over. Nothing is cancelled by itself. */
  async pickupReminders() {
    const { collectDays, reminderDays } = (await this.settings?.get('shipping.pickup')) ?? DEFAULT_STORE_PICKUP;
    // Orders that were ready before deadlines existed start counting now.
    await this.db.exec(`update public.shipments sh set pickup_deadline = now() + make_interval(days => $1::int) where sh.pickup_deadline is null and ${WAITING_PICKUP_SQL('sh')}`, [collectDays]);
    // One that is being cancelled is not coming back to the counter: no notices.
    const OPEN_ORDER = `not exists (select 1 from public.nx_order_cancellations x where x.seller_order_id = sh.seller_order_id and x.status in ('REQUESTED','APPROVED','REFUNDED'))`;
    const due = reminderDays > 0
      ? await this.db.many<{ id: string; pickup_deadline: string }>(
          `update public.shipments sh set pickup_reminded_at = now() where ${WAITING_PICKUP_SQL('sh')} and ${OPEN_ORDER} and sh.pickup_reminded_at is null
              and sh.pickup_deadline > now() and sh.pickup_deadline < now() + make_interval(days => $1::int) returning sh.id, sh.pickup_deadline`,
          [reminderDays],
        )
      : [];
    for (const s of due) this.mail.fire(() => this.mail.storePickupBuyer(s.id, 'REMINDER', new Date(s.pickup_deadline).toISOString()));
    const late = await this.db.many<{ id: string; pickup_deadline: string }>(
      `update public.shipments sh set pickup_expired_notified_at = now() where ${WAITING_PICKUP_SQL('sh')} and ${OPEN_ORDER} and sh.pickup_expired_notified_at is null
          and sh.pickup_deadline <= now() returning sh.id, sh.pickup_deadline`,
    );
    for (const s of late) {
      const once = new Date(s.pickup_deadline).toISOString();
      this.mail.fire(() => this.mail.storePickupBuyer(s.id, 'EXPIRED', once));
      this.mail.fire(() => this.mail.storePickupExpiredSeller(s.id, once));
    }
    return due.length + late.length;
  }

  /** Applies manual progress updates or the buyer's delivery confirmation. */
  async updateTracking(
    scope: ShipmentActor,
    shipmentId: string,
    status: 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'EXCEPTION',
    detail?: string,
    city?: string,
  ) {
    // A delivery event releases funds and changes the buyer's return lifecycle. For a
    // manual shipment, only the order's buyer is independent of the seller and may
    // provide that confirmation. Sellers and staff retain non-delivery progress updates.
    if (status === 'DELIVERED' ? scope.kind !== 'customer' : scope.kind === 'customer') throw forbidden();
    const applied = await this.db.tx(async (c) => {
      const s = await this.db.one(
        `select sh.id, sh.seller_id, sh.order_id, sh.seller_order_id, sh.shipped_at, sh.status, sh.actual_carrier_code, o.customer_id,
                st.id as tracking_id, st.provider_tracking_id, st.current_status,
                (exists (select 1 from public.sellers own where own.id = sh.seller_id and own.owner_user_id = o.customer_id)
                 or exists (select 1 from public.seller_members m where m.seller_id = sh.seller_id and m.user_id = o.customer_id and m.status = 'ACTIVE'))
                  as customer_controls_seller
           from public.shipments sh join public.shipment_trackings st on st.shipment_id = sh.id
           join public.orders o on o.id = sh.order_id
          where sh.id = $1 order by st.created_at desc limit 1 for update of st, sh`,
        [shipmentId],
        c,
      );
      if (!s) throw notFound('Envío');
      if (scope.kind === 'seller' && s.seller_id !== scope.sellerId) throw notFound('Envío');
      if (scope.kind === 'customer' && s.customer_id !== scope.userId) throw notFound('Envío');
      if (scope.kind === 'customer' && s.customer_controls_seller) throw forbidden();
      if (s.actual_carrier_code === HUB_CARRIER) throw hubShipment();
      if (s.provider_tracking_id) throw conflict('TRACKING_AUTOMATIC', 'Este envío se actualiza automáticamente con la transportista.');
      if (['CANCELLED', 'RETURNED'].includes(s.status) || s.current_status === 'RETURNED') throw conflict('SHIPMENT_CLOSED', 'Este envío está cerrado.');
      if (s.status === 'DELIVERED' || s.current_status === 'DELIVERED') {
        if (status === 'DELIVERED') return false;
        throw conflict('SHIPMENT_CLOSED', 'Este envío ya fue entregado.');
      }
      if (!s.shipped_at) throw conflict('SHIPMENT_NOT_DISPATCHED', 'Primero despacha el envío.');
      const labels: Record<string, string> = {
        IN_TRANSIT: 'El paquete está en tránsito.',
        OUT_FOR_DELIVERY: 'El paquete salió a entrega.',
        DELIVERED: 'El comprador confirmó que recibió el paquete.',
        EXCEPTION: 'Se registró una incidencia en el envío.',
      };
      const actor = scope.kind === 'customer'
        ? { customerUserId: scope.userId }
        : scope.kind === 'seller'
          ? { sellerUserId: scope.userId }
          : undefined;
      const auto = s.actual_carrier_code === 'PICKUP' && status === 'DELIVERED' ? PICKUP_BUYER_CONFIRMED_DETAIL : labels[status];
      await this.trackingEvent(c, s.tracking_id, status, detail?.trim() || auto, city, actor);
      if (status === 'DELIVERED') {
        if (s.actual_carrier_code === STORE_PICKUP) await this.cancellations.withdrawCollected(c, s.seller_order_id);
        await this.releaseDeliveredFunds(c, s.order_id);
      }
      return true;
    });
    if (applied && status === 'DELIVERED') {
      await this.settlement?.settle(shipmentId, null); // a pickup with a price is the store's once the buyer has the order
      this.mail.fire(() => this.mail.shipmentDelivered(shipmentId));
    }
    return { ok: true };
  }

  /**
   * Progress of the shipments that travel in a Hub's package (received, collected, not collected, returned),
   * inside the caller's transaction. A delivery starts the dispute window and evaluates the release of funds.
   */
  async hubProgress(c: PoolClient, sellerOrderId: string, status: 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'EXCEPTION' | 'RETURNED', detail: string, city: string | null, actor: { hubUserId?: string; staffUserId?: string }) {
    const rows = await this.db.many(
      `select sh.id, sh.order_id, st.id as tracking_id from public.shipments sh
         join lateral (select id from public.shipment_trackings x where x.shipment_id = sh.id order by x.created_at desc limit 1) l on true
         join public.shipment_trackings st on st.id = l.id
        where sh.seller_order_id = $1 and sh.actual_carrier_code = $2 and sh.status not in ('DELIVERED','RETURNED','LOST','CANCELLED')
        order by sh.created_at, sh.id for update of st, sh`,
      [sellerOrderId, HUB_CARRIER],
      c,
    );
    for (const s of rows) await this.trackingEvent(c, s.tracking_id, status, detail, city, actor);
    if (status === 'DELIVERED' && rows.length) await this.releaseDeliveredFunds(c, rows[0].order_id);
    return rows.map((s: any) => s.id as string);
  }

  private async trackingEvent(
    c: PoolClient,
    trackingId: string,
    status: string,
    detail: string,
    city?: string | null,
    actor?: { sellerUserId?: string; customerUserId?: string; staffUserId?: string; hubUserId?: string },
  ) {
    await this.db.exec(
      `select public.apply_tracking_event($1,$2,$3,now(),$4,null,$5,$6,null,null,null,null,null,$7::jsonb)`,
      [trackingId, `manual:${trackingId}:${status}:${Date.now()}`, status, status.toLowerCase(), detail, city ?? null,
       JSON.stringify({ source: actor?.customerUserId ? 'customer' : actor?.staffUserId ? 'staff' : actor?.hubUserId ? 'hub' : 'manual', ...actor })],
      c,
    );
  }

  /** On delivery, evaluates payout policy and releases seller funds from pending to available. */
  private async releaseDeliveredFunds(c: PoolClient, orderId: string) {
    const sos = await this.db.many(
      `select so.id from public.seller_orders so where so.order_id = $1 and so.fulfillment_status in ('DELIVERED','PARTIALLY_RETURNED')
          and ${realOrder('so.order_id')}`,
      [orderId],
      c,
    );
    // Dispute window (Admin → Configuración → Seguridad): funds stay pending for a few days after delivery,
    // whatever the payout policy's own hold, so a false delivery or a chargeback can still be caught.
    const holdDays = (await this.settings?.get('security.controls'))?.payoutHoldDays ?? DEFAULT_SECURITY_CONTROLS.payoutHoldDays;
    for (const so of sos) {
      const d = await this.db.one(
        `select (max(delivered_at) <= now() - make_interval(days => $2::int)) as due from public.shipments where seller_order_id = $1 and status = 'DELIVERED'`,
        [so.id, holdDays],
        c,
      );
      if (!d?.due) continue;
      try {
        await this.db.exec('savepoint payout_release', [], c);
        const rec = await this.db.one(`select public.ensure_payout_eligibility_record($1, $2, now()) as id`, [so.id, randomUUID()], c);
        const st = await this.db.one(`select public.evaluate_payout_eligibility($1, now()) as s`, [rec!.id], c);
        if (st?.s === 'ELIGIBLE') await this.db.exec(`select public.release_eligible_seller_order_funds($1, null, $2, now())`, [rec!.id, randomUUID()], c);
        await this.db.exec('release savepoint payout_release', [], c);
      } catch (e: any) {
        await this.db.exec('rollback to savepoint payout_release', [], c);
        this.logger.warn(`Payout release deferred for seller order ${so.id}: ${e.message}`);
      }
    }
  }

  /** Retries fund release for delivered seller orders still pending (idempotent). */
  async retryPendingReleases(sellerId?: string) {
    // Only orders that can actually be released now: no record yet, or a record whose hold
    // has ended (or that was blocked and must be re-checked), and that still has pending funds.
    // Orders still inside their hold are skipped so they never starve the ones that are due.
    const rows = await this.db.many(
      `select so.order_id, max(per.evaluated_at) as evaluated_at from public.seller_orders so
         left join public.payout_eligibility_records per on per.seller_order_id = so.id
        where so.fulfillment_status in ('DELIVERED','PARTIALLY_RETURNED')
          and ($1::uuid is null or so.seller_id = $1::uuid)
          and (per.id is null or (per.status not in ('RELEASED','CANCELLED') and (per.status = 'BLOCKED' or per.hold_until is null or per.hold_until <= now())))
          and public.seller_order_pending_ledger_balance(so.id) > 0
          and (select max(sh.delivered_at) from public.shipments sh where sh.seller_order_id = so.id and sh.status = 'DELIVERED') <= now() - make_interval(days => $2::int)
          and ${realOrder('so.order_id')}
        group by so.order_id order by max(per.evaluated_at) asc nulls first
        limit 100`,
      [sellerId ?? null, (await this.settings?.get('security.controls'))?.payoutHoldDays ?? DEFAULT_SECURITY_CONTROLS.payoutHoldDays],
    );
    for (const r of rows) await this.db.tx((c) => this.releaseDeliveredFunds(c, r.order_id)).catch(() => undefined);
    return rows.length;
  }
}

function statusFilter(status: string, add: (v: unknown) => string) {
  switch (status) {
    case 'PENDING_PAYMENT':
      return `o.payment_status = 'PENDING'`;
    case 'PAID':
    case 'TO_PREPARE':
      return `so.fulfillment_status = 'UNFULFILLED' and so.lifecycle_status not in ('CANCELLED','CLOSED') and (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) is null`;
    case 'PREPARING':
      return `so.fulfillment_status in ('FULFILLED','PARTIALLY_FULFILLED') and (select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) is null`;
    case 'CANCEL_REQUESTED':
      return `(select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) = 'REQUESTED'`;
    case 'CANCELLING':
      return `(select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1) = 'APPROVED'`;
    case 'SHIPPED':
      return `so.fulfillment_status in ('SHIPPED','PARTIALLY_SHIPPED','PARTIALLY_DELIVERED')`;
    case 'DELIVERED':
      return `so.fulfillment_status = 'DELIVERED'`;
    case 'CANCELLED':
      return `so.lifecycle_status = 'CANCELLED'`;
    default:
      return `so.lifecycle_status = ${add(status)}`;
  }
}

function displayStatus(r: any) {
  if (r.lifecycle_status === 'CANCELLED') return 'CANCELLED';
  if (r.cancel_status === 'REQUESTED') return 'CANCEL_REQUESTED';
  if (r.cancel_status === 'APPROVED') return 'CANCELLING';
  if (r.payment_status === 'PENDING') return 'PENDING_PAYMENT';
  switch (r.fulfillment_status) {
    case 'UNFULFILLED':
      return 'PAID';
    case 'PARTIALLY_FULFILLED':
    case 'FULFILLED':
      return 'PREPARING';
    case 'PARTIALLY_SHIPPED':
    case 'SHIPPED':
    case 'PARTIALLY_DELIVERED':
      return 'SHIPPED';
    case 'DELIVERED':
      return 'DELIVERED';
    default:
      return r.fulfillment_status;
  }
}

function maskEmail(email: string, kind: string) {
  if (kind === 'admin' || !email) return email;
  const [u, d] = email.split('@');
  return `${u.slice(0, 3)}***@${d}`;
}
