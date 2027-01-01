import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { recordAudit } from '../common/audit';
import { conflict, notFound } from '../common/errors';
import { fromMinor, toMinor } from '../common/money';
import { realOrder } from '../common/live-orders';
import { ORDER_PREFIX, orderRef, refundRef } from '../common/refs';
import { sellerNetExpr, sellerOrderRefunds } from '../common/sales-sql';
import { CommissionInvoicesService } from './commission-invoices.service';
import { inDays, invoiceFilters, InvoiceSearch } from './invoice-search';
import { pageWithin } from '../common/paging';

/** The buyer's payment was captured at some point (a later refund or dispute doesn't take the invoice away). */
const CAPTURED = `(o.paid_at is not null or o.payment_status in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'))`;

/**
 * Invoice of one store order with the full commission breakdown (Admin → Pedidos → pedido → Factura).
 *
 * - The number is the store order's own number (V-n), so it never changes and there is one per order.
 * - Every figure comes from the amounts frozen at checkout and the completed refunds; nothing is recalculated.
 * - It explains the sale, it does not charge anything: the commission is billed once, in the monthly commission
 *   invoice (commission-invoices.service.ts), whose number is quoted here once it exists.
 * - A store opens it only if the team sent it (nx_order_invoice_shares) or the breakdown switch is on
 *   (features.seller_commission_breakdown), because it shows the commission.
 */
@Injectable()
export class OrderInvoicesService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    private readonly commissionInvoices: CommissionInvoicesService,
  ) {}

  private async head(sellerOrderId: string, sellerId?: string) {
    const h = await this.db.one(
      `select so.id, so.public_number::text as public_number, so.seller_id, so.lifecycle_status, so.currency_code as currency,
              o.id as order_id, o.public_number::text as order_number, o.placed_at, o.paid_at, o.payment_status, ${CAPTURED} as captured,
              ${realOrder('o.id')} as real,
              coalesce(up.display_name, nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')) as buyer,
              sofs.product_gross_amount::text as gross, sofs.discount_total::text as discount, sofs.product_net_amount::text as products,
              sofs.shipping_amount::text as shipping, sofs.tax_amount::text as tax, sofs.customer_total::text as total,
              sofs.platform_commission_total::text as commission, sofs.referral_commission_total::text as affiliate,
              (sofs.seller_entitlement_estimate - sofs.referral_commission_total)::text as earnings,
              rf.total::text as refunded, rf.commission::text as commission_returned, (rf.seller - rf.referral)::text as store_returned,
              (sofs.platform_commission_total - rf.commission)::text as commission_final, ${sellerNetExpr('sofs', 'rf')}::text as earnings_final
         from public.seller_orders so join public.orders o on o.id = so.order_id
         join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
         left join public.user_profiles up on up.user_id = o.customer_id
         ${sellerOrderRefunds('so')}
        where so.id = $1 and ($2::uuid is null or so.seller_id = $2)`,
      [sellerOrderId, sellerId ?? null],
    );
    if (!h) throw notFound('Factura');
    if (!h.captured) throw conflict('ORDER_NOT_PAID', 'La factura del pedido está disponible cuando el comprador paga.');
    return h;
  }

  /**
   * Admin → Facturación → Pedidos: the invoices of every paid store order by store, number (the invoice's or
   * the order's) and payment date. Orders paid with test money are left out unless asked for.
   */
  async search(q: InvoiceSearch & { includeTest?: boolean }) {
    const f = invoiceFilters(q);
    const [pageSize, tz] = await Promise.all([
      this.settings.get('catalog.listing').then((l) => l.sellerStats.adminListRows),
      this.settings.get('finance.period_close').then((c) => c.timeZone),
    ]);
    const paidAt = 'coalesce(o.paid_at, o.placed_at)';
    const [invoiceNo, orderNo] = [`'V-' || so.public_number`, `'${ORDER_PREFIX}-' || o.public_number`];
    const from = `from public.seller_orders so join public.orders o on o.id = so.order_id join public.sellers s on s.id = so.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id`;
    const where = `where ${CAPTURED} and ($6::boolean or ${realOrder('o.id')})
          and ($1::text is null or (${invoiceNo}) ilike $2 or (${orderNo}) ilike $2 or public.nx_search_norm(coalesce(ssp.display_name, s.slug)) like public.nx_search_norm($1))
          and ${inDays(paidAt, '$3', '$4', '$5')}`;
    const filter = [f.text, f.number, f.from, f.to, tz, !!q.includeTest];
    const total = (await this.db.one<{ n: number }>(`select count(*)::int as n ${from} ${where}`, filter))?.n ?? 0;
    const page = pageWithin(q.page, total, pageSize);
    const rows = await this.db.many(
      `select so.id, so.public_number::text as number, so.seller_id, coalesce(ssp.display_name, s.slug) as store, so.lifecycle_status, so.currency_code as currency,
              o.id as order_id, o.public_number::text as order_number, ${paidAt} as paid_at, ${realOrder('o.id')} as real, sofs.customer_total::text as total,
              rf.total::text as refunded, (sofs.platform_commission_total - rf.commission)::text as commission
         ${from}
         ${sellerOrderRefunds('so')}
         ${where}
        order by coalesce($7::text in (${invoiceNo}, ${orderNo}, so.public_number::text, o.public_number::text), false) desc, ${paidAt} desc, so.public_number desc
        limit $8 offset $9`,
      [...filter, f.exact, pageSize, (page - 1) * pageSize],
    );
    const sent = rows.length
      ? await this.db
          .many<{ id: string; at: Date }>(`select seller_order_id as id, last_sent_at as at from public.nx_order_invoice_shares where seller_order_id = any($1::uuid[])`, [rows.map((r: any) => r.id)])
          .catch((e) => this.missingTable(e, [] as { id: string; at: Date }[]))
      : [];
    return {
      total,
      page,
      pageSize,
      timeZone: tz,
      items: rows.map((r: any) => ({
        id: r.id as string,
        number: `V-${r.number}`,
        sellerId: r.seller_id as string,
        store: r.store as string,
        orderId: r.order_id as string,
        order: orderRef(r.order_number),
        paidAt: r.paid_at,
        cancelled: r.lifecycle_status === 'CANCELLED',
        test: r.real === false,
        currency: r.currency as string,
        total: fromMinor(toMinor(r.total)),
        refunded: fromMinor(toMinor(r.refunded)),
        /** What the marketplace keeps of this sale: the commission minus the part given back with refunds. */
        commission: fromMinor(toMinor(r.commission)),
        sentAt: sent.find((x) => x.id === r.id)?.at ?? null,
      })),
    };
  }

  /** Admin → Pedidos → pedido → Factura. */
  async get(sellerOrderId: string) {
    return this.build(await this.head(sellerOrderId));
  }

  /** The store's copy: only its own orders, and only when it may see the commission of this one. */
  async forSeller(sellerId: string, sellerOrderId: string) {
    const h = await this.head(sellerOrderId, sellerId);
    const allowed = (await this.settings.get('features.seller_commission_breakdown')) === true || !!(await this.share(sellerOrderId));
    if (!allowed) throw notFound('Factura');
    return this.build(h);
  }

  /** Order invoices the team sent to the store (Vendedor → Finanzas → Facturas). */
  async sharedWith(sellerId: string) {
    return this.db
      .many(
        `select so.id, 'V-' || so.public_number as number, o.public_number::text as "orderNumber", o.paid_at as "paidAt", s.last_sent_at as "sentAt",
                so.currency_code as currency, sofs.customer_total::text as total
           from public.nx_order_invoice_shares s join public.seller_orders so on so.id = s.seller_order_id join public.orders o on o.id = so.order_id
           join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
          where so.seller_id = $1 order by s.last_sent_at desc limit 500`,
        [sellerId],
      )
      .then((rows) => rows.map(({ orderNumber, ...r }: any) => ({ ...r, order: orderRef(orderNumber) })))
      .catch((e) => this.missingTable(e, []));
  }

  /**
   * «Enviar al vendedor»: opens the invoice to the store in its panel and e-mails it with the breakdown. The two are
   * reported apart, because the store may have these notices off or no working address.
   */
  async sendToSeller(admin: RequestUser, sellerOrderId: string) {
    const invoice = await this.get(sellerOrderId);
    await this.db
      .exec(
        `insert into public.nx_order_invoice_shares (seller_order_id, seller_id, sent_by) values ($1, $2, $3)
         on conflict (seller_order_id) do update set last_sent_at = now(), sent_by = excluded.sent_by, times_sent = public.nx_order_invoice_shares.times_sent + 1`,
        [sellerOrderId, invoice.sellerId, admin.id],
      )
      .catch((e) => {
        if (this.isMissingTable(e)) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de las facturas por pedido (20261224010000).');
        throw e;
      });
    const mail = this.mail.enabled ? await this.mail.orderInvoiceSent(invoice) : 'DISABLED';
    if (mail === 'SENT') await this.db.exec(`update public.nx_order_invoice_shares set emailed_at = now() where seller_order_id = $1`, [sellerOrderId]);
    await recordAudit(this.db, { actorId: admin.id, action: 'FINANCE.ORDER_INVOICE.SENT', entityType: 'seller_order', entityId: sellerOrderId, meta: { number: invoice.number, email: mail } });
    return { shared: true, emailed: mail === 'SENT', email: mail };
  }

  private async build(h: any) {
    const [items, rules, refunds, billTo, issuer, monthly, share] = await Promise.all([
      this.db.many(
        `select oi.id, coalesce(ois.product_title, 'Producto') as title, ois.variant_title as variant, ois.sku, oi.quantity::int as quantity,
                f.unit_price::text as unit_price, f.discount_amount::text as discount, f.product_net_amount::text as net, f.platform_commission_amount::text as commission
           from public.order_items oi join public.order_item_financial_snapshots f on f.order_item_id = oi.id
           left join public.order_item_snapshots ois on ois.order_item_id = oi.id
          where oi.seller_order_id = $1 order by oi.created_at, oi.id`,
        [h.id],
      ),
      // The rule frozen with the sale: the percentage that was really applied, not today's.
      this.db.many<{ item: string; type: string | null; rate: string | null }>(
        `select order_item_id as item, rule_snapshot->'calculation'->>'type' as type, rule_snapshot->'calculation'->>'percentage_rate' as rate
           from public.order_applied_rules where seller_order_id = $1 and rule_type_code = 'PLATFORM_COMMISSION' and order_item_id is not null`,
        [h.id],
      ),
      this.db.many(
        `select f.public_number::text as number, f.completed_at as at, f.refund_amount::text as amount, f.product_refund_amount::text as products,
                f.platform_commission_reversal_amount::text as commission, (f.seller_clawback_amount - f.referral_clawback_amount)::text as store
           from public.refunds f where f.seller_order_id = $1 and f.status = 'COMPLETED' order by f.completed_at, f.public_number`,
        [h.id],
      ),
      this.commissionInvoices.billTo(h.seller_id),
      this.commissionInvoices.issuer(),
      this.monthlyInvoice(h.seller_id, h.public_number),
      this.share(h.id),
    ]);
    const m = (v: string | null) => fromMinor(toMinor(v));
    return {
      id: h.id as string,
      number: `V-${h.public_number}`,
      sellerId: h.seller_id as string,
      orderId: h.order_id as string,
      order: orderRef(h.order_number),
      placedAt: h.placed_at,
      paidAt: h.paid_at,
      cancelled: h.lifecycle_status === 'CANCELLED',
      /** Paid with test money: it is not a sale and never counts in the monthly invoice. */
      test: h.real === false,
      currency: h.currency as string,
      buyer: h.buyer ?? null,
      issuer,
      billTo,
      items: items.map((i: any) => {
        const rule = rules.find((r) => r.item === i.id);
        const rate = rule?.rate != null && Number(rule.rate) > 0 ? Number((Number(rule.rate) * 100).toFixed(4)) : null;
        return { title: i.title, variant: i.variant ?? null, sku: i.sku ?? null, quantity: i.quantity, unitPrice: m(i.unit_price), discount: m(i.discount), net: m(i.net), commissionRate: rate, commission: m(i.commission) };
      }),
      totals: { gross: m(h.gross), discount: m(h.discount), products: m(h.products), commission: m(h.commission), affiliate: m(h.affiliate), earnings: m(h.earnings), shipping: m(h.shipping), tax: m(h.tax), total: m(h.total) },
      refunds: refunds.map((r: any) => ({ number: refundRef(r.number), at: r.at, amount: m(r.amount), products: m(r.products), commission: m(r.commission), store: m(r.store) })),
      final: { refunded: m(h.refunded), commissionReturned: m(h.commission_returned), storeReturned: m(h.store_returned), commission: m(h.commission_final), earnings: m(h.earnings_final) },
      monthlyInvoice: monthly,
      sentAt: share?.last_sent_at ?? null,
      emailedAt: share?.emailed_at ?? null,
    };
  }

  /** The valid monthly invoice that bills this order's commission, if it was already issued. */
  private async monthlyInvoice(sellerId: string, publicNumber: string) {
    const r = await this.db
      .one<{ id: string; number: string }>(
        `select id, number from public.nx_commission_invoices where seller_id = $1 and status = 'ISSUED' and lines @> $2::jsonb order by period_month limit 1`,
        [sellerId, JSON.stringify([{ kind: 'COMMISSION', ref: `#V-${publicNumber}` }])],
      )
      .catch((e) => {
        if (/nx_commission_invoice/.test(String(e?.message))) return null;
        throw e;
      });
    return r ? { id: r.id, number: r.number } : null;
  }

  private share(sellerOrderId: string) {
    return this.db
      .one<{ last_sent_at: Date; emailed_at: Date | null }>(`select last_sent_at, emailed_at from public.nx_order_invoice_shares where seller_order_id = $1`, [sellerOrderId])
      .catch((e) => this.missingTable(e, null));
  }

  private isMissingTable(e: any) {
    return e?.code === '42P01' || /relation .*nx_order_invoice_shares/.test(String(e?.message));
  }

  /** Before migration 20261224010000 nothing was ever sent: the admin can still open and print the invoice. */
  private missingTable<T>(e: any, value: T): T {
    if (this.isMissingTable(e)) return value;
    throw e;
  }
}

export type OrderInvoice = Awaited<ReturnType<OrderInvoicesService['get']>>;
