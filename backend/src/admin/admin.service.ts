import { invalidCapacity, normalizeCapacity } from '../capacity/capacity-settings';
import { invalidSearchAnalytics, normalizeSearchAnalytics } from '../common/search-analytics-settings';
import { invalidProductTranslation, normalizeProductTranslation } from '../catalog/product-translation-settings';
import { invalidProductAi, normalizeProductAi } from '../catalog/product-ai-settings';
import { invalidFxRates, normalizeFxRates } from '../fx/fx-settings';
import { invalidateCached } from '../common/single-flight';
import { MARKETPLACE_CURRENCIES } from '../common/currencies';
import { invalidSecurityControl, normalizeSecurityControls } from '../common/security-controls';
import { invalidSellerBalance, normalizeSellerBalance } from '../seller/seller-balance-settings';
import { chosenRejections, invalidPayoutRejectionReasons, normalizePayoutRejectionReasons, RejectionText } from './payout-rejection-reasons';
import { invalidAffiliatePayouts, normalizeAffiliatePayouts } from '../promotions/affiliate-payout-settings';
import { invalidHubDelivery, normalizeHubDelivery } from '../hubs/hub-delivery';
import { hubLaunchReady, invalidHubMoney, normalizeHubMoney } from '../hubs/hub-money';
import { invalidHubProgram, normalizeHubProgram } from '../hubs/hub-program';
import { HubDeliveryService } from '../hubs/hub-delivery.service';
import { HubsService } from '../hubs/hubs.service';
import { invalidTaxForms, normalizeTaxForms } from '../seller/tax-forms-settings';
import { invalidCommissionInvoices, normalizeCommissionInvoices } from './commission-invoice-settings';
import { invalidPayoutBatches, normalizePayoutBatches } from './payout-batch-settings';
import { checkHolder, type NameCheck, type StoreNames } from './payout-name-check';
import { PayoutBatchesService } from './payout-batches.service';
import { unpaidPayout } from './payout-reminders.service';
import { invalidPeriodClose, normalizePeriodClose } from './period-close-settings';
import { invalidRollingReserve, normalizeRollingReserve } from '../seller/rolling-reserve-settings';
import { defaultHomeLayout } from '../catalog/home-layout';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { decrypt } from '../common/crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService, PlatformSettings, GoogleSettings, CATALOG_PAGE_SIZE_MIN, CATALOG_PAGE_SIZE_MAX, CATALOG_IMAGE_FITS, CATALOG_IMAGE_PX_MIN, CATALOG_IMAGE_PX_MAX, normalizeRecommendations, normalizeSellerStats, invalidRecommendations, invalidSellerStats, normalizeProductVideo, invalidProductVideo } from '../settings/settings.service';
import { normalizeStoreLocations, storeLocationsProblem } from '../shipping/store-locations';
import { normalizeStorePickup, storePickupProblem } from '../shipping/store-pickup';
import { normalizeReceiptTaxId, RECEIPT_TAX_ID_ELIGIBLE_TYPES } from '../orders/receipt-tax-id';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import { OnboardingInput, SellerService } from '../seller/seller.service';
import { TaxService } from '../tax/tax.service';
import { normalizeCountry, REAL_COUNTRY } from '../common/geo';
import { ORDER_PREFIX } from '../common/refs';
import { config } from '../config';

import { AppError, badRequest, conflict, forbidden, notFound } from '../common/errors';
import { recordAudit } from '../common/audit';
import { likeText, pageWithin, readPage } from '../common/paging';
import { fromMinor, toMinor } from '../common/money';
import { slugify } from '../common/slug';
import { invalidateUserCache, RequestUser, RoleCode } from '../auth/auth';
import { mediaUrl } from '../catalog/catalog.sql';
import { describeSellerCommission, parseSellerCommission, sellerCommissionGroupCode, SellerCommissionInput, SellerCommissionVersion } from './seller-commission';
import { postSaleAllocation } from '../checkout/sale-ledger';
import { attributeInput, attributeOptions } from '../common/attributes';
import { MailService } from '../mail/mail.service';
import { invalidMoncash, normalizeMoncash, openHaitiWallets } from '../payments/moncash-settings';
import { MoncashPaymentsService } from '../payments/moncash-payments.service';
import { EXPIRED_SQL } from '../payments/payments.service';
import { StripeTaxService } from '../tax/stripe-tax.service';
import { StripeService } from '../payments/stripe.service';
import { PaypalService } from '../payments/paypal.service';
import { paymentsLive, realOrder, TEST_PENDING } from '../common/live-orders';
import { inPreviousWindow, inWindow, orderRefunds, orderSellerNetExpr, sellerNetExpr, sellerOrderRefunds, soldOrder, soldSellerOrder } from '../common/sales-sql';
import { merchantStores } from '../catalog/google-merchant';
import type { TaxClass } from '../tax/tax-calc';

export type ProductSuspensionAction = 'SUSPEND' | 'REACTIVATE';
/** States of a published product: the only ones a suspension can start from, and the only ones that go back to ACTIVE after it. */
const PUBLISHED_PRODUCT = ['ACTIVE', 'OUT_OF_STOCK'];
export type SellerAdminAction = 'APPROVE' | 'REJECT' | 'SUSPEND' | 'REACTIVATE' | 'VERIFY' | 'REJECT_VERIFICATION' | 'REVOKE_IDENTITY';

export type PayoutAction = 'APPROVE' | 'START' | 'MARK_PAID' | 'NOT_PAID' | 'CANCEL';

/** Stages of a seller payout in Admin → Solicitudes de retiro (REQUESTED only lasts inside the request). */
const PAYOUT_STAGES = {
  pending: ['REQUESTED', 'APPROVAL_REQUIRED'],
  approved: ['APPROVED', 'PROCESSING'],
  paid: ['PAID'],
  closed: ['CANCELLED', 'FAILED', 'REVERSED'],
  all: [] as string[],
};
type PayoutStage = keyof typeof PAYOUT_STAGES;

/** Tabs of Admin → Métodos de cobro and the verification status behind each one (null = any). */
const PAYOUT_ACCOUNT_STAGES = { pending: 'PENDING', verified: 'VERIFIED', rejected: 'FAILED', all: null } as const;
type PayoutAccountStage = keyof typeof PAYOUT_ACCOUNT_STAGES;

const pct = (a: string | number, b: string | number) => (Number(b) > 0 ? Math.round(((Number(a) - Number(b)) / Number(b)) * 1000) / 10 : null);

/** Products shown in the home page's featured section. */
const MAX_FEATURED = 12;

type Part = { text: string; vars: Record<string, string | number> };

@Injectable()
export class AdminService {
  private readonly payoutLog = new Logger('PayoutAccounts');
  private readonly sellerLog = new Logger('SellerVerification');

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly supa: SupabaseAdminService,
    private readonly sellers: SellerService,
    private readonly mail: MailService,
    private readonly tax: TaxService,
    private readonly stripe: StripeService,
    private readonly paypal: PaypalService,
    private readonly notifications: NotificationsService,
    private readonly stripeTax: StripeTaxService,
    private readonly payoutBatches: PayoutBatchesService,
    private readonly hubs: HubsService,
    private readonly hubDelivery: HubDeliveryService,
    private readonly moncash: MoncashPaymentsService,
  ) {}

  // ------------------------------------------------------------------ dashboard
  /**
   * Admins see the full picture. Support and moderators get operational data only: order
   * volume and the queues their role works (no sales totals, payouts or transfers).
   */
  async dashboard(user: RequestUser, days = 30) {
    const admin = user.roles.includes('ADMIN') || user.roles.includes('SUPER_ADMIN');
    const mod = admin || user.roles.includes('MODERATOR');
    const sup = admin || user.roles.includes('SUPPORT');
    const currency = await this.settings.currency();
    const affiliateMinimum = (await this.settings.get('finance.affiliate_payouts')).minimumAmount;
    // Same rule as Finanzas: paid orders net of completed refunds, over the chart's calendar window.
    const SALES = `select coalesce(sum(ofs.grand_total - rf.total),0)::text as sales, count(*)::int as orders
           from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id ${orderRefunds('o')}
          where ${soldOrder('o')} and o.currency_code = $2`;
    const [cur, prev, sellers, products, series, mix, attention] = await Promise.all([
      this.db.one(`${SALES} and ${inWindow('o.placed_at', '$1')}`, [days, currency]),
      this.db.one(`${SALES} and ${inPreviousWindow('o.placed_at', '$1')}`, [days, currency]),
      this.db.one(`select count(*) filter (where status = 'ACTIVE')::int as active, count(*)::int as total from public.sellers`),
      this.db.one(`select count(*) filter (where status = 'ACTIVE')::int as active, count(*) filter (where status <> 'ARCHIVED')::int as total from public.products`),
      this.db.many(
        `select d::date as day, coalesce(sum(x.sales),0)::text as sales, count(x.id)::int as orders
           from generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d
           left join (select o.id, o.placed_at::date as day, ofs.grand_total - rf.total as sales
                        from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id ${orderRefunds('o')}
                       where ${soldOrder('o')} and o.currency_code = $2 and ${inWindow('o.placed_at', '$1')}) x on x.day = d::date
          group by d order by d`,
        [days, currency],
      ),
      this.db.many(`select public.order_display_status(o.id) as status, count(*)::int as count from public.orders o where ${realOrder('o.id')} group by 1`),
      this.db.one(
        `select (select count(*) from public.products where status = 'PENDING_REVIEW')::int as products_pending,
                (select count(*) from public.sellers where status = 'PENDING_VERIFICATION')::int as sellers_pending,
                (select count(*) from (select 1 from public.inventory_items where status = 'ACTIVE' group by variant_id
                          having coalesce(sum(available_to_sell), 0) <= coalesce(max(low_stock_threshold), 5)) low)::int as low_stock,
                (select count(*) from public.support_tickets where status in ('OPEN','IN_PROGRESS'))::int as open_tickets,
                (select count(*) from public.payouts where status = 'APPROVAL_REQUIRED')::int as payouts_pending,
                (select count(*) from public.payouts where status in ('APPROVED','PROCESSING'))::int as payouts_unpaid,
                (select count(*) from public.payments p where p.status = 'REQUIRES_ACTION' and p.provider_code = 'RD_SANDBOX' and exists (select 1 from public.payment_provider_intents bi where bi.payment_id = p.id and bi.sanitized_metadata->>'method' = 'BANK_TRANSFER')${paymentsLive() ? " and p.environment = 'LIVE'" : ''})::int as transfers_pending,
                (select count(*) from public.seller_payout_accounts where verification_status = 'PENDING' and status <> 'DISABLED')::int as payout_accounts_pending,
                (select count(*) from public.return_requests where status in ('REQUESTED','UNDER_REVIEW','RECEIVED','INSPECTING'))::int as returns_pending,
                (select count(*) from public.nx_order_cancellations where status = 'APPROVED')::int as cancellations_pending,
                (select count(*) from (select la.owner_user_id from public.ledger_accounts la where la.definition_code = 'REFERRAL_AVAILABLE' group by la.owner_user_id
                                        having sum(public.ledger_account_posted_balance(la.id)) >= greatest($1::numeric, 0.01)) af)::int as affiliates_payable,
                (select count(*) from public.nx_identity_verification_requests where status = 'PENDING')::int as identity_pending`,
        // Affiliates below the minimum are not a task yet (Admin → Configuración → Comisiones → Pagos a afiliados).
        [affiliateMinimum],
      ),
    ]);
    const recent = await this.db.many(
      `select o.id, '${ORDER_PREFIX}-' || o.public_number as number, coalesce(up.display_name, u.email::text) as customer, o.placed_at,
              ofs.grand_total::text as total, o.currency_code as currency, public.order_display_status(o.id) as status
         from public.orders o join public.users u on u.id = o.customer_id left join public.user_profiles up on up.user_id = u.id
         left join public.order_financial_snapshots ofs on ofs.order_id = o.id where ${realOrder('o.id')} order by o.placed_at desc limit 6`,
    );
    const att: Record<string, number> = attention as any;
    const keep = (k: string, ok: boolean) => (ok ? att[k] : 0);
    return {
      currency,
      scope: admin ? 'full' : 'operational',
      kpis: {
        sales: admin ? cur!.sales : null,
        salesChange: admin ? pct(cur!.sales, prev!.sales) : null,
        previousSales: admin ? prev!.sales : null,
        orders: cur!.orders,
        ordersChange: pct(cur!.orders, prev!.orders),
        previousOrders: prev!.orders,
        activeSellers: sellers!.active,
        totalSellers: sellers!.total,
        activeProducts: products!.active,
        totalProducts: products!.total,
      },
      series: admin ? series : series.map((s: any) => ({ ...s, sales: null })),
      statusMix: mix,
      recentOrders: recent,
      attention: {
        products_pending: keep('products_pending', mod),
        sellers_pending: keep('sellers_pending', mod),
        low_stock: keep('low_stock', mod),
        open_tickets: att.open_tickets,
        returns_pending: keep('returns_pending', sup),
        payouts_pending: keep('payouts_pending', admin),
        // Approved but the transfer is not recorded yet: still a task for finance.
        payouts_unpaid: keep('payouts_unpaid', admin),
        transfers_pending: keep('transfers_pending', admin),
        payout_accounts_pending: keep('payout_accounts_pending', admin),
        cancellations_pending: keep('cancellations_pending', admin),
        affiliates_payable: keep('affiliates_payable', admin),
        identity_pending: keep('identity_pending', admin),
        // Asked apart: the Hub tables may not be installed yet.
        hubs_pending: admin ? (await this.hubs.pendingCount().catch(() => 0)) + (await this.hubDelivery.attentionCount().catch(() => 0)) : 0,
      },
    };
  }

  /** Rows per page of the lists of the administrator (Admin → Configuración → General → Catálogo). */
  private async adminRows() {
    return (await this.settings.get('catalog.listing')).sellerStats.adminListRows;
  }

  // ------------------------------------------------------------------ products & moderation
  /** `pageSize`: only the export asks for one (100 at most); the screen uses the size set in the panel. */
  async products(q: { status?: string; search?: string; categoryId?: string; sellerId?: string; page?: number; pageSize?: number }) {
    const currency = await this.settings.currency();
    const params: unknown[] = [currency];
    const where = [`p.status <> 'ARCHIVED'`];
    const add = (v: unknown) => (params.push(v), `$${params.length}`);
    if (q.status) where.push(`p.status = ${add(q.status)}`);
    if (q.categoryId) where.push(`p.category_id in (with recursive t as (select ${add(q.categoryId)}::uuid as id union select k.id from public.categories k join t on k.parent_id = t.id) select id from t)`);
    if (q.sellerId) where.push(`p.seller_id = ${add(q.sellerId)}`);
    if (q.search?.trim()) {
      const t = add(likeText(q.search));
      where.push(`(p.title ilike ${t} or coalesce(ssp.display_name, s.slug) ilike ${t} or exists (select 1 from public.product_variants v where v.product_id = p.id and v.sku ilike ${t}))`);
    }
    const size = q.pageSize ? Math.min(100, Math.max(1, Math.floor(q.pageSize))) : await this.adminRows();
    const { rows, ...paging } = await readPage(q.page, size, (offset) => this.db.many(
      `select p.id, p.slug, p.title, p.status, p.updated_at, c.name as category, pc.name as parent_category,
              s.id as seller_id, coalesce(ssp.display_name, s.slug) as seller,
              (select v.sku from public.product_variants v where v.product_id = p.id order by v.is_default desc limit 1) as sku,
              (select min(vpv.amount)::text from public.product_variants v join public.variant_price_versions vpv on vpv.variant_id = v.id
                where v.product_id = p.id and vpv.status = 'ACTIVE' and vpv.currency_code = $1) as price,
              coalesce((select sum(ii.on_hand) from public.inventory_items ii join public.product_variants v on v.id = ii.variant_id where v.product_id = p.id),0)::int as stock,
              (select pm.asset_id from public.product_media pm where pm.product_id = p.id order by pm.is_primary desc, pm.sort_order limit 1) as image_id,
              (select r.submitted_at from public.product_moderation_reviews r where r.product_id = p.id and r.status = 'PENDING' order by r.submitted_at desc limit 1) as submitted_at,
              exists (select 1 from public.nx_featured_products fp where fp.product_id = p.id) as featured,
              count(*) over() as total
         from public.products p join public.categories c on c.id = p.category_id left join public.categories pc on pc.id = c.parent_id
         join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where ${where.join(' and ')} order by p.updated_at desc, p.id limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, size, offset],
    ));
    const counts = await this.db.one(
      `select count(*) filter (where status <> 'ARCHIVED')::int as total, count(*) filter (where status = 'ACTIVE')::int as active,
              count(*) filter (where status = 'PENDING_REVIEW')::int as pending, count(*) filter (where status = 'DRAFT')::int as draft,
              count(*) filter (where status = 'REJECTED')::int as rejected,
              (select count(*) from public.product_moderation_reviews where status = 'APPROVED' and reviewed_at::date = current_date)::int as approved_today,
              (select count(*) from public.product_moderation_reviews where status in ('REJECTED','CHANGES_REQUESTED') and reviewed_at::date = current_date)::int as rejected_today
         from public.products`,
    );
    return {
      items: rows.map((r: any) => ({
        id: r.id, slug: r.slug, title: r.title, status: r.status, category: r.parent_category ? `${r.parent_category} · ${r.category}` : r.category,
        seller: { id: r.seller_id, name: r.seller }, sku: r.sku, price: r.price, stock: r.stock, imageUrl: r.image_id ? mediaUrl(r.image_id) : null,
        submittedAt: r.submitted_at, updatedAt: r.updated_at, featured: r.featured,
      })),
      featuredEnabled: !!(await this.settings.get('features.featured_products')),
      featuredCount: (await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_featured_products`))!.n,
      counts,
      ...paging,
    };
  }

  async productReview(productId: string) {
    const p = await this.db.one(`select seller_id from public.products where id = $1`, [productId]);
    if (!p) throw notFound('Producto');
    const detail = await this.sellers.getProduct(p.seller_id, productId);
    const seller = await this.db.one(
      `select s.id, s.slug, s.status, coalesce(ssp.display_name, s.slug) as name from public.sellers s
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = $1`,
      [p.seller_id],
    );
    const category = await this.db.one(
      `select c.name, pc.name as parent, c.tax_class from public.categories c left join public.categories pc on pc.id = c.parent_id where c.id = $1`,
      [detail.categoryId],
    );
    const checklist = {
      complete: !!(detail.title && detail.description?.length >= 30 && detail.categoryId),
      images: detail.media.length > 0,
      priceStock: detail.variants.every((v: any) => v.price && Number(v.price) > 0),
      // Nobody has checked this automatically: the moderator reads the listing and decides.
      policies: null,
    };
    return { ...detail, seller, category: category?.parent ? `${category.parent} · ${category.name}` : category?.name, categoryTaxClass: category?.tax_class ?? 'STANDARD', checklist };
  }

  async moderate(admin: RequestUser, productId: string, decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES', note?: string) {
    if (decision !== 'APPROVE' && !note?.trim()) throw badRequest('REASON_REQUIRED', 'Indica el motivo para el vendedor.');
    await this.db.tx(async (c) => {
      const p = await this.db.one(
        `select p.status, s.status as seller_status from public.products p join public.sellers s on s.id = p.seller_id where p.id = $1 for update of p`,
        [productId],
        c,
      );
      if (!p) throw notFound('Producto');
      if (p.status !== 'PENDING_REVIEW') throw conflict('NOT_PENDING_REVIEW', 'El producto no está pendiente de revisión.');
      if (decision === 'APPROVE' && p.seller_status !== 'ACTIVE')
        throw conflict('SELLER_NOT_ACTIVE', 'Aprueba primero la tienda del vendedor.');
      const reviewStatus = decision === 'APPROVE' ? 'APPROVED' : decision === 'REJECT' ? 'REJECTED' : 'CHANGES_REQUESTED';
      const updated = await this.db.exec(
        `update public.product_moderation_reviews set status = $2, reviewed_by = $3, reviewed_at = now(), decision_reason = $4, updated_at = now()
          where product_id = $1 and status = 'PENDING'`,
        [productId, reviewStatus, admin.id, note?.trim() || null],
        c,
      );
      if (!updated)
        await this.db.exec(
          `insert into public.product_moderation_reviews (product_id, submitted_product_version, status, submitted_by, reviewed_by, decision_reason, submitted_at, reviewed_at)
           select id, version, $2, $3, $3, $4, now(), now() from public.products where id = $1`,
          [productId, reviewStatus, admin.id, note?.trim() || null],
          c,
        );
      // Approving the product approves the tax class the seller picked.
      if (decision === 'APPROVE') await this.db.exec(`update public.products set tax_class_pending = false where id = $1 and tax_class_pending`, [productId], c);
      await this.sellers.transition(c, productId, 'PENDING_REVIEW', decision === 'APPROVE' ? 'ACTIVE' : decision === 'REJECT' ? 'REJECTED' : 'DRAFT', admin.id,
        note?.trim() || (decision === 'APPROVE' ? 'Aprobado por moderación' : 'Moderación'));
    });
    this.mail.fire(() => this.mail.productModerated(productId, decision, note));
    return { ok: true };
  }

  /**
   * Suspends or reactivates a product. The action is explicit, so a repeated or stale request never does the opposite.
   * Only a published product is suspended. Reactivating undoes the suspension: a product that was not published when it
   * was suspended (possible with earlier versions) goes back to that state, and one without history to draft, so this
   * never publishes something that skipped the usual way.
   */
  async setProductSuspension(admin: RequestUser, productId: string, action: ProductSuspensionAction, reason?: string) {
    const why = reason?.trim() ?? '';
    if (action === 'SUSPEND' && !why) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    const status = await this.db.tx(async (c) => {
      const p = await this.db.one(`select status, tax_class_pending from public.products where id = $1 for update`, [productId], c);
      if (!p) throw notFound('Producto');
      if ((p.status === 'SUSPENDED') === (action === 'SUSPEND'))
        throw conflict('INVALID_TRANSITION', 'El producto ya cambió de estado. Actualiza la lista antes de continuar.');
      let to = 'SUSPENDED';
      if (action === 'SUSPEND') {
        if (!PUBLISHED_PRODUCT.includes(p.status)) throw conflict('PRODUCT_NOT_PUBLISHED', 'Solo se puede suspender un producto publicado.');
      } else {
        const before = await this.db.one<{ from_status: string | null }>(
          `select from_status from public.product_status_history where product_id = $1 and to_status = 'SUSPENDED' order by created_at desc limit 1`,
          [productId],
          c,
        );
        const from = before?.from_status ?? 'DRAFT';
        to = !PUBLISHED_PRODUCT.includes(from) ? from : p.tax_class_pending ? 'PENDING_REVIEW' : 'ACTIVE';
      }
      await this.sellers.transition(c, productId, p.status, to, admin.id, why || 'Reactivado por administración');
      return to;
    });
    return { ok: true, status };
  }

  // ------------------------------------------------------------------ sellers
  /** The sales column is for administrators only, like the store's finance in sellerDetail. */
  async sellersList(user: RequestUser, q: { status?: string; search?: string; page?: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.status) {
      params.push(q.status);
      where.push(`s.status = $${params.length}`);
    }
    if (q.search?.trim()) {
      params.push(likeText(q.search));
      where.push(`(coalesce(ssp.display_name, s.slug) ilike $${params.length} or u.email::text ilike $${params.length} or coalesce(up.display_name,'') ilike $${params.length})`);
    }
    const seesMoney = user.roles.includes('ADMIN') || user.roles.includes('SUPER_ADMIN');
    params.push(await this.settings.currency());
    const currency = `$${params.length}`;
    const size = await this.adminRows();
    const { rows, ...paging } = await readPage(q.page, size, (offset) => this.db.many(
      `select s.id, s.slug, s.status, s.verification_status, s.created_at, coalesce(ssp.display_name, s.slug) as name, ssp.logo_asset_id,
              coalesce(ssp.support_email::text, u.email::text) as email, coalesce(up.display_name, u.email::text) as owner,
              (select count(*) from public.products p where p.seller_id = s.id and p.status <> 'ARCHIVED')::int as products,
              (select coalesce(sum(sofs.customer_total - rf.total),0)::text from public.seller_orders so join public.orders o on o.id = so.order_id
                 join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${sellerOrderRefunds('so')}
                where so.seller_id = s.id and so.currency_code = ${currency} and ${soldSellerOrder('so', 'o')}) as sales,
              (select d.percentage_rate::text from public.business_rule_groups g
                 join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE' and v.effective_from <= now() and (v.effective_to is null or v.effective_to > now())
                 join public.commission_rule_definitions d on d.rule_version_id = v.id
                where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'SELLER' and g.scope_seller_id = s.id limit 1) as own_commission,
              count(*) over() as total
         from public.sellers s join public.users u on u.id = s.owner_user_id left join public.user_profiles up on up.user_id = u.id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        ${where.length ? 'where ' + where.join(' and ') : ''} order by s.created_at desc, s.id limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, size, offset],
    ));
    const counts = await this.db.one(
      `select count(*)::int as total, count(*) filter (where status = 'ACTIVE')::int as active,
              count(*) filter (where status = 'PENDING_VERIFICATION')::int as pending, count(*) filter (where status = 'SUSPENDED')::int as suspended
         from public.sellers`,
    );
    return {
      items: rows.map((r: any) => ({
        id: r.id, slug: r.slug, name: r.name, email: r.email, owner: r.owner, status: r.status, verificationStatus: r.verification_status,
        createdAt: r.created_at, products: r.products, sales: seesMoney ? r.sales : null, ownCommission: seesMoney && r.own_commission != null ? Number(r.own_commission) : null, logoUrl: r.logo_asset_id ? mediaUrl(r.logo_asset_id) : null,
      })),
      counts,
      ...paging,
    };
  }

  /** Moderators review the store and its owner; its money (sales, balance, payout accounts) is for admins only. */
  async sellerDetail(user: RequestUser, sellerId: string) {
    const admin = user.roles.includes('ADMIN') || user.roles.includes('SUPER_ADMIN');
    const store = await this.sellers.store(sellerId);
    const [owner, stats, accounts, commission, locations] = await Promise.all([
      this.db.one(
        `select u.id, u.email::text as email, coalesce(up.display_name, u.email::text) as name, up.phone, u.created_at
           from public.sellers s join public.users u on u.id = s.owner_user_id left join public.user_profiles up on up.user_id = u.id where s.id = $1`,
        [sellerId],
      ),
      admin ? this.sellers.finance(sellerId, 365) : null,
      admin ? this.sellers.payoutAccounts(sellerId) : null,
      admin ? this.sellerCommission(sellerId) : null,
      this.sellers.locations(sellerId),
    ]);
    const history = await this.db.many(
      `select h.from_status, h.to_status, h.reason, h.created_at from public.seller_status_history h where h.seller_id = $1 order by h.created_at desc limit 20`,
      [sellerId],
    );
    const names = accounts?.length ? await this.holderChecks(accounts.map((a: any) => ({ sellerId, holder: a.metadata?.holder_name }))) : null;
    return { store, locations, owner, finance: stats, payoutAccounts: accounts?.map((a: any, i: number) => ({ ...a, names: names?.[i] ?? null })) ?? null, commission, history };
  }

  /** Internal review of an active store's declared tax details (receipts, KYB). It gives no public badge. */
  private async sellerVerification(admin: RequestUser, sellerId: string, approve: boolean, reason?: string) {
    if (!approve && !reason?.trim()) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    await this.db.tx(async (c) => {
      const s = await this.db.one(
        `select s.verification_status, s.status, slp.legal_name, slp.registration_country_code, (slp.tax_identifier_ciphertext is not null) as has_tax
           from public.sellers s left join public.seller_legal_profiles slp on slp.seller_id = s.id where s.id = $1 for update of s`,
        [sellerId],
        c,
      );
      if (!s) throw notFound('Vendedor');
      if (approve && !(s.legal_name && s.has_tax && s.registration_country_code))
        throw conflict('SELLER_LEGAL_INCOMPLETE', 'La tienda aún no ha completado sus datos fiscales.');
      if (approve && s.verification_status === 'VERIFIED') return;
      await this.db.exec(`update public.sellers set verification_status = $2, version = version + 1 where id = $1`, [sellerId, approve ? 'VERIFIED' : 'FAILED'], c);
      await this.db.optional(c, () =>
        this.db.exec(
          `update public.seller_verifications set status = $2, reviewed_at = now(), reviewed_by = $3,
                  verified_at = case when $2 = 'VERIFIED' then now() end, rejected_at = case when $2 = 'REJECTED' then now() end,
                  failure_reason = $4
            where seller_id = $1 and status in ('PENDING','SUBMITTED','IN_REVIEW')`,
          [sellerId, approve ? 'VERIFIED' : 'REJECTED', admin.id, approve ? null : reason!.trim()],
          c,
        ),
      );
      // seller_status_history only records status changes (from <> to); this one is logged instead.
      this.sellerLog.log(`seller ${sellerId}: ${approve ? 'Datos fiscales verificados' : `Verificación rechazada: ${reason!.trim()}`} by ${admin.id}`);
    });
    return this.sellerDetail(admin, sellerId);
  }

  /**
   * Withdraws «Identidad verificada» (administrators only). Granting it goes through a reviewed request
   * with documents (IdentityVerificationService), never through this action.
   */
  private async revokeIdentity(admin: RequestUser, sellerId: string, reason?: string) {
    if (!admin.roles.includes('ADMIN') && !admin.roles.includes('SUPER_ADMIN')) throw forbidden('Solo un administrador puede retirar la identidad verificada.');
    if (!reason?.trim()) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    await this.db.tx(async (c) => {
      const s = await this.db.one(`select identity_verified_at from public.sellers where id = $1 for update`, [sellerId], c);
      if (!s) throw notFound('Vendedor');
      if (!s.identity_verified_at) return;
      await this.db.exec(
        `update public.sellers set identity_verified_at = null, identity_verified_by = null, identity_verification_method = null, version = version + 1 where id = $1`,
        [sellerId],
        c,
      );
      // seller_status_history only records status changes (from <> to); this one is logged instead.
      this.sellerLog.log(`seller ${sellerId}: ${`Identidad verificada retirada: ${reason.trim()}`} by ${admin.id}`);
    });
    return this.sellerDetail(admin, sellerId);
  }

  async sellerAction(admin: RequestUser, sellerId: string, action: SellerAdminAction, reason?: string) {
    if (action === 'VERIFY' || action === 'REJECT_VERIFICATION') return this.sellerVerification(admin, sellerId, action === 'VERIFY', reason);
    if (action === 'REVOKE_IDENTITY') return this.revokeIdentity(admin, sellerId, reason);
    await this.db.tx(async (c) => {
      const s = await this.db.one(`select status, owner_user_id, suspended_at from public.sellers where id = $1 for update`, [sellerId], c);
      if (!s) throw notFound('Vendedor');
      let to: string;
      if (action === 'APPROVE' && ['PENDING_VERIFICATION', 'DRAFT', 'REJECTED'].includes(s.status)) to = 'ACTIVE';
      else if (action === 'REJECT' && ['PENDING_VERIFICATION', 'DRAFT'].includes(s.status)) to = 'REJECTED';
      else if (action === 'SUSPEND' && s.status === 'ACTIVE') to = 'SUSPENDED';
      else if (action === 'REACTIVATE' && s.status === 'SUSPENDED') to = 'ACTIVE';
      else throw conflict('INVALID_TRANSITION', 'Acción no válida para el estado actual de la tienda.');
      if ((action === 'REJECT' || action === 'SUSPEND') && !reason?.trim()) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
      await this.db.exec(
        `update public.sellers set status = $2,
                activated_at = case when $2 = 'ACTIVE' then coalesce(activated_at, now()) else activated_at end,
                suspended_at = case when $2 = 'SUSPENDED' then now() else null end,
                verification_status = case when $3 = 'APPROVE' then 'VERIFIED' when $3 = 'REJECT' then 'FAILED' else verification_status end,
                version = version + 1
          where id = $1`,
        [sellerId, to, action],
        c,
      );
      await this.db.exec(
        `insert into public.seller_status_history (seller_id, from_status, to_status, changed_by, reason) values ($1,$2,$3,$4,$5)`,
        [sellerId, s.status, to, admin.id, reason?.trim() || (action === 'APPROVE' ? 'Tienda aprobada' : 'Reactivada')],
        c,
      );
      // Optional step under a savepoint: a plain catch would leave the whole transaction aborted.
      if (action === 'APPROVE' || action === 'REJECT')
        await this.db.optional(c, () =>
          this.db.exec(
            `update public.seller_verifications set status = $2, reviewed_at = now(), reviewed_by = $3,
                    verified_at = case when $2 = 'VERIFIED' then now() end, rejected_at = case when $2 = 'REJECTED' then now() end,
                    failure_reason = $4
              where seller_id = $1 and status in ('PENDING','SUBMITTED','IN_REVIEW')`,
            [sellerId, action === 'APPROVE' ? 'VERIFIED' : 'REJECTED', admin.id, action === 'REJECT' ? reason : null],
            c,
          ),
        );
      if (to === 'SUSPENDED')
        await this.db.exec(
          `update public.products set status = 'PAUSED', paused_at = now() where seller_id = $1 and status = 'ACTIVE'`,
          [sellerId],
          c,
        );
      // Reactivation restores the listings the suspension paused (not the ones the seller paused earlier).
      if (action === 'REACTIVATE' && s.suspended_at)
        await this.db.exec(
          `update public.products set status = 'ACTIVE', paused_at = null where seller_id = $1 and status = 'PAUSED' and paused_at >= $2`,
          [sellerId, s.suspended_at],
          c,
        );
      invalidateUserCache(s.owner_user_id);
    });
    this.mail.fire(() => this.mail.sellerStatusChanged(sellerId, action, reason));
    return this.sellerDetail(admin, sellerId);
  }

  /** "Nuevo vendedor": creates the owner account (if needed) and the store, already approved. */
  async createSeller(admin: RequestUser, input: OnboardingInput & { ownerName: string; ownerEmail: string; password?: string }) {
    let ownerId = await this.supa.findUserIdByEmail(input.ownerEmail.trim().toLowerCase());
    let tempPassword: string | undefined;
    if (!ownerId) {
      tempPassword = input.password || `Nx${randomUUID().replace(/-/g, '').slice(0, 10)}9`;
      // Created by staff on the owner's behalf: the address is verified out of band.
      const u = await this.supa.createUser(input.ownerEmail.trim().toLowerCase(), tempPassword, input.ownerName, { confirmed: true });
      ownerId = u.id;
      await this.db.exec(`insert into public.user_profiles (user_id, display_name) values ($1,$2) on conflict (user_id) do nothing`, [ownerId, input.ownerName]);
    }
    const owner = { id: ownerId, email: input.ownerEmail, status: 'ACTIVE', roles: ['CUSTOMER'], sellers: await this.db.many(`select id, slug, status, true as "isOwner" from public.sellers where owner_user_id = $1`, [ownerId]) } as RequestUser;
    const r = await this.sellers.onboard(owner, input);
    await this.sellerAction(admin, r.sellerId, 'APPROVE');
    return { sellerId: r.sellerId, ownerEmail: input.ownerEmail, temporaryPassword: tempPassword ?? null };
  }

  /** For each payout method, whether its holder is the owner, the legal name or the tax form of its store. Null when that can't be read. */
  private async holderChecks(methods: { sellerId: string; holder?: string | null }[]): Promise<(NameCheck[] | null)[]> {
    const stores = await this.db
      .many<StoreNames & { seller_id: string }>(
        `select s.id as seller_id, up.first_name, up.last_name, up.display_name, slp.legal_name,
                f.form_type, f.status as form_status, f.name as form_name, f.business_name as form_business_name
           from public.sellers s
           left join public.user_profiles up on up.user_id = s.owner_user_id
           left join public.seller_legal_profiles slp on slp.seller_id = s.id
           left join lateral (select x.form_type, x.status, x.name, x.business_name from public.nx_seller_tax_forms x
                               where x.seller_id = s.id and x.status in ('SUBMITTED','APPROVED') order by x.created_at desc limit 1) f on true
          where s.id = any($1::uuid[])`,
        [[...new Set(methods.map((m) => m.sellerId))]],
      )
      .catch((e: any) => (this.payoutLog.warn(`payout holder names: ${e?.message ?? e}`), []));
    return methods.map((m) => {
      const s = stores.find((x) => x.seller_id === m.sellerId);
      return s ? checkHolder(m.holder, s) : null;
    });
  }

  /** Admin → Métodos de cobro: the payout methods of every store, with how many are waiting. No account numbers here. */
  async payoutAccountsQueue(q: { status?: string; q?: string; page?: string }) {
    const status: PayoutAccountStage = q.status && Object.hasOwn(PAYOUT_ACCOUNT_STAGES, q.status) ? (q.status as PayoutAccountStage) : 'pending';
    const search = q.q?.trim() ? `%${q.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
    const from = `from public.seller_payout_accounts pa join public.sellers s on s.id = pa.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where pa.status <> 'DISABLED' and ($1::text is null or pa.verification_status = $1)
            and ($2::text is null or coalesce(ssp.display_name, s.slug) ilike $2 or pa.metadata->>'holder_name' ilike $2 or pa.display_label ilike $2)`;
    const filter = [PAYOUT_ACCOUNT_STAGES[status], search];
    const [pageSize, counts, [found]] = await Promise.all([
      this.settings.get('catalog.listing').then((l) => l.sellerStats.adminListRows),
      this.db.many<{ status: string; n: number }>(
        `select verification_status as status, count(*)::int as n from public.seller_payout_accounts where status <> 'DISABLED' group by 1`,
      ),
      this.db.many<{ total: number }>(`select count(*)::int as total ${from}`, filter),
    ]);
    const total = found?.total ?? 0;
    // Reviewing the last method of the last page leaves that page empty: the previous one is served instead.
    const page = pageWithin(q.page, total, pageSize);
    // The one waiting longest goes first; the ones already reviewed, newest first.
    const rows = await this.db.many(
      `select pa.id, pa.seller_id as "sellerId", coalesce(ssp.display_name, s.slug) as seller, pa.method_code as "methodCode", pa.display_label as label,
              pa.display_last4 as last4, pa.country_code as "countryCode", pa.verification_status as "verificationStatus", pa.metadata->>'holder_name' as holder,
              pa.metadata->>'currency' as currency, pa.created_at as "createdAt", pa.verified_at as "verifiedAt"
         ${from}
        order by case when pa.verification_status = 'PENDING' then 0 else 1 end,
                 case when pa.verification_status = 'PENDING' then pa.created_at end, pa.created_at desc, pa.id
        limit $3 offset $4`,
      [...filter, pageSize, (page - 1) * pageSize],
    );
    // Who decided and why comes from the audit trail; the list works without it.
    const reviewed = rows.filter((r: any) => r.verificationStatus !== 'PENDING').map((r: any) => r.id);
    const decisions = new Map<string, any>();
    if (reviewed.length)
      for (const d of await this.db
        .many(
          `select distinct on (e.entity_id) e.entity_id, e.occurred_at, e.metadata->>'reason' as reason, e.metadata->'reasons' as reasons, up.display_name as reviewer
             from public.audit_events e left join public.user_profiles up on up.user_id = e.actor_user_id
            where e.entity_type = 'seller_payout_account' and e.entity_id = any($1::uuid[]) and e.action_code in ('PAYOUT.ACCOUNT.VERIFIED','PAYOUT.ACCOUNT.REJECTED')
            order by e.entity_id, e.occurred_at desc`,
          [reviewed],
        )
        .catch((e: any) => (this.payoutLog.warn(`payout account decisions: ${e?.message ?? e}`), [])))
        decisions.set(d.entity_id, d);
    const names = rows.length ? await this.holderChecks(rows as any[]) : [];
    const n = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
    return {
      status,
      counts: { pending: n('PENDING'), verified: n('VERIFIED'), rejected: n('FAILED') },
      page,
      pageSize,
      total,
      items: rows.map((r: any, i: number) => {
        const d = decisions.get(r.id);
        return { ...r, names: names[i] ?? null, reviewedAt: d?.occurred_at ?? r.verifiedAt ?? null, reviewer: d?.reviewer ?? null, ...(r.verificationStatus === 'FAILED' ? { reason: d?.reason ?? null, reasons: d?.reasons ?? null } : { reason: null, reasons: null }) };
      }),
    };
  }

  async payoutRejectionReasons() {
    return { reasons: await this.settings.get('finance.payout_rejection_reasons') };
  }

  /** `reasonIds`: causes ticked in the list of finance.payout_rejection_reasons; at least one to reject. */
  async verifyPayoutAccount(admin: RequestUser, accountId: string, approve: boolean, reasonIds?: string[]) {
    const why = approve ? null : chosenRejections(await this.settings.get('finance.payout_rejection_reasons'), reasonIds);
    if (!approve && !why) throw badRequest('REASON_REQUIRED', 'Elige al menos un motivo de la lista. Si no la ves o cambió, recarga la página.');
    // A rejected method stays visible to the store as "Rechazado" (RESTRICTED) so it knows to replace it.
    const a = await this.db.one<{ seller_id: string; display_label: string; owner_user_id: string }>(
      `update public.seller_payout_accounts pa set status = $2, verification_status = $3, verified_at = case when $3 = 'VERIFIED' then now() end
         from public.sellers s
        where pa.id = $1 and s.id = pa.seller_id and pa.status <> 'DISABLED'
        returning pa.seller_id, pa.display_label, s.owner_user_id`,
      [accountId, approve ? 'ACTIVE' : 'RESTRICTED', approve ? 'VERIFIED' : 'FAILED'],
    );
    if (!a) throw notFound('Método de cobro');
    this.payoutLog.log(`payout account ${accountId} ${approve ? 'verified' : 'rejected'} by ${admin.id}`);
    const said = (l: keyof RejectionText) => why?.texts.map((x) => x[l]).join(' ') ?? '';
    await recordAudit(this.db, {
      actorId: admin.id, action: approve ? 'PAYOUT.ACCOUNT.VERIFIED' : 'PAYOUT.ACCOUNT.REJECTED', entityType: 'seller_payout_account', entityId: accountId,
      // `reasons`: the texts as they were that day, for the store and the panel.
      meta: { sellerId: a.seller_id, reason: said('es') || null, ...(why ? { reasonIds: why.ids, reasons: why.texts } : {}) },
    });
    const dedupeKey = `payout-account-${accountId}-${why ? `ko-${createHash('sha256').update(why.ids.join()).digest('hex').slice(0, 16)}` : 'ok'}`;
    await this.notifications.notify(a.owner_user_id, {
      category: 'PAYMENTS', eventType: approve ? 'PAYOUT_ACCOUNT_VERIFIED' : 'PAYOUT_ACCOUNT_REJECTED', entityType: 'SELLER_PAYOUT_ACCOUNT', entityId: accountId,
      url: '/vendedor/metodos-cobro', // A retry sends nothing new; another rejection with other causes does reach the store.
      dedupeKey,
      title: approve ? `Método de cobro verificado: ${a.display_label}` : `Método de cobro rechazado: ${a.display_label}`,
      body: approve ? 'Ya puedes solicitar retiros a este método.' : `Corrige esto y agrega el método de nuevo: ${said('es')}`,
      localized: {
        en: { title: approve ? `Payout method verified: ${a.display_label}` : `Payout method rejected: ${a.display_label}`, body: approve ? 'You can now request payouts to this method.' : `Fix this and add the method again: ${said('en')}` },
        fr: { title: approve ? `Moyen de versement vérifié : ${a.display_label}` : `Moyen de versement refusé : ${a.display_label}`, body: approve ? 'Vous pouvez maintenant demander des versements vers ce moyen.' : `Corrigez ceci et ajoutez à nouveau le moyen : ${said('fr')}` },
        ht: { title: approve ? `Metòd peman verifye: ${a.display_label}` : `Metòd peman refize: ${a.display_label}`, body: approve ? 'Kounye a ou ka mande retrè sou metòd sa a.' : `Korije sa epi ajoute metòd la ankò: ${said('ht')}` },
        pt: { title: approve ? `Método de recebimento verificado: ${a.display_label}` : `Método de recebimento recusado: ${a.display_label}`, body: approve ? 'Você já pode solicitar saques para este método.' : `Corrija isto e adicione o método novamente: ${said('pt')}` },
      },
    });
    this.mail.fire(() => this.mail.payoutAccountReviewed(accountId, approve, why?.texts ?? [], dedupeKey));
    return { ok: true };
  }

  /**
   * Full destination of a payout method (decrypted), so finance can verify it and send the money.
   * Admin only; every read is logged.
   */
  async payoutAccountDetails(admin: RequestUser, accountId: string) {
    const r = await this.db.one<{ method_code: string; destination_details_ciphertext: Buffer | null; external_destination_id: string | null; metadata: any; country_code: string }>(
      `select method_code, destination_details_ciphertext, external_destination_id, metadata, country_code from public.seller_payout_accounts where id = $1`,
      [accountId],
    );
    if (!r) throw notFound('Método de cobro');
    // Same second-factor rule as the batch bank files: both show full account numbers.
    if ((await this.settings.get('finance.payout_batches')).files.requireMfa && admin.aal !== 'aal2')
      throw new AppError('MFA_REQUIRED', 'Para ver los datos completos de la cuenta escribe el código de tu app de autenticación.', HttpStatus.FORBIDDEN);
    this.payoutLog.log(`payout account ${accountId} details viewed by ${admin.id}`);
    let d: Record<string, string | undefined> = {};
    if (r.destination_details_ciphertext) {
      try {
        d = JSON.parse(decrypt(r.destination_details_ciphertext));
      } catch {
        throw conflict('PAYOUT_DETAILS_UNREADABLE', 'No se pudieron leer los datos cifrados de este método.');
      }
    }
    return {
      method: r.method_code,
      holderName: d.holder_name ?? r.metadata?.holder_name ?? null,
      bankName: d.bank_name ?? null,
      accountNumber: d.account_number ?? null,
      accountType: d.account_type ?? null,
      routingOrSwift: d.routing_or_swift ?? null,
      documentId: d.document_id ?? null,
      email: d.email ?? null,
      phone: d.phone ?? null,
      externalId: r.external_destination_id,
      currency: r.metadata?.currency ?? null,
      countryCode: r.country_code,
    };
  }

  // ------------------------------------------------------------------ categories
  /** Attributes linked to a category (and inherited from its ancestors) with their input mode and options. */
  async categoryAttributes(categoryId: string) {
    const rows = await this.db.many(
      `with recursive up as (select id, parent_id, name, 0 as depth from public.categories where id = $1
                              union all select c.id, c.parent_id, c.name, up.depth + 1 from public.categories c join up on c.id = up.parent_id where up.depth < 20)
       select * from (
         select distinct on (ad.id) ad.id, ad.code, ad.name, ad.data_type, ad.unit_code, ad.validation_rules, cad.is_required, cad.is_filterable, cad.sort_order,
                up.depth, up.name as from_category,
                (select count(*)::int from public.product_attribute_values v where v.attribute_definition_id = ad.id) as used_values
           from public.category_attribute_definitions cad join up on up.id = cad.category_id
           join public.attribute_definitions ad on ad.id = cad.attribute_definition_id
          where ad.status = 'ACTIVE'
          order by ad.id, up.depth) x
        order by x.depth, x.sort_order, x.name`,
      [categoryId],
    );
    return rows.map((r: any) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      dataType: r.data_type,
      unit: r.unit_code,
      required: r.is_required,
      filterable: r.is_filterable,
      inherited: r.depth > 0,
      fromCategory: r.depth > 0 ? r.from_category : null,
      input: attributeInput(r),
      options: attributeOptions(r),
      usedValues: r.used_values,
    }));
  }

  /** Sets the input mode and options of a text attribute (shared by every category that uses it). */
  async updateAttributeConfig(id: string, input: { input: 'select' | 'combobox' | 'text'; options: { value?: string; label: string; labelEn?: string }[] }) {
    return this.db.tx(async (c) => {
      const def = await this.db.one(`select id, data_type, validation_rules from public.attribute_definitions where id = $1 for update`, [id], c);
      if (!def) throw notFound('Atributo');
      if (def.data_type !== 'TEXT') throw badRequest('ATTRIBUTE_NOT_TEXT', 'Solo los atributos de texto admiten lista de opciones.');
      const slug = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
      const options = input.input === 'text' ? [] : input.options.map((o) => ({ value: o.value || slug(o.label), label: o.label.trim(), labelEn: o.labelEn?.trim() || o.label.trim() }));
      if (options.some((o) => !o.value)) throw badRequest('OPTION_INVALID', 'Cada opción necesita un nombre con letras o números.');
      const dup = options.find((o, i) => options.findIndex((x) => x.value === o.value || x.label.toLowerCase() === o.label.toLowerCase()) !== i);
      if (dup) throw badRequest('OPTION_DUPLICATE', 'Hay opciones repetidas.');
      if (input.input === 'select' && !options.length) throw badRequest('OPTIONS_REQUIRED', 'Una lista cerrada necesita al menos una opción.');
      // A closed list can't orphan values products already use.
      if (input.input === 'select') {
        const stray = await this.db.one<{ n: number }>(
          `select count(*)::int n from public.product_attribute_values where attribute_definition_id = $1 and value_text is not null and not (value_text = any($2::text[]))`,
          [id, options.map((o) => o.value)],
          c,
        );
        if (stray?.n) throw conflict('OPTIONS_IN_USE', 'Hay productos con valores que no están en la lista. Agrégalos como opciones o usa una lista abierta.');
      }
      const rules = { ...(def.validation_rules ?? {}), input: input.input, options };
      await this.db.exec(`update public.attribute_definitions set validation_rules = $2::jsonb, version = version + 1 where id = $1`, [id, JSON.stringify(rules)], c);
      return { id, input: input.input, options };
    });
  }

  async categoriesAdmin(q: { search?: string; status?: string }) {
    const rows = await this.db.many(
      `select c.id, c.parent_id, c.name, c.slug, c.status, c.sort_order, c.updated_at, c.tax_class,
              (select count(*) from public.categories k where k.parent_id = c.id and k.status <> 'ARCHIVED')::int as children,
              (with recursive t as (select id from public.categories where id = c.id union all select k.id from public.categories k join t on k.parent_id = t.id)
               select count(*) from public.products p where p.category_id in (select id from t) and p.status <> 'ARCHIVED')::int as products
         from public.categories c
        where c.status <> 'ARCHIVED' and ($1::text is null or c.name ilike '%' || $1 || '%' or c.slug ilike '%' || $1 || '%')
          and ($2::text is null or c.status = $2)
        order by c.sort_order, c.name`,
      [q.search?.trim() || null, q.status || null],
    );
    return rows.map((r: any) => ({ id: r.id, parentId: r.parent_id, name: r.name, slug: r.slug, status: r.status, sortOrder: r.sort_order, taxClass: r.tax_class, updatedAt: r.updated_at, children: r.children, products: r.products }));
  }

  async saveCategory(input: { id?: string; name: string; parentId?: string | null; status?: 'ACTIVE' | 'INACTIVE'; sortOrder?: number; description?: string; taxClass?: TaxClass }) {
    invalidateCached('catalog:categories');
    const slugBase = slugify(input.name, 60);
    return this.db.tx(async (c) => {
      if (input.parentId) {
        const parent = await this.db.one(`select id from public.categories where id = $1 and status <> 'ARCHIVED'`, [input.parentId], c);
        if (!parent) throw badRequest('PARENT_INVALID', 'Categoría padre inválida.');
      }
      if (input.id) {
        const r = await this.db.one(
          `update public.categories set name = $2, parent_id = $3, status = coalesce($4, status), sort_order = coalesce($5, sort_order),
                  description = coalesce($6, description), tax_class = coalesce($7, tax_class), version = version + 1
            where id = $1 returning id`,
          [input.id, input.name.trim(), input.parentId ?? null, input.status ?? null, input.sortOrder ?? null, input.description ?? null, input.taxClass ?? null],
          c,
        );
        if (!r) throw notFound('Categoría');
        return { id: r.id };
      }
      let slug = slugBase;
      for (let i = 2; await this.db.one(`select 1 from public.categories where slug = $1`, [slug], c); i++) slug = `${slugBase}-${i}`;
      const r = await this.db.one(
        `insert into public.categories (parent_id, name, slug, description, status, sort_order, tax_class) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [input.parentId ?? null, input.name.trim(), slug, input.description ?? null, input.status ?? 'ACTIVE', input.sortOrder ?? 100, input.taxClass ?? 'STANDARD'],
        c,
      );
      return { id: r!.id };
    });
  }

  async archiveCategory(id: string) {
    invalidateCached('catalog:categories');
    const used = await this.db.one(
      `with recursive t as (select id from public.categories where id = $1 union all select k.id from public.categories k join t on k.parent_id = t.id)
       select (select count(*) from public.products where category_id in (select id from t) and status <> 'ARCHIVED')::int as products,
              (select count(*) from t join public.categories k on k.id = t.id where k.id <> $1 and k.status <> 'ARCHIVED')::int as children`,
      [id],
    );
    if (used!.products > 0) throw conflict('CATEGORY_IN_USE', 'La categoría tiene productos. Muévelos antes de archivarla.');
    if (used!.children > 0) throw conflict('CATEGORY_HAS_CHILDREN', 'Archiva primero las subcategorías.');
    await this.db.exec(`update public.categories set status = 'ARCHIVED', archived_at = now() where id = $1`, [id]);
    return { ok: true };
  }

  // ------------------------------------------------------------------ commissions & payouts
  async commissions(q: { from?: string; to?: string }) {
    const currency = await this.settings.currency();
    const from = q.from ?? new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
    const to = q.to ?? new Date().toISOString();
    const [rows, kpis, monthly, rule] = await Promise.all([
      this.db.many(
        `select s.id, s.public_number, coalesce(ssp.display_name, s.slug) as name, coalesce(sum(x.sales),0)::text as sales,
                coalesce(sum(x.commission),0)::text as commission, coalesce(sum(x.net),0)::text as net,
                coalesce(bp.available_amount,0)::text as available, (coalesce(bp.pending_amount,0) - ${TEST_PENDING('s.id')})::text as pending,
                coalesce(bp.reserve_amount,0)::text as in_payout,
                (select max(p.paid_at) from public.payouts p where p.seller_id = s.id and p.status = 'PAID') as last_paid_at,
                (select p.status from public.payouts p where p.seller_id = s.id order by p.requested_at desc limit 1) as last_payout_status
           from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
           left join (select so.seller_id, sofs.product_net_amount - rf.products as sales, sofs.platform_commission_total - rf.commission as commission,
                             ${sellerNetExpr('sofs', 'rf')} as net
                        from public.seller_orders so join public.orders o on o.id = so.order_id
                        join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${sellerOrderRefunds('so')}
                       where ${soldSellerOrder('so', 'o')} and so.currency_code = $3 and o.placed_at >= $1 and o.placed_at < $2) x on x.seller_id = s.id
           left join public.seller_balance_projections bp on bp.seller_id = s.id and bp.currency_code = $3
          where s.status in ('ACTIVE','SUSPENDED')
          group by s.id, ssp.display_name, bp.available_amount, bp.pending_amount, bp.reserve_amount order by sum(x.sales) desc nulls last`,
        [from, to, currency],
      ),
      this.db.one(
        `select (select coalesce(sum(ofs.platform_commission_total - rf.commission),0)::text from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id
                  ${orderRefunds('o')} where o.placed_at >= date_trunc('month', now()) and ${soldOrder('o')} and o.currency_code = $1) as month_commission,
                (select coalesce(sum(requested_amount),0)::text from public.payouts where status in ('REQUESTED','APPROVAL_REQUIRED','APPROVED','PROCESSING') and currency_code = $1) as payouts_pending,
                (select coalesce(sum(requested_amount),0)::text from public.payouts where status = 'PAID' and currency_code = $1) as payouts_paid,
                (select count(*) from public.payouts where status in ('REQUESTED','APPROVAL_REQUIRED','APPROVED','PROCESSING') and currency_code = $1)::int as payouts_pending_count,
                (select count(*) from public.payouts where status = 'PAID' and currency_code = $1)::int as payouts_paid_count,
                (select count(*) from public.seller_balance_projections where available_amount > 0 and currency_code = $1)::int as sellers_with_balance,
                (select coalesce(sum(available_amount),0)::text from public.seller_balance_projections where available_amount > 0 and currency_code = $1) as sellers_available`,
        [currency],
      ),
      this.db.many(
        `select to_char(m, 'YYYY-MM') as month, coalesce(sum(x.commission),0)::text as commission
           from generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') m
           left join (select date_trunc('month', o.placed_at) as month, ofs.platform_commission_total - rf.commission as commission
                        from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id ${orderRefunds('o')}
                       where ${soldOrder('o')} and o.currency_code = $1) x on x.month = m
          group by m order by m`,
        [currency],
      ),
      this.currentCommission(),
    ]);
    // What is still to be approved or paid is asked apart: an old one must not drop out of the list behind 300 newer ones.
    const open = [...PAYOUT_STAGES.pending, ...PAYOUT_STAGES.approved];
    const [waiting, closed, held] = await Promise.all([
      this.payouts({ statuses: open, limit: 300 }),
      this.payouts({ statuses: [...PAYOUT_STAGES.paid, ...PAYOUT_STAGES.closed], limit: 300 }),
      this.reserveHeldBySeller(currency),
    ]);
    const payouts = [...waiting, ...closed];
    // Part of the available balance may be held by the rolling reserve: the store cannot withdraw it yet.
    const heldTotal = [...held.values()].reduce((a, b) => a + toMinor(b), 0n);
    return {
      currency,
      period: { from, to },
      kpis: { ...kpis, sellers_held: fromMinor(heldTotal) },
      commissionRate: rule?.rate ?? null,
      sellers: rows.map((r: any) => ({
        id: r.id, code: `VND-${String(r.public_number).padStart(3, '0')}`, name: r.name, sales: r.sales, commission: r.commission, net: r.net,
        available: r.available, held: held.get(r.id) ?? '0', inPayout: r.in_payout, pending: r.pending, lastPaidAt: r.last_paid_at, lastPayoutStatus: r.last_payout_status,
      })),
      monthly,
      payouts,
    };
  }

  /** Rolling-reserve money still held per store (part of its available balance it cannot withdraw yet). */
  private async reserveHeldBySeller(currency: string) {
    const out = new Map<string, string>();
    const ready = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_seller_reserve_holds') is not null as ok`);
    if (!ready?.ok) return out;
    for (const r of await this.db.many<{ seller_id: string; held: string }>(
      // Never more than the available balance (debt recovery may already have used held money).
      `select h.seller_id, least(sum(h.amount), greatest(coalesce(max(bp.available_amount),0),0))::numeric(18,2)::text as held
         from public.nx_seller_reserve_holds h
         left join public.seller_balance_projections bp on bp.seller_id = h.seller_id and bp.currency_code = h.currency_code
        where h.currency_code = $1 and h.released_early_at is null and h.release_at > now() group by h.seller_id`,
      [currency],
    ))
      out.set(r.seller_id, r.held);
    return out;
  }

  async currentCommission() {
    const r = await this.db.one(
      `select v.id, d.percentage_rate::text as rate, v.effective_from from public.business_rule_groups g
         join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
         join public.commission_rule_definitions d on d.rule_version_id = v.id
        where g.code = 'RD-GLOBAL-COMMISSION' order by v.effective_from desc limit 1`, // stable internal rule code
    );
    return r ? { versionId: r.id, rate: Number(r.rate), effectiveFrom: r.effective_from } : null;
  }

  // ------------------------------------------------------------------ per-store commission
  /** The store's own commission (if any), the global one and the store's history of own rates. */
  async sellerCommission(sellerId: string) {
    const [global, versions] = await Promise.all([
      this.currentCommission(),
      this.db.many<SellerCommissionVersion>(
        `select v.id, d.percentage_rate::text as rate, v.status, v.effective_from, v.effective_to, v.notes,
                coalesce(up.display_name, u.email::text) as by
           from public.business_rule_groups g
           join public.business_rule_versions v on v.rule_group_id = g.id and v.status in ('ACTIVE','SCHEDULED','SUPERSEDED','EXPIRED')
           join public.commission_rule_definitions d on d.rule_version_id = v.id
           left join public.users u on u.id = v.created_by left join public.user_profiles up on up.user_id = u.id
          where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'SELLER' and g.scope_seller_id = $1
          order by v.effective_from desc, v.version_number desc limit 20`,
        [sellerId],
      ),
    ]);
    return describeSellerCommission(versions, global?.rate ?? null);
  }

  /**
   * Gives the store its own commission from now on (replacing any previous own rate), optionally until a date;
   * after that date checkout charges the global commission again. Every version keeps who set it (rule history).
   */
  async setSellerCommission(admin: RequestUser, sellerId: string, input: SellerCommissionInput) {
    const { rate, until, note } = parseSellerCommission(input);
    const owner = await this.db.tx(async (c) => {
      const s = await this.db.one<{ owner_user_id: string }>(`select owner_user_id from public.sellers where id = $1 for update`, [sellerId], c);
      if (!s) throw notFound('Vendedor');
      let g = await this.db.one<{ id: string }>(
        `select id from public.business_rule_groups where rule_type_code = 'PLATFORM_COMMISSION' and scope_type_code = 'SELLER' and scope_seller_id = $1 for update`,
        [sellerId],
        c,
      );
      if (!g)
        g = await this.db.one<{ id: string }>(
          `insert into public.business_rule_groups (rule_type_code, code, name, description, scope_type_code, scope_seller_id, priority, application_mode, created_by)
           values ('PLATFORM_COMMISSION',$1,'Comisión propia de la tienda','Sustituye a la comisión global para esta tienda mientras está vigente.','SELLER',$2,0,'EXCLUSIVE',$3) returning id`,
          [sellerCommissionGroupCode(sellerId), sellerId, admin.id],
          c,
        );
      const v = await this.db.one<{ id: string }>(
        `select (public.create_business_rule_version($1,$2,'{}'::jsonb,$3,'APPLICATION','Comisión propia de la tienda desde administración',null)).id as id`,
        [g!.id, admin.id, note],
        c,
      );
      await this.db.exec(
        `insert into public.commission_rule_definitions (rule_version_id, calculation_type, calculation_base_code, percentage_rate, rounding_mode)
         values ($1,'PERCENTAGE','PRODUCT_AFTER_DISCOUNT',$2,'ROUND_HALF_UP')`,
        [v!.id, rate.toFixed(4)],
        c,
      );
      await this.db.exec(`select public.publish_business_rule_version($1,$2,now(),'APPLICATION','Comisión propia de la tienda desde administración',null)`, [v!.id, admin.id], c);
      if (until) await this.db.exec(`update public.business_rule_versions set effective_to = $2, updated_by = $3 where id = $1`, [v!.id, until.toISOString(), admin.id], c);
      return s.owner_user_id;
    });
    this.sellerLog.log(`seller ${sellerId}: own commission ${(rate * 100).toFixed(2)} %${until ? ` until ${until.toISOString()}` : ''} by ${admin.id}`);
    const pct = `${Number((rate * 100).toFixed(2))} %`;
    const day = until ? until.toISOString().slice(0, 10) : null;
    await this.notifications.notify(owner, {
      category: 'PAYMENTS', eventType: 'SELLER_COMMISSION_CHANGED', entityType: 'SELLER', entityId: sellerId, url: '/vendedor/finanzas',
      dedupeKey: `seller-commission-${sellerId}-${Date.now()}`,
      title: `Tu comisión ahora es ${pct}`,
      body: day ? `Se aplica a tus ventas desde hoy hasta el ${day}. Después vuelve la comisión general.` : 'Se aplica a tus ventas desde hoy.',
      localized: {
        en: { title: `Your commission is now ${pct}`, body: day ? `It applies to your sales from today until ${day}. After that, the standard commission applies again.` : 'It applies to your sales from today.' },
        fr: { title: `Votre commission est maintenant de ${pct}`, body: day ? `Elle s'applique à vos ventes dès aujourd'hui jusqu'au ${day}. Ensuite, la commission générale s'applique à nouveau.` : `Elle s'applique à vos ventes dès aujourd'hui.` },
        ht: { title: `Komisyon ou kounye a se ${pct}`, body: day ? `Li aplike sou vant ou yo depi jodi a jiska ${day}. Apre sa, komisyon jeneral la tounen.` : 'Li aplike sou vant ou yo depi jodi a.' },
        pt: { title: `Sua comissão agora é ${pct}`, body: day ? `Ela vale para suas vendas a partir de hoje até ${day}. Depois disso, volta a comissão geral.` : 'Ela vale para suas vendas a partir de hoje.' },
      },
    });
    return this.sellerCommission(sellerId);
  }

  /** Ends the store's own commission now; from this moment the store pays the global commission. */
  async endSellerCommission(admin: RequestUser, sellerId: string) {
    const owner = await this.db.tx(async (c) => {
      const s = await this.db.one<{ owner_user_id: string }>(`select owner_user_id from public.sellers where id = $1 for update`, [sellerId], c);
      if (!s) throw notFound('Vendedor');
      const ended = await this.db.many(
        `update public.business_rule_versions v set effective_to = now(), updated_by = $2
           from public.business_rule_groups g
          where g.id = v.rule_group_id and g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'SELLER' and g.scope_seller_id = $1
            and v.status = 'ACTIVE' and v.effective_from < now() and (v.effective_to is null or v.effective_to > now())
          returning v.id`,
        [sellerId, admin.id],
        c,
      );
      if (!ended.length) throw conflict('SELLER_COMMISSION_NONE', 'Esta tienda no tiene una comisión propia vigente.');
      return s.owner_user_id;
    });
    this.sellerLog.log(`seller ${sellerId}: own commission ended by ${admin.id}`);
    const global = await this.currentCommission();
    const pct = global ? `${Number((global.rate * 100).toFixed(2))} %` : '';
    await this.notifications.notify(owner, {
      category: 'PAYMENTS', eventType: 'SELLER_COMMISSION_CHANGED', entityType: 'SELLER', entityId: sellerId, url: '/vendedor/finanzas',
      dedupeKey: `seller-commission-${sellerId}-${Date.now()}`,
      title: `Tu comisión vuelve a la general${pct ? ` (${pct})` : ''}`,
      body: 'Se aplica a tus ventas desde hoy.',
      localized: {
        en: { title: `Your commission is back to the standard rate${pct ? ` (${pct})` : ''}`, body: 'It applies to your sales from today.' },
        fr: { title: `Votre commission revient au taux général${pct ? ` (${pct})` : ''}`, body: `Elle s'applique à vos ventes dès aujourd'hui.` },
        ht: { title: `Komisyon ou tounen nan to jeneral la${pct ? ` (${pct})` : ''}`, body: 'Li aplike sou vant ou yo depi jodi a.' },
        pt: { title: `Sua comissão volta à taxa geral${pct ? ` (${pct})` : ''}`, body: 'Ela vale para suas vendas a partir de hoje.' },
      },
    });
    return this.sellerCommission(sellerId);
  }

  async payouts(q: { status?: string; statuses?: string[]; search?: string; limit?: number }) {
    const search = q.search?.trim() ? `%${q.search.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
    const rows = await this.db.many(
      `select p.id, 'PO-' || p.public_number as number, p.seller_id, coalesce(ssp.display_name, s.slug) as seller, p.requested_amount::text as amount,
              p.currency_code as currency, p.status, p.requested_at, p.approved_at, p.paid_at, p.cancelled_at, p.failed_at, p.failure_detail,
              p.cancellation_reason, a.id as account_id, a.display_label as account_label, a.display_last4 as account_last4, a.method_code,
              pa.external_transfer_id as transfer_ref, pa.provider_evidence->>'method' as paid_via, pa.provider_evidence->>'bank_reference' as batch_bank_ref,
              pa.created_at as started_at, pa.provider_evidence->>'started_by' as started_by, starter.display_name as started_by_name
         from public.payouts p join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
         left join lateral (select x.external_transfer_id, x.provider_evidence, x.created_at from public.payout_attempts x where x.payout_id = p.id order by x.created_at desc limit 1) pa on true
         left join public.user_profiles starter on starter.user_id::text = pa.provider_evidence->>'started_by'
        where ($1::text is null or p.status = $1) and ($2::text[] is null or p.status = any($2::text[]))
          and ($3::text is null or coalesce(ssp.display_name, s.slug) ilike $3 or ('PO-' || p.public_number) ilike $3 or pa.external_transfer_id ilike $3)
        order by p.requested_at desc limit ${Math.min(Math.max(q.limit ?? 100, 1), 300)}`,
      [q.status ?? null, q.statuses?.length ? q.statuses : null, search],
    );
    // Payouts in an open or sent batch are paid from Pagos por lote, not one by one.
    const batches = new Map<string, { id: string; number: string }>();
    if (rows.length && (await this.payoutBatches.tablesReady()))
      for (const b of await this.db.many(
        `select i.payout_id, b.id, b.number from public.nx_payout_batch_items i join public.nx_payout_batches b on b.id = i.batch_id where i.active and i.payout_id = any($1::uuid[])`,
        [rows.map((r: any) => r.id)],
      ))
        batches.set(b.payout_id, { id: b.id, number: b.number });
    return rows.map((r: any) => ({
      id: r.id, number: r.number, seller: { id: r.seller_id, name: r.seller }, amount: r.amount, currency: r.currency, status: r.status,
      requestedAt: r.requested_at, approvedAt: r.approved_at, paidAt: r.paid_at, cancelledAt: r.cancelled_at, failedAt: r.failed_at,
      failureDetail: r.failure_detail, cancellationReason: r.cancellation_reason,
      // Bank reference typed at «Liquidar»; payouts paid in a batch carry the batch's bank reference (if any) instead.
      reference: r.paid_via === 'BATCH_FILE' ? r.batch_bank_ref || null : r.transfer_ref || null,
      account: { id: r.account_id, label: r.account_label, last4: r.account_last4, method: r.method_code },
      batch: batches.get(r.id) ?? null,
      // Who pressed «Iniciar pago»: the payout is theirs to transfer, so nobody else sends it again.
      payment: r.status === 'PROCESSING' && r.started_at ? { startedAt: r.started_at, startedById: r.started_by ?? null, startedBy: r.started_by_name ?? null } : null,
    }));
  }

  /** Admin → Solicitudes de retiro: seller payouts by stage, with the count and total of each stage. */
  async payoutRequests(q: { stage?: string; q?: string }) {
    const currency = await this.settings.currency();
    const stage = q.stage && q.stage in PAYOUT_STAGES ? (q.stage as PayoutStage) : 'pending';
    const [byStatus, payouts] = await Promise.all([
      this.db.many<{ status: string; n: number; amount: string }>(
        `select status, count(*)::int as n, coalesce(sum(requested_amount),0)::text as amount from public.payouts where currency_code = $1 group by status`,
        [currency],
      ),
      this.payouts({ statuses: stage === 'all' ? undefined : PAYOUT_STAGES[stage], search: q.q, limit: 300 }),
    ]);
    const stages = Object.fromEntries(
      (Object.keys(PAYOUT_STAGES) as PayoutStage[]).map((k) => {
        const rows = byStatus.filter((r) => k === 'all' || PAYOUT_STAGES[k].includes(r.status));
        return [k, { count: rows.reduce((a, r) => a + r.n, 0), amount: fromMinor(rows.reduce((a, r) => a + toMinor(r.amount), 0n)) }];
      }),
    );
    // Approved ones waiting longer than Admin → Pagos por lote allows are flagged.
    const alertDays = (await this.settings.get('finance.payout_batches')).unpaidAlertDays;
    return { currency, stage, stages, payouts: payouts.map((p) => ({ ...p, unpaid: unpaidPayout(p, alertDays) })) };
  }

  /**
   * One-by-one payout: APPROVE → START → MARK_PAID (or NOT_PAID). START locks the payout before the bank details are
   * shown: from then on neither the store nor another administrator can cancel it, reject it or start it again, so a
   * transfer that already left can't go back to the store's balance and be paid twice. The only ways out are
   * recording the transfer, or stating that the bank never sent it (or returned it), which gives the money back.
   */
  async payoutAction(admin: RequestUser, payoutId: string, action: PayoutAction, input: { reference?: string; reason?: string; confirmed?: boolean }) {
    await this.db.tx(async (c) => {
      const p = await this.db.one(`select status, requested_amount::text as amount from public.payouts where id = $1 for update`, [payoutId], c);
      if (!p) throw notFound('Retiro');
      const batch = await this.payoutBatches.activeBatchOf(payoutId, c);
      if (batch && action !== 'APPROVE') throw conflict('PAYOUT_IN_BATCH', `Este retiro está en el lote ${batch}. Gestiónalo desde Pagos por lote o quítalo del lote primero.`);
      const corr = randomUUID();
      if (action === 'APPROVE') {
        await this.db.exec(`select public.approve_payout($1,$2,$3,$4,now())`, [payoutId, admin.id, input.reason ?? 'Aprobado por finanzas', corr], c);
      } else if (action === 'START') {
        if (p.status === 'PROCESSING') throw conflict('PAYOUT_ALREADY_STARTED', 'El pago de este retiro ya está iniciado. No hagas otra transferencia: actualiza la página para ver quién lo inició.');
        if (p.status !== 'APPROVED') throw conflict('PAYOUT_NOT_APPROVED', 'Aprueba el retiro antes de iniciar el pago.');
        const a = await this.db.one<{ id: string }>(`select public.begin_payout_processing($1,$2,$3,now()) as id`, [payoutId, `payout:${payoutId}:${Date.now()}`, corr], c);
        await this.db.exec(`update public.payout_attempts set provider_evidence = $2::jsonb where id = $1`,
          [a!.id, JSON.stringify({ method: 'MANUAL_BANK_TRANSFER', started_by: admin.id })], c);
      } else if (action === 'MARK_PAID' || action === 'NOT_PAID') {
        if (p.status === 'PAID') throw conflict('PAYOUT_ALREADY_PAID', 'Este retiro ya está pagado. No hagas otra transferencia.');
        if (p.status !== 'PROCESSING') throw conflict('PAYOUT_NOT_STARTED', 'Pulsa «Iniciar pago» antes de hacer la transferencia: así nadie puede cancelar el retiro mientras el dinero está en camino.');
        const attempt = await this.db.one(`select id, status, provider_evidence->>'started_by' as started_by from public.payout_attempts where payout_id = $1 order by created_at desc limit 1`, [payoutId], c);
        if (!attempt) throw conflict('NO_ATTEMPT', 'El retiro no está en procesamiento.');
        if (action === 'NOT_PAID') {
          const reason = input.reason?.trim() ?? '';
          if (reason.length < 5) throw badRequest('REASON_REQUIRED', 'Escribe el motivo.');
          if (input.confirmed !== true) throw badRequest('NOT_PAID_CONFIRMATION_REQUIRED', 'Confirma que revisaste el banco y que la transferencia no salió o fue devuelta.');
          await this.db.exec(`select public.fail_payout_processing($1,$2,'MANUAL_FAILURE',$3,now())`, [payoutId, attempt.id, reason], c);
          // A failed payout keeps its money set aside: cancelling it is what returns the money to the store.
          await this.db.exec(`select public.cancel_payout($1,$2,$3,$4,now())`, [payoutId, admin.id, reason, corr], c);
        } else {
          if (!input.reference?.trim()) throw badRequest('REFERENCE_REQUIRED', 'Indica la referencia de la transferencia bancaria.');
          try {
            if (attempt.status === 'SUBMITTING')
              await this.db.exec(`select public.record_payout_provider_submission($1,$2,$3,$4::jsonb,now())`,
                [attempt.id, `manual-${payoutId}`, input.reference.trim(), JSON.stringify({ method: 'MANUAL_BANK_TRANSFER', recorded_by: admin.id, started_by: attempt.started_by ?? null })], c);
            await this.db.exec(`select public.confirm_payout_paid($1,$2,null,$3,0,$3,$4,$5,now())`, [payoutId, attempt.id, p.amount, admin.id, corr], c);
          } catch (e: any) {
            // The money may already be out: say what to do instead of a generic error.
            const code = e?.getResponse?.()?.code;
            if (code === 'DUPLICATE') throw conflict('PAYOUT_REFERENCE_USED', 'Esa referencia bancaria ya está registrada en otro retiro. Revisa en el banco que no sea la misma transferencia.');
            if (code === 'PAYOUT_BLOCKED_OPEN_INCIDENT')
              throw conflict('PAYOUT_RECORD_BLOCKED', 'La tienda tiene un contracargo, disputa o reembolso abierto y el pago no se puede registrar hasta que se resuelva. Si ya hiciste la transferencia, no uses «No se pagó»: el retiro sigue bloqueado y podrás registrarlo después.');
            throw e;
          }
        }
      } else {
        if (p.status === 'PROCESSING') throw conflict('PAYOUT_ALREADY_STARTED', 'El pago de este retiro ya está iniciado. No hagas otra transferencia: actualiza la página para ver quién lo inició.');
        await this.db.exec(`select public.cancel_payout($1,$2,$3,$4,now())`, [payoutId, admin.id, input.reason ?? 'Cancelado por finanzas', corr], c);
      }
    });
    if (action !== 'APPROVE' && action !== 'START')
      this.mail.fire(() => this.mail.payoutUpdated(payoutId, action === 'NOT_PAID' ? 'FAIL' : action, action === 'MARK_PAID' ? input.reference : input.reason));
    return { ok: true };
  }

  // ------------------------------------------------------------------ pending bank transfers
  async pendingTransfers() {
    return this.db.many(
      `select p.id, '${ORDER_PREFIX}-PAY-' || p.public_number as reference, p.expected_amount::text as amount, p.currency_code as currency, p.created_at as "createdAt",
              coalesce(up.display_name, u.email::text) as customer, u.email::text as email, cs.expires_at as "expiresAt"
         from public.payments p join public.checkout_sessions cs on cs.id = p.checkout_session_id
         join public.users u on u.id = p.customer_id left join public.user_profiles up on up.user_id = u.id
        where p.status = 'REQUIRES_ACTION' and p.provider_code = 'RD_SANDBOX'${paymentsLive() ? " and p.environment = 'LIVE'" : ''}
          and exists (select 1 from public.payment_provider_intents i where i.payment_id = p.id and i.sanitized_metadata->>'method' = 'BANK_TRANSFER')
        order by p.created_at`,
    );
  }

  /** Latest transfers closed without the money (expired, rejected or cancelled): whose it is when it arrives late. `q`: reference, name or e-mail. */
  async closedTransfers(q = '') {
    const text = q.trim().slice(0, 100);
    const number = /(\d{1,15})$/.exec(text)?.[1] ?? null;
    return this.db.many(
      `select p.id, '${ORDER_PREFIX}-PAY-' || p.public_number as reference, p.expected_amount::text as amount, p.currency_code as currency, p.cancelled_at as "closedAt",
              coalesce(up.display_name, u.email::text) as customer, u.email::text as email, ${EXPIRED_SQL} as expired
         from public.payments p
         join public.users u on u.id = p.customer_id left join public.user_profiles up on up.user_id = u.id
        where p.status = 'CANCELLED' and p.provider_code = 'RD_SANDBOX'${paymentsLive() ? " and p.environment = 'LIVE'" : ''}
          and exists (select 1 from public.payment_provider_intents i where i.payment_id = p.id and i.sanitized_metadata->>'method' = 'BANK_TRANSFER')
          and ($1 = '' or p.public_number = $2::bigint or strpos(lower(coalesce(up.display_name, '')), lower($1)) > 0 or strpos(lower(u.email::text), lower($1)) > 0)
        order by p.cancelled_at desc nulls last limit 50`,
      [text, number],
    );
  }

  async confirmTransfer(admin: RequestUser, paymentId: string, bankReference: string) {
    if (!bankReference?.trim()) throw badRequest('REFERENCE_REQUIRED', 'Indica la referencia bancaria recibida.');
    const orderId = await this.db.tx(async (c) => {
      const p = await this.db.one(
        `select p.id, p.status, p.provider_code, p.expected_amount::text as amount, p.currency_code, i.id as intent_id, i.sanitized_metadata->>'method' as method
           from public.payments p
           join lateral (select id, sanitized_metadata from public.payment_provider_intents where payment_id = p.id order by sequence_number desc limit 1) i on true
          where p.id = $1 for update of p`,
        [paymentId],
        c,
      );
      if (!p) throw notFound('Pago');
      // Card/PayPal payments are confirmed only by their processor, never by hand.
      if (p.provider_code !== 'RD_SANDBOX' || p.method !== 'BANK_TRANSFER') throw conflict('NOT_A_BANK_TRANSFER', 'Este pago no es una transferencia bancaria.');
      if (p.status !== 'REQUIRES_ACTION') throw conflict('PAYMENT_NOT_PENDING', 'El pago ya fue procesado.');
      const corr = randomUUID();
      const r = await this.db.one(
        `select public.confirm_payment_capture($1,$2,$3,$4,$5,null,now(),$6,$7,$8) as order_id`,
        [paymentId, p.intent_id, `bt_${bankReference.trim()}`, p.amount, p.currency_code, `bt_txn_${randomUUID().replace(/-/g, '')}`, admin.id, corr],
        c,
      );
      await this.db.exec(`select public.post_payment_capture_to_ledger($1,$2,$3,$4)`, [paymentId, `capture:${paymentId}`, admin.id, corr], c);
      await postSaleAllocation(this.db, c, paymentId, admin.id, corr);
      return r!.order_id;
    });
    this.mail.fire(() => this.mail.orderConfirmed(orderId));
    this.stripeTax.fire(orderId);
    return { orderId };
  }

  async rejectTransfer(admin: RequestUser, paymentId: string, reason: string) {
    await this.db.tx(async (c) => {
      const p = await this.db.one(
        `select p.checkout_session_id, p.customer_id, p.status, p.provider_code,
                (select i.sanitized_metadata->>'method' from public.payment_provider_intents i where i.payment_id = p.id order by i.sequence_number desc limit 1) as method
           from public.payments p where p.id = $1 for update of p`,
        [paymentId],
        c,
      );
      if (!p) throw notFound('Pago');
      if (p.provider_code !== 'RD_SANDBOX' || p.method !== 'BANK_TRANSFER') throw conflict('NOT_A_BANK_TRANSFER', 'Este pago no es una transferencia bancaria.');
      if (p.status !== 'REQUIRES_ACTION') throw conflict('PAYMENT_NOT_PENDING', 'El pago ya fue procesado.');
      await this.db.exec(`select public.cancel_unpaid_payment($1,'TRANSFER_NOT_RECEIVED',$2,$3)`, [paymentId, admin.id, randomUUID()], c);
      const cs = await this.db.one(`select status from public.checkout_sessions where id = $1`, [p.checkout_session_id], c);
      if (cs && !['CANCELLED', 'COMPLETED', 'EXPIRED', 'FAILED'].includes(cs.status))
        await this.db.exec(`select public.cancel_checkout_session($1,$2,'TRANSFER_NOT_RECEIVED',null)`, [p.checkout_session_id, p.customer_id], c);
    });
    this.mail.fire(() => this.mail.transferRejected(paymentId, reason));
    return { ok: true };
  }

  /** Posts the SALE allocation for paid payments that are missing it (idempotent). */
  async reconcileSales(admin: RequestUser) {
    const rows = await this.db.many(
      `select p.id from public.payments p where p.status = 'PAID' and p.order_id is not null
          and not exists (select 1 from public.financial_allocation_sets s where s.payment_id = p.id and s.purpose_code = 'SALE' and s.status = 'POSTED')`,
    );
    for (const r of rows) await this.db.tx((c) => postSaleAllocation(this.db, c, r.id, admin.id, randomUUID()));
    return { posted: rows.length };
  }

  // ------------------------------------------------------------------ finance overview
  async finance(days = 30) {
    const period = `${days} days`;
    const currency = await this.settings.currency();
    // Only orders whose payment was actually captured count as sales: unpaid, failed, cancelled
    // and fully refunded orders are left out, and completed partial refunds are subtracted.
    // What the stores earn excludes the affiliate commission they fund (shown on its own).
    const SOLD = `${soldOrder('o')} and o.currency_code = $2`;
    const REFUNDS = orderRefunds('o');
    const NET = orderSellerNetExpr('ofs', 'rf');
    const [k, series, sellers] = await Promise.all([
      this.db.one(
        `select coalesce(sum(ofs.grand_total - rf.total),0)::text as gmv, coalesce(sum(ofs.platform_commission_total - rf.commission),0)::text as commission,
                coalesce(sum(${NET}),0)::text as seller_payable, coalesce(sum(ofs.referral_commission_total - rf.referral),0)::text as affiliate,
                coalesce(sum(ofs.product_net_amount - rf.products),0)::text as products, coalesce(sum(ofs.tax_total - rf.tax),0)::text as tax,
                coalesce(sum(ofs.shipping_total - rf.shipping),0)::text as shipping, coalesce(sum(rf.total),0)::text as refunded, count(*)::int as orders
           from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id ${REFUNDS}
          where ${inWindow('o.placed_at', '$1')} and ${SOLD}`,
        [days, currency],
      ),
      this.db.many(
        `select d::date as day, coalesce(sum(x.commission),0)::text as commission, coalesce(sum(x.sellers),0)::text as sellers
           from generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d
           left join (select o.placed_at::date as day, ofs.platform_commission_total - rf.commission as commission, ${NET} as sellers
                        from public.orders o join public.order_financial_snapshots ofs on ofs.order_id = o.id ${REFUNDS}
                       where ${inWindow('o.placed_at', '$1')} and ${SOLD}) x on x.day = d::date
          group by d order by d`,
        [days, currency],
      ),
      this.db.one(
        `select count(*) filter (where s.status = 'ACTIVE')::int as active,
                count(*) filter (where s.status = 'ACTIVE' and exists (
                  select 1 from public.seller_orders so join public.orders o on o.id = so.order_id
                   where so.seller_id = s.id and ${inWindow('o.placed_at', '$1')} and ${soldSellerOrder('so', 'o')} and o.currency_code = $2))::int as with_sales
           from public.sellers s`,
        [days, currency],
      ),
    ]);
    const paid = await this.db.one(`select coalesce(sum(requested_amount),0)::text as paid from public.payouts where status = 'PAID' and paid_at >= now() - $1::interval and currency_code = $2`, [period, currency]);
    // What Stripe, PayPal and MonCash kept from the period's payments (a platform expense; refunds don't give it back).
    const fees = await this.db.one(
      `select coalesce(sum(bt.fee_amount),0)::numeric(18,2)::text as fees
         from public.payment_provider_balance_transactions bt join public.payments p on p.id = bt.payment_id
         join public.orders o on o.id = p.order_id
        where bt.transaction_type = 'CHARGE' and bt.currency_code = $2 and ${inWindow('o.placed_at', '$1')} and ${realOrder('o.id')}`,
      [days, currency],
    );
    // How complete that figure is: captured charges of the period whose fee is booked, still pending or
    // waiting for a person (settled in another currency, amounts that don't add up, repeated failures).
    const feeSync = await this.db.one(
      `select count(*) filter (where s.status = 'DONE')::int as done,
              count(*) filter (where coalesce(s.status, 'PENDING') = 'PENDING')::int as pending,
              count(*) filter (where s.status = 'MANUAL_REVIEW')::int as review,
              coalesce(extract(epoch from now() - min(p.paid_at) filter (where coalesce(s.status, 'PENDING') = 'PENDING')) / 3600, 0)::int as oldest_pending_hours
         from public.payment_charges c join public.payments p on p.id = c.payment_id
         join public.orders o on o.id = p.order_id
         left join public.processor_fee_sync s on s.payment_charge_id = c.id
        where p.paid_at is not null and c.provider_code in ('STRIPE','PAYPAL','MONCASH') and ${inWindow('o.placed_at', '$1')} and ${realOrder('o.id')}`,
      [days],
    ).catch(() => null); // table not created yet (migration 20261207060000): the page still loads
    const feeReview = await this.db.many(
      `select c.id as "chargeId", c.provider_code as provider, case when o.id is null then null else '${ORDER_PREFIX}-' || o.public_number end as "orderNumber", p.expected_amount::text as amount, p.currency_code as currency,
              s.attempts, s.last_error as reason, s.updated_at as "updatedAt"
         from public.processor_fee_sync s join public.payment_charges c on c.id = s.payment_charge_id
         join public.payments p on p.id = c.payment_id left join public.orders o on o.id = p.order_id
        where s.status = 'MANUAL_REVIEW' order by s.updated_at desc limit 20`,
    ).catch(() => []);
    // Stripe payouts to the bank booked in the period (net of the ones the bank returned).
    const deposits = await this.db.one(
      `select coalesce(sum(case when batch_type = 'PROCESSOR_PAYOUT' then debit_total else -debit_total end),0)::numeric(18,2)::text as a
         from public.ledger_batches where batch_type in ('PROCESSOR_PAYOUT','PROCESSOR_PAYOUT_REVERSAL') and status = 'POSTED'
          and currency_code = $1 and posted_at >= now() - $2::interval`,
      [currency, period],
    );
    return {
      currency,
      processorPayouts: deposits!.a,
      processorFeeSync: feeSync ? { ...feeSync, items: feeReview } : null,
      kpis: { ...k, payoutsPaid: paid!.paid, processorFees: fees!.fees, activeSellers: sellers!.active, sellersWithSales: sellers!.with_sales, avgCommissionRate: Number(k!.products) > 0 ? Number(k!.commission) / Number(k!.products) : null },
      series,
      pendingTransfers: await this.pendingTransfers(),
      closedTransfers: await this.closedTransfers(),
      taxes: await this.taxSummary(currency, period),
    };
  }

  // ------------------------------------------------------------------ tax remittances
  /**
   * Tax collected from customers sits in TAX_PAYABLE (a liability: money owed to the tax
   * authority). Paying it is recorded as DEBIT TAX_PAYABLE / CREDIT BANK_CASH, so the posted
   * balance of TAX_PAYABLE is always what is still to be declared and paid.
   */
  private async taxPayableBalance(currency: string, c?: PoolClient) {
    const r = await this.db.one(
      `select coalesce(sum(case when le.side = 'CREDIT' then le.amount else -le.amount end),0)::numeric(18,2)::text as b
         from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id
         join public.ledger_batches lb on lb.id = le.batch_id and lb.status = 'POSTED'
        where la.definition_code = 'TAX_PAYABLE' and la.currency_code = $1`,
      [currency],
      c,
    );
    return r!.b as string;
  }

  async taxSummary(currency: string, period = '30 days') {
    const [pending, paid, history] = await Promise.all([
      this.taxPayableBalance(currency),
      this.db.one(
        `select coalesce(sum(debit_total),0)::numeric(18,2)::text as a from public.ledger_batches
          where batch_type = 'TAX_REMITTANCE' and status = 'POSTED' and currency_code = $1 and posted_at >= now() - $2::interval`,
        [currency, period],
      ),
      this.db.many(
        `select lb.id, lb.public_number::text as number, (lb.debit_total)::numeric(18,2)::text as amount, lb.currency_code as currency, lb.posted_at as "paidAt",
                lb.metadata->>'reference' as reference, lb.metadata->>'periodFrom' as "periodFrom", lb.metadata->>'periodTo' as "periodTo",
                lb.metadata->>'notes' as notes, coalesce(up.display_name, u.email::text) as "recordedBy"
           from public.ledger_batches lb left join public.users u on u.id = lb.actor_user_id left join public.user_profiles up on up.user_id = u.id
          where lb.batch_type = 'TAX_REMITTANCE' and lb.status = 'POSTED' and lb.currency_code = $1
          order by lb.posted_at desc limit 12`,
        [currency],
      ),
    ]);
    return { currency, pending, paidInPeriod: paid!.a, remittances: history };
  }

  async recordTaxRemittance(admin: RequestUser, dto: { amount: number; reference: string; periodFrom?: string; periodTo?: string; notes?: string; currency?: string }) {
    const currency = dto.currency || (await this.settings.currency());
    if (!MARKETPLACE_CURRENCIES.includes(currency) && currency !== (await this.settings.currency())) throw badRequest('CURRENCY_INVALID', 'Moneda no soportada.');
    const amount = toMinor(dto.amount);
    if (amount <= 0n) throw badRequest('AMOUNT_INVALID', 'El monto debe ser mayor que cero.');
    if (!dto.reference?.trim()) throw badRequest('REFERENCE_REQUIRED', 'Indica la referencia del pago al fisco.');
    if (dto.periodFrom && dto.periodTo && dto.periodFrom > dto.periodTo) throw badRequest('TAX_PERIOD_INVALID', 'La fecha inicial del período no puede ser posterior a la final.');
    const id = await this.db.tx(async (c) => {
      const acc = await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account('TAX_PAYABLE',$1,null,null,null) as id`, [currency], c);
      await this.db.exec(`select id from public.ledger_accounts where id = $1 for update`, [acc!.id], c);
      const pending = toMinor(await this.taxPayableBalance(currency, c));
      if (amount > pending)
        throw conflict('TAX_REMITTANCE_EXCEEDS_PENDING', 'El monto supera el impuesto pendiente por declarar.');
      const cash = await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account('BANK_CASH',$1,null,null,null) as id`, [currency], c);
      const corr = randomUUID();
      // One remittance per authority payment reference: a replayed or retried request can't post it twice.
      const ref = dto.reference.trim().toUpperCase().replace(/\s+/g, ' ');
      const dup = await this.db.one(
        `select 1 from public.ledger_batches where batch_type = 'TAX_REMITTANCE' and currency_code = $1 and upper(regexp_replace(metadata->>'reference', '\\s+', ' ', 'g')) = $2 limit 1`,
        [currency, ref],
        c,
      );
      if (dup) throw conflict('TAX_REMITTANCE_DUPLICATE', 'Ya registraste un pago de impuestos con esa referencia.');
      const key = `tax-remittance:${currency}:${ref}`.slice(0, 200);
      const batch = await this.db.one<{ id: string }>(
        `insert into public.ledger_batches (batch_type, status, currency_code, source_type, idempotency_key, actor_user_id, correlation_id, description, metadata)
         values ('TAX_REMITTANCE','DRAFT',$1,'TAX_REMITTANCE',$2,$3,$4,$5,$6::jsonb) returning id`,
        [currency, key, admin.id, corr, 'Pago de impuestos a la autoridad tributaria',
         JSON.stringify({ reference: dto.reference.trim(), periodFrom: dto.periodFrom ?? null, periodTo: dto.periodTo ?? null, notes: dto.notes?.trim() || null })],
        c,
      );
      const amt = fromMinor(amount);
      await this.db.exec(`select public.add_ledger_entry($1,$2,'DEBIT',$3,$4,null,null,$5,'{}'::jsonb)`, [batch!.id, acc!.id, amt, `${key}:tax`, 'Impuesto pagado'], c);
      await this.db.exec(`select public.add_ledger_entry($1,$2,'CREDIT',$3,$4,null,null,$5,'{}'::jsonb)`, [batch!.id, cash!.id, amt, `${key}:cash`, 'Salida de banco'], c);
      await this.db.exec(`select public.post_ledger_batch($1)`, [batch!.id], c);
      return batch!.id;
    });
    return { id, ...(await this.taxSummary(currency)) };
  }

  /** Stores as Google Merchant Center sees them (Admin → Configuración → Google → Marketplace). */
  merchantStores() {
    return merchantStores(this.db, this.settings);
  }

  // ------------------------------------------------------------------ settings
  async getSettings() {
    const [settings, commission, system] = await Promise.all([this.settings.all(), this.currentCommission(), this.systemStatus()]);
    const payout = await this.db.one(
      `select ppd.minimum_payout_amount::text as minimum, ppd.approval_mode, ppd.hold_period_seconds::int as hold, ppd.currency_code as currency
         from public.business_rule_groups g join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
         join public.payout_policy_definitions ppd on ppd.rule_version_id = v.id
        where g.rule_type_code = 'PAYOUT_POLICY' and ppd.currency_code = $1 order by v.effective_from desc limit 1`,
      [settings['marketplace.currency']],
    );
    const [taxRates, currencies] = await Promise.all([this.taxRates(), this.db.many(`select code, name, decimal_places from public.currencies where code = any($1) order by code`, [MARKETPLACE_CURRENCIES])]);
    const roles = await this.db.many(
      `select r.code, r.name, r.description, (select count(*) from public.user_roles ur where ur.role_id = r.id and ur.revoked_at is null)::int as users,
              (select count(*) from public.role_permissions rp where rp.role_id = r.id and rp.revoked_at is null)::int as permissions
         from public.roles r where r.is_active order by r.code`,
    );
    return { settings, commission, payoutPolicy: payout, roles, system, taxRates, currencies, homeLayoutDefaults: defaultHomeLayout() };
  }

  /** Uploads the default share image; the admin then saves it in SEO settings. */
  async uploadSeoImage(admin: RequestUser, file: Express.Multer.File) {
    if (!file) throw badRequest('FILE_REQUIRED', 'Selecciona una imagen.');
    const id = await this.supa.uploadPlatformImage(admin.id, file);
    return { url: mediaUrl(id) };
  }

  async updateSettings(admin: RequestUser, patch: Partial<PlatformSettings> & { commissionRate?: number }) {
    const { commissionRate, ...rest } = patch;
    await this.validateSettings(rest);
    await this.requireAal2ForSensitive(admin, rest);
    if (rest['marketplace.currency']) await this.ensurePayoutPolicy(admin, rest['marketplace.currency']);
    const hubsBefore = rest['hubs.delivery'] || rest['hubs.money'] ? (await this.hubDelivery.receiving()).map((h) => h.id) : null;
    if (Object.keys(rest).length) await this.settings.update(admin.id, rest);
    if (hubsBefore) this.mail.fire(() => this.hubDelivery.tellOpened(hubsBefore));
    invalidateCached('feed:');
    invalidateCached('catalog:');
    if (commissionRate != null) {
      if (commissionRate < 0 || commissionRate > 0.5) throw badRequest('COMMISSION_INVALID', 'La comisión debe estar entre 0 % y 50 %.');
      const cur = await this.currentCommission();
      if (!cur || Math.abs(cur.rate - commissionRate) > 1e-9) {
        await this.db.tx(async (c) => {
          const g = await this.db.one(`select id from public.business_rule_groups where code = 'RD-GLOBAL-COMMISSION'`, [], c);
          const v = await this.db.one(
            `select (public.create_business_rule_version($1,$2,'{}'::jsonb,$3,'APPLICATION','Cambio de comisión desde configuración',null)).id as id`,
            [g!.id, admin.id, `Comisión ${(commissionRate * 100).toFixed(2)} %`],
            c,
          );
          await this.db.exec(
            `insert into public.commission_rule_definitions (rule_version_id, calculation_type, calculation_base_code, percentage_rate, rounding_mode)
             values ($1,'PERCENTAGE','PRODUCT_AFTER_DISCOUNT',$2,'ROUND_HALF_UP')`,
            [v!.id, commissionRate.toFixed(4)],
            c,
          );
          await this.db.exec(`select public.publish_business_rule_version($1,$2,now(),'APPLICATION','Cambio de comisión desde configuración',null)`, [v!.id, admin.id], c);
        });
      }
    }
    return this.getSettings();
  }

  /**
   * Turning off a second-factor control or changing how payouts leave the platform (batch payout files,
   * originator accounts) needs a session that already passed the second factor, whatever the other MFA
   * switches say: a session without it must not be able to lift the control that stops it.
   */
  private async requireAal2ForSensitive(admin: RequestUser, s: Partial<PlatformSettings>) {
    if (admin.aal === 'aal2') return;
    let off = false;
    for (const k of ['features.mfa_staff_required', 'features.mfa_seller_payouts_required'] as const)
      if (s[k] === false && (await this.settings.get(k)) !== false) off = true;
    const pb = s['finance.payout_batches'];
    const payouts = pb != null && JSON.stringify(pb) !== JSON.stringify(await this.settings.get('finance.payout_batches'));
    if (off || payouts)
      throw new AppError('MFA_REQUIRED', 'Para cambiar este ajuste de seguridad o de pagos escribe el código de tu app de autenticación.', HttpStatus.FORBIDDEN);
  }

  private async validateSettings(s: Partial<PlatformSettings>) {
    const cur = s['marketplace.currency'];
    // The current currency stays valid even if it left the list (it can't be chosen again once changed).
    if (cur != null && !MARKETPLACE_CURRENCIES.includes(cur) && cur !== (await this.settings.currency())) throw badRequest('CURRENCY_INVALID', 'Moneda no soportada.');
    const loc = s['marketplace.locale'];
    if (loc != null && !['es', 'en', 'fr', 'ht', 'pt'].includes(loc)) throw badRequest('LOCALE_INVALID', 'Idioma no soportado.');
    if (s['marketplace.default_country'] != null) s['marketplace.default_country'] = await normalizeCountry(this.db, s['marketplace.default_country']);
    const known = new Set(['marketplace.name', 'marketplace.base_url', 'marketplace.support_email', 'marketplace.currency', 'marketplace.locale', 'marketplace.default_country',
      'shipping.rates', 'shipping.shippo_enabled', 'shipping.pickup', 'shipping.locations', 'payments.bank_transfer', 'features.featured_products', 'features.seller_registration', 'features.mandatory_moderation', 'features.email_notifications', 'features.maintenance_mode', 'features.browser_language', 'features.mfa_staff_required', 'features.mfa_seller_payouts_required', 'features.low_stock_notices', 'features.follower_new_product_notices', 'features.store_directory', 'features.seller_commission_breakdown',
      'help.faq', 'help.sellers', 'help.commissions', 'social.links', 'seo.defaults', 'geo.delivery', 'google.integrations', 'company.info', 'home.layout', 'catalog.listing', 'catalog.translation', 'catalog.ai_assistant', 'fx.rates', 'receipts.seller_tax_id', 'security.controls', 'search.analytics', 'platform.capacity', 'finance.seller_balance', 'finance.tax_forms', 'finance.rolling_reserve', 'finance.period_close', 'finance.commission_invoices', 'finance.payout_batches', 'finance.payout_rejection_reasons', 'finance.affiliate_payouts', 'hubs.program', 'hubs.delivery', 'hubs.money', 'payments.moncash']);
    for (const k of Object.keys(s)) if (!known.has(k)) throw badRequest('SETTING_UNKNOWN', 'Ajuste desconocido.');
    for (const k of ['shipping.shippo_enabled', 'features.featured_products', 'features.seller_registration', 'features.mandatory_moderation', 'features.email_notifications', 'features.maintenance_mode', 'features.browser_language', 'features.mfa_staff_required', 'features.mfa_seller_payouts_required', 'features.low_stock_notices', 'features.follower_new_product_notices', 'features.store_directory', 'features.seller_commission_breakdown'] as const)
      if (s[k] != null && typeof s[k] !== 'boolean') throw badRequest('SETTING_INVALID', 'Valor inválido.');
    const text = (v: unknown, min: number, max: number, re?: RegExp) =>
      typeof v === 'string' && v.trim().length >= min && v.trim().length <= max && !/[\u0000-\u001f<>]/.test(v) && (!re || re.test(v.trim()));
    const cl = s['catalog.listing'];
    if (cl != null) {
      const n = (cl as any)?.pageSize;
      if (!Number.isInteger(n) || n < CATALOG_PAGE_SIZE_MIN || n > CATALOG_PAGE_SIZE_MAX)
        throw badRequest('PAGE_SIZE_INVALID', `Los productos por página deben ser un número entero entre ${CATALOG_PAGE_SIZE_MIN} y ${CATALOG_PAGE_SIZE_MAX}.`);
      const fit = (cl as any)?.imageFit ?? 'COVER';
      if (!(CATALOG_IMAGE_FITS as readonly string[]).includes(fit)) throw badRequest('SETTING_INVALID', 'Ajuste de fotos inválido.');
      const saved = await this.settings.get('catalog.listing');
      const g = { ...saved.imageGuide, ...((cl as any)?.imageGuide ?? {}) };
      const px = (v: unknown) => Number.isInteger(v) && (v as number) >= CATALOG_IMAGE_PX_MIN && (v as number) <= CATALOG_IMAGE_PX_MAX;
      if (![g.recommendedWidth, g.recommendedHeight, g.minWidth, g.minHeight].every(px))
        throw badRequest('IMAGE_GUIDE_INVALID', `Los tamaños de foto deben ser números enteros entre ${CATALOG_IMAGE_PX_MIN} y ${CATALOG_IMAGE_PX_MAX} píxeles.`);
      if (g.minWidth > g.recommendedWidth || g.minHeight > g.recommendedHeight)
        throw badRequest('IMAGE_GUIDE_INVALID', 'El tamaño mínimo de foto no puede superar el tamaño recomendado.');
      const ic = { ...saved.imageCompression, ...((cl as any)?.imageCompression ?? {}) };
      if (typeof ic.enabled !== 'boolean' || !px(ic.maxSide) || !Number.isInteger(ic.quality) || ic.quality < 50 || ic.quality > 100)
        throw badRequest('IMAGE_COMPRESSION_INVALID', `Compresión de fotos: lado máximo entre ${CATALOG_IMAGE_PX_MIN} y ${CATALOG_IMAGE_PX_MAX} px y calidad entre 50 y 100.`);
      const vid = { ...saved.video, ...((cl as any)?.video ?? {}) };
      const badVideo = invalidProductVideo(vid);
      if (badVideo) throw badRequest('PRODUCT_VIDEO_SETTINGS_INVALID', badVideo);
      const badReco = invalidRecommendations((cl as any)?.recommendations);
      if (badReco) throw badRequest('RECOMMENDATIONS_INVALID', badReco);
      const badStats = invalidSellerStats((cl as any)?.sellerStats);
      if (badStats) throw badRequest('SELLER_STATS_INVALID', badStats);
      if (ic.maxSide < Math.max(g.recommendedWidth, g.recommendedHeight))
        throw badRequest('IMAGE_COMPRESSION_INVALID', 'El lado máximo de compresión no puede ser menor que el tamaño recomendado de las fotos.');
      s['catalog.listing'] = {
        pageSize: n,
        imageFit: fit,
        imageGuide: { recommendedWidth: g.recommendedWidth, recommendedHeight: g.recommendedHeight, minWidth: g.minWidth, minHeight: g.minHeight },
        imageCompression: { enabled: ic.enabled, maxSide: ic.maxSide, quality: ic.quality },
        video: normalizeProductVideo(vid),
        recommendations: normalizeRecommendations({ ...saved.recommendations, ...((cl as any)?.recommendations ?? {}) }),
        sellerStats: normalizeSellerStats({ ...saved.sellerStats, ...((cl as any)?.sellerStats ?? {}) }),
      };
    }
    const pt = s['catalog.translation'];
    if (pt != null) {
      const bad = invalidProductTranslation(pt);
      if (bad) throw badRequest('TRANSLATION_SETTINGS_INVALID', bad);
      s['catalog.translation'] = normalizeProductTranslation({ ...(await this.settings.get('catalog.translation')), ...pt });
    }
    const ai = s['catalog.ai_assistant'];
    if (ai != null) {
      const bad = invalidProductAi(ai);
      if (bad) throw badRequest('AI_ASSISTANT_SETTINGS_INVALID', bad);
      s['catalog.ai_assistant'] = normalizeProductAi({ ...(await this.settings.get('catalog.ai_assistant')), ...ai });
    }
    const fx = s['fx.rates'];
    if (fx != null) {
      const merged = { ...(await this.settings.get('fx.rates')), ...(fx as any) };
      const bad = invalidFxRates(merged, s['marketplace.currency'] ?? (await this.settings.currency()));
      if (bad) throw badRequest('FX_SETTINGS_INVALID', bad);
      s['fx.rates'] = normalizeFxRates(merged);
    }
    const sc = s['security.controls'];
    if (sc != null) {
      const bad = invalidSecurityControl(sc);
      if (bad) throw badRequest('SECURITY_CONTROL_INVALID', 'Un valor de seguridad está fuera del rango permitido.');
      s['security.controls'] = normalizeSecurityControls({ ...(await this.settings.get('security.controls')), ...sc });
    }
    const sb = s['finance.seller_balance'];
    if (sb != null) {
      const bad = invalidSellerBalance(sb);
      if (bad) throw badRequest('SELLER_BALANCE_SETTINGS_INVALID', bad);
      s['finance.seller_balance'] = normalizeSellerBalance({ ...(await this.settings.get('finance.seller_balance')), ...(sb as any) });
    }
    const ap = s['finance.affiliate_payouts'];
    if (ap != null) {
      const bad = invalidAffiliatePayouts(ap);
      if (bad) throw badRequest('AFFILIATE_PAYOUTS_INVALID', bad);
      s['finance.affiliate_payouts'] = normalizeAffiliatePayouts(ap);
    }
    const rejections = s['finance.payout_rejection_reasons'];
    if (rejections != null) {
      const bad = invalidPayoutRejectionReasons(rejections);
      if (bad) throw badRequest('PAYOUT_REJECTION_REASONS_INVALID', bad);
      s['finance.payout_rejection_reasons'] = normalizePayoutRejectionReasons(rejections);
    }
    const hp = s['hubs.program'];
    if (hp != null) {
      const bad = invalidHubProgram(hp);
      if (bad) throw badRequest('HUB_PROGRAM_INVALID', bad);
      if (hp.applicationCountries.length && !(await this.hubs.ready())) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de los Hubs (20261224030000).');
      s['hubs.program'] = normalizeHubProgram(hp);
    }
    const mc = s['payments.moncash'];
    if (mc != null) {
      const saved = await this.settings.get('payments.moncash');
      const next = mc && typeof mc === 'object' ? { ...saved, ...(mc as object) } : mc;
      const bad = invalidMoncash(next);
      if (bad) throw badRequest('MONCASH_SETTINGS_INVALID', bad);
      const m = normalizeMoncash(next);
      if (m.enabled || openHaitiWallets(m).length) await this.moncash.requireReady();
      // Switching it on without the keys or without a rate would change nothing for the buyers: say it here.
      if (m.enabled && !saved.enabled) {
        if (!this.moncash.provider) throw conflict('MONCASH_NOT_READY', 'Faltan las claves de MonCash en el servidor.');
        if (!(await this.moncash.gourde())) throw conflict('MONCASH_NOT_READY', 'No hay una tasa vigente del gourde (HTG): actualízala en Admin → Monedas.');
      }
      s['payments.moncash'] = m;
    }
    const hm = s['hubs.money'];
    if (hm != null) {
      const bad = invalidHubMoney(hm);
      if (bad) throw badRequest('HUB_MONEY_INVALID', bad);
      if (!(await this.hubDelivery.moneyReady())) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración del dinero de los Hubs (20261224070000).');
      s['hubs.money'] = normalizeHubMoney(hm);
      // Unticking a check closes every country: ticking it again later must not open them by itself.
      const now = await this.settings.get('hubs.delivery');
      if (!hubLaunchReady(s['hubs.money']) && now.countries.length && !s['hubs.delivery']) s['hubs.delivery'] = { ...now, countries: [] };
    }
    const hd = s['hubs.delivery'];
    if (hd != null) {
      const open = hubLaunchReady(s['hubs.money'] ?? (await this.settings.get('hubs.money'))) && (await this.hubDelivery.moneyReady());
      const bad = invalidHubDelivery(hd, open);
      if (bad) throw badRequest('HUB_DELIVERY_INVALID', bad);
      if (!(await this.hubDelivery.ready())) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de los paquetes de los Hubs (20261224050000).');
      s['hubs.delivery'] = normalizeHubDelivery(hd, open);
    }
    const tf = s['finance.tax_forms'];
    if (tf != null) {
      const bad = invalidTaxForms(tf);
      if (bad) throw badRequest('TAX_FORMS_SETTINGS_INVALID', bad);
      s['finance.tax_forms'] = normalizeTaxForms({ ...(await this.settings.get('finance.tax_forms')), ...(tf as any) });
    }
    const rr = s['finance.rolling_reserve'];
    if (rr != null) {
      const bad = invalidRollingReserve(rr);
      if (bad) throw badRequest('ROLLING_RESERVE_INVALID', bad);
      s['finance.rolling_reserve'] = normalizeRollingReserve({ ...(await this.settings.get('finance.rolling_reserve')), ...(rr as any) });
    }
    const pc = s['finance.period_close'];
    if (pc != null) {
      const bad = invalidPeriodClose(pc);
      if (bad) throw badRequest('PERIOD_CLOSE_INVALID', bad);
      s['finance.period_close'] = normalizePeriodClose({ ...(await this.settings.get('finance.period_close')), ...(pc as any) });
    }
    const ci = s['finance.commission_invoices'];
    if (ci != null) {
      const merged = { ...(await this.settings.get('finance.commission_invoices')), ...(ci as any) };
      const bad = invalidCommissionInvoices(merged);
      if (bad) throw badRequest('COMMISSION_INVOICES_INVALID', bad);
      s['finance.commission_invoices'] = normalizeCommissionInvoices(merged);
    }
    const pb = s['finance.payout_batches'];
    if (pb != null) {
      const merged = { ...(await this.settings.get('finance.payout_batches')), ...(pb as any) };
      const bad = invalidPayoutBatches(merged);
      if (bad) throw badRequest('PAYOUT_BATCHES_INVALID', bad);
      s['finance.payout_batches'] = normalizePayoutBatches(merged);
    }
    const sa = s['search.analytics'];
    if (sa != null) {
      const bad = invalidSearchAnalytics(sa);
      if (bad) throw badRequest('SEARCH_ANALYTICS_INVALID', bad);
      s['search.analytics'] = normalizeSearchAnalytics({ ...(await this.settings.get('search.analytics')), ...(sa as any) });
    }
    const cap = s['platform.capacity'];
    if (cap != null) {
      const cur = await this.settings.get('platform.capacity');
      const o = cap as any;
      const bad = invalidCapacity(o);
      if (bad) throw badRequest('CAPACITY_INVALID', bad);
      const merged = { ...cur, ...o, limits: { ...cur.limits, ...o.limits }, next: { ...cur.next, ...o.next }, growth: { ...cur.growth, ...o.growth }, causes: { ...cur.causes, ...o.causes } };
      const badTogether = invalidCapacity(merged);
      if (badTogether) throw badRequest('CAPACITY_INVALID', badTogether);
      s['platform.capacity'] = normalizeCapacity(merged);
    }
    const rt = s['receipts.seller_tax_id'];
    if (rt != null) {
      const list = (rt as any)?.entityTypes;
      if (!Array.isArray(list) || list.some((c: unknown) => typeof c !== 'string' || !(RECEIPT_TAX_ID_ELIGIBLE_TYPES as readonly string[]).includes(c)))
        throw badRequest('RECEIPT_TAX_ID_INVALID', 'Solo se puede mostrar en el recibo la identificación fiscal de sociedades, sociedades de personas y organizaciones sin fines de lucro.');
      s['receipts.seller_tax_id'] = normalizeReceiptTaxId(rt);
    }
    validateHelpAndSocial(s);
    validateCompany(s);
    validateSeo(s);
    const gi = s['google.integrations'];
    if (gi != null) {
      if (typeof gi !== 'object' || Array.isArray(gi) || !Array.isArray(gi.merchantShippingCountries ?? []) || (gi.merchantShippingCountries ?? []).length > 50 || !Array.isArray(gi.merchantExcludedSellers ?? []))
        throw badRequest('SETTING_INVALID', 'Configuración de Google inválida.');
      const id = String(gi.ga4MeasurementId ?? '').trim().toUpperCase();
      if (id && !/^G-[A-Z0-9]{4,20}$/.test(id)) throw badRequest('GA4_ID_INVALID', 'El ID de medición de GA4 tiene la forma G-XXXXXXXXXX.');
      if (gi.ga4Enabled === true && !id) throw badRequest('GA4_ID_REQUIRED', 'Ingresa el ID de medición de GA4 para activarlo.');
      const ship: string[] = [];
      for (const c of gi.merchantShippingCountries ?? []) {
        const cc = await normalizeCountry(this.db, String(c));
        if (!ship.includes(cc)) ship.push(cc);
      }
      const days = (k: keyof GoogleSettings, fallback: number) => {
        const v = gi[k] ?? fallback;
        if (!Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) > 60) throw badRequest('SETTING_INVALID', 'Los días de preparación y tránsito deben estar entre 0 y 60.');
        return Number(v);
      };
      const hMin = days('merchantHandlingMinDays', 1), hMax = days('merchantHandlingMaxDays', 3);
      const tMin = days('merchantTransitMinDays', 3), tMax = days('merchantTransitMaxDays', 7);
      if (hMax < hMin || tMax < tMin) throw badRequest('SETTING_INVALID', 'El máximo de días no puede ser menor que el mínimo.');
      s['google.integrations'] = {
        merchantHandlingMinDays: hMin, merchantHandlingMaxDays: hMax, merchantTransitMinDays: tMin, merchantTransitMaxDays: tMax,
        ga4Enabled: gi.ga4Enabled === true,
        ga4MeasurementId: id,
        merchantFeedEnabled: gi.merchantFeedEnabled === true,
        merchantShippingCountries: ship,
        merchantCondition: (['new', 'used', 'refurbished'] as const).includes(gi.merchantCondition) ? gi.merchantCondition : 'new',
        merchantIncludeOutOfStock: gi.merchantIncludeOutOfStock === true,
        merchantStoreAsBrand: gi.merchantStoreAsBrand === true,
        merchantMultiSeller: gi.merchantMultiSeller === true,
        merchantSellerIdSource: gi.merchantSellerIdSource === 'SLUG' ? 'SLUG' : 'ID',
        merchantPerSellerFeeds: gi.merchantPerSellerFeeds === true,
        merchantExcludedSellers: [...new Set((gi.merchantExcludedSellers ?? []).map(String))].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 2000),
      };
    }
    const g = s['geo.delivery'];
    if (g != null) {
      if (typeof g !== 'object' || typeof g.ipDetection !== 'boolean' || typeof g.showSelector !== 'boolean' || !Array.isArray(g.countries) || g.countries.length > 300)
        throw badRequest('SETTING_INVALID', 'Configuración de país de entrega inválida.');
      const list: string[] = [];
      for (const c of g.countries) {
        const cc = await normalizeCountry(this.db, String(c));
        if (!list.includes(cc)) list.push(cc);
      }
      const days = g.laneHistoryDays ?? 90;
      if (!Number.isInteger(days) || days < 1 || days > 365) throw badRequest('SETTING_INVALID', 'Configuración de país de entrega inválida.');
      s['geo.delivery'] = { ipDetection: g.ipDetection, showSelector: g.showSelector, countries: list, laneHistoryDays: days };
    }
    if (g != null || s['marketplace.default_country'] != null) {
      const offered = (s['geo.delivery'] ?? (await this.settings.get('geo.delivery')))?.countries ?? [];
      const def = s['marketplace.default_country'] ?? (await this.settings.get('marketplace.default_country'));
      if (offered.length && !offered.includes(def)) throw badRequest('DEFAULT_COUNTRY_NOT_OFFERED', 'El país predeterminado debe estar entre los destinos ofrecidos.');
    }
    if (s['marketplace.name'] != null && !text(s['marketplace.name'], 2, 60, /\p{L}/u)) throw badRequest('NAME_INVALID', 'El nombre del marketplace no es válido.');
    if (s['marketplace.support_email'] != null && !text(s['marketplace.support_email'], 6, 254, /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/))
      throw badRequest('EMAIL_INVALID', 'Correo electrónico inválido.');
    if (s['marketplace.base_url'] != null) {
      let ok = false;
      try {
        const u = new URL(String(s['marketplace.base_url']));
        ok = ['http:', 'https:'].includes(u.protocol) && !!u.hostname;
        // Links in e-mails must reach buyers: no local addresses in production.
        if (process.env.NODE_ENV === 'production' && (u.protocol !== 'https:' || /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(u.hostname))) ok = false;
      } catch {}
      if (!ok) throw badRequest('URL_INVALID', 'Ingresa un enlace válido que empiece por https://');
    }
    const rates = s['shipping.rates'];
    if (rates != null) {
      const money = (v: unknown) => /^\d{1,7}(\.\d{1,2})?$/.test(String(v ?? '').trim());
      if (
        !Array.isArray(rates) || rates.length > 50 ||
        rates.some((r) => !r || !/^[A-Z0-9_:\-]{2,40}$/.test(String(r.code ?? '')) || !text(r.name, 2, 60, /\p{L}/u) || !money(r.amount) ||
          (r.description != null && r.description !== '' && !text(r.description, 0, 200)) ||
          (r.estimated_days != null && !(Number.isInteger(Number(r.estimated_days)) && Number(r.estimated_days) >= 0 && Number(r.estimated_days) <= 120)) ||
          (r.requires_address != null && typeof r.requires_address !== 'boolean'))
      )
        throw badRequest('SHIPPING_RATES_INVALID', 'Revisa las tarifas de envío: nombre con letras, montos numéricos (máx. 2 decimales) y días enteros (0 a 120).');
      const codes = rates.map((r) => String(r.code));
      if (new Set(codes).size !== codes.length) throw badRequest('SHIPPING_RATES_INVALID', 'Cada tarifa debe tener un código distinto.');
      const known = new Set((await this.db.many(`select alpha2 from public.countries where is_active and ${REAL_COUNTRY}`)).map((c: any) => c.alpha2));
      for (const r of rates) {
        const zone = r.zone ?? 'ANY';
        if (!['ANY', 'DOMESTIC', 'INTERNATIONAL', 'COUNTRIES'].includes(zone)) throw badRequest('SHIPPING_RATES_INVALID', `Zona inválida en la tarifa «${r.name}».`);
        if (r.code === 'PICKUP' && zone !== 'ANY') throw badRequest('SHIPPING_RATES_INVALID', 'El retiro en tienda no usa zonas.');
        if (zone === 'COUNTRIES') {
          if (!Array.isArray(r.countries) || !r.countries.length || r.countries.length > 250 || r.countries.some((c: unknown) => !known.has(String(c).toUpperCase())))
            throw badRequest('SHIPPING_RATES_INVALID', `Elige al menos un país válido para la tarifa «${r.name}».`);
          r.countries = [...new Set(r.countries.map((c: string) => c.toUpperCase()))];
          if (r.regions != null) {
            if (!Array.isArray(r.regions) || r.regions.length > 100 || r.regions.some((x: unknown) => !text(x, 1, 80, /\p{L}|\d/u)))
              throw badRequest('SHIPPING_RATES_INVALID', `Revisa los estados o provincias de la tarifa «${r.name}».`);
            if (r.regions.length && r.countries.length !== 1)
              throw badRequest('SHIPPING_RATES_INVALID', `Para limitar por estado o provincia, la tarifa «${r.name}» debe tener un solo país.`);
          }
        } else {
          delete r.countries;
          delete r.regions;
        }
        r.zone = zone;
      }
    }
    if (s['shipping.pickup'] != null) {
      const problem = storePickupProblem(s['shipping.pickup']);
      if (problem) throw badRequest('STORE_PICKUP_SETTING_INVALID', problem);
      s['shipping.pickup'] = normalizeStorePickup(s['shipping.pickup']);
    }
    if (s['shipping.locations'] != null) {
      const problem = storeLocationsProblem(s['shipping.locations']);
      if (problem) throw badRequest('STORE_LOCATIONS_SETTING_INVALID', problem);
      s['shipping.locations'] = normalizeStoreLocations(s['shipping.locations']);
    }
    const bt = s['payments.bank_transfer'];
    if (bt != null) {
      if (typeof bt !== 'object' || typeof bt.enabled !== 'boolean') throw badRequest('BANK_TRANSFER_INVALID', 'Revisa los datos de transferencia bancaria.');
      if (bt.enabled && (!bt.bank_name?.trim() || !bt.account_holder?.trim() || !bt.account_number?.trim()))
        throw badRequest('BANK_TRANSFER_INVALID', 'Completa banco, titular y número de cuenta para habilitar transferencias.');
      if (bt.bank_name && !text(bt.bank_name, 2, 80, /\p{L}/u)) throw badRequest('BANK_TRANSFER_INVALID', 'El nombre del banco no es válido.');
      if (bt.account_holder && !text(bt.account_holder, 2, 120, /\p{L}/u)) throw badRequest('BANK_TRANSFER_INVALID', 'El titular de la cuenta no es válido.');
      if (bt.account_number && !/^(?=(?:.*\d){4})[A-Z0-9]{4,34}$/.test(String(bt.account_number).replace(/[\s-]/g, '').toUpperCase()))
        throw badRequest('BANK_TRANSFER_INVALID', 'Número de cuenta inválido: usa solo números (o el IBAN).');
      if ([bt.instructions, bt.instructionsEn, bt.instructionsFr, bt.instructionsHt, bt.instructionsPt].some((x) => x != null && (typeof x !== 'string' || x.length > 1000 || /[<>]/.test(x))))
        throw badRequest('BANK_TRANSFER_INVALID', 'Las instrucciones no son válidas.');
    }
  }

  /** Every marketplace currency needs an active payout policy; clones the current one when missing. */
  private async ensurePayoutPolicy(admin: RequestUser, currency: string) {
    const exists = await this.db.one(
      `select 1 from public.business_rule_groups g join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
         join public.payout_policy_definitions ppd on ppd.rule_version_id = v.id
        where g.rule_type_code = 'PAYOUT_POLICY' and ppd.currency_code = $1`,
      [currency],
    );
    if (exists) return;
    await this.db.tx(async (c) => {
      const code = `NX-GLOBAL-PAYOUT-${currency}`;
      const g = await this.db.one(
        `insert into public.business_rule_groups (rule_type_code, code, name, description, scope_type_code, priority, application_mode)
         values ('PAYOUT_POLICY',$1,$2,'Libera fondos 7 días después de la entrega; retiros bajo demanda con aprobación manual.','GLOBAL',0,'EXCLUSIVE')
         on conflict do nothing returning id`,
        [code, `Política de retiros ${currency}`],
        c,
      );
      const groupId = g?.id ?? (await this.db.one(`select id from public.business_rule_groups where code = $1`, [code], c))!.id;
      const v = await this.db.one(
        `select (public.create_business_rule_version($1,$2,'{}'::jsonb,$3,'APPLICATION','Nueva moneda del marketplace',null)).id as id`,
        [groupId, admin.id, `Política ${currency}`],
        c,
      );
      await this.db.exec(
        `insert into public.payout_policy_definitions (rule_version_id, currency_code, release_trigger_code, hold_period_seconds, reserve_rate,
                 reserve_hold_seconds, minimum_payout_amount, maximum_payout_amount, approval_mode, approval_threshold_amount, require_distinct_approver,
                 schedule_mode, automatic_submission, require_seller_active, block_open_return, block_open_dispute, provider_fee_funding_source_code)
         values ($1,$2,'DELIVERED',604800,0,0,$3,null,'MANUAL',null,false,'ON_DEMAND',false,true,true,true,'PLATFORM')`,
        [v!.id, currency, currency === 'USD' || currency === 'EUR' || currency === 'GBP' || currency === 'CAD' ? 25 : 500],
        c,
      );
      await this.db.exec(`select public.publish_business_rule_version($1,$2,now(),'APPLICATION','Nueva moneda del marketplace',null)`, [v!.id, admin.id], c);
    });
  }

  // ------------------------------------------------------------------ tax rates
  /** Tax rows; a Stripe Tax country also says where Stripe may charge (registrations), or null if unknown. */
  async taxRates() {
    const rows = await this.tax.list();
    if (!rows.some((r) => r.calculationProvider === 'STRIPE_TAX')) return rows;
    const regs = await this.stripeTax.registrations();
    return rows.map((r) => (r.calculationProvider === 'STRIPE_TAX' ? { ...r, stripeRegistrations: regs ? regs.get(r.countryCode) ?? [] : null } : r));
  }

  saveTaxRate(admin: RequestUser, input: Parameters<TaxService['upsert']>[1]) {
    return this.tax.upsert(admin.id, input);
  }

  deleteTaxRate(countryCode: string) {
    return this.tax.remove(countryCode);
  }

  taxRegionRates(countryCode: string) {
    return this.tax.listRegions(countryCode);
  }

  saveTaxRegionRate(admin: RequestUser, input: Parameters<TaxService['upsertRegion']>[1]) {
    return this.tax.upsertRegion(admin.id, input);
  }

  deleteTaxRegionRate(countryCode: string, regionCode: string) {
    return this.tax.removeRegion(countryCode, regionCode);
  }

  /** Feature / unfeature a published product on the home page ("Producto destacado"). */
  async setFeatured(user: RequestUser, productId: string, featured: boolean) {
    if (!featured) {
      await this.db.exec(`delete from public.nx_featured_products where product_id = $1`, [productId]);
      return { featured: false };
    }
    if (!(await this.settings.get('features.featured_products')))
      throw conflict('FEATURED_DISABLED', 'Activa «Producto destacado» en Configuración para destacar productos.');
    const p = await this.db.one(`select status from public.products where id = $1`, [productId]);
    if (!p) throw notFound('Producto');
    if (p.status !== 'ACTIVE') throw conflict('PRODUCT_NOT_ACTIVE', 'Solo se pueden destacar productos publicados.');
    const n = (await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_featured_products`))!.n;
    if (n >= MAX_FEATURED && !(await this.db.one(`select 1 from public.nx_featured_products where product_id = $1`, [productId])))
      throw conflict('FEATURED_LIMIT', `Puedes destacar hasta ${MAX_FEATURED} productos. Quita alguno antes de agregar otro.`);
    await this.db.exec(
      `insert into public.nx_featured_products (product_id, featured_by, sort_order)
       values ($1,$2,(select coalesce(max(sort_order), 0) + 1 from public.nx_featured_products)) on conflict (product_id) do update set featured_at = now(), featured_by = excluded.featured_by`,
      [productId, user.id],
    );
    return { featured: true };
  }

  /**
   * "Estado del sistema": every service is actually checked (not just "configured").
   * Statuses: Operativo, Modo prueba, Con retraso, Desactivado, Sin configurar, Caído.
   */
  /** Featured products in home-page order. */
  async featuredList() {
    const rows = await this.db.many(
      `select p.id, p.title, p.slug, p.status, coalesce(ssp.display_name, s.slug) as store, fp.sort_order, fp.featured_at,
              (select pm.asset_id from public.product_media pm where pm.product_id = p.id order by pm.is_primary desc, pm.sort_order limit 1) as image_id
         from public.nx_featured_products fp join public.products p on p.id = fp.product_id join public.sellers s on s.id = p.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        order by fp.sort_order, fp.featured_at`,
    );
    return rows.map((r: any) => ({ id: r.id, title: r.title, slug: r.slug, status: r.status, store: r.store, imageUrl: r.image_id ? mediaUrl(r.image_id) : null, position: r.sort_order }));
  }

  /** Saves the home-page order (the list must contain exactly the featured products). */
  async reorderFeatured(productIds: string[]) {
    const cur = await this.db.many<{ product_id: string }>(`select product_id from public.nx_featured_products`);
    const set = new Set(cur.map((c) => c.product_id));
    if (productIds.length !== set.size || new Set(productIds).size !== productIds.length || productIds.some((id) => !set.has(id)))
      throw badRequest('FEATURED_ORDER_INVALID', 'La lista de destacados cambió. Recarga la página e inténtalo de nuevo.');
    await this.db.tx(async (c) => {
      for (const [i, id] of productIds.entries()) await this.db.exec(`update public.nx_featured_products set sort_order = $2 where product_id = $1`, [id, i + 1], c);
    });
    return this.featuredList();
  }

  async systemStatus() {
    const timed = async (fn: () => Promise<unknown>, ms = 6000) => {
      const t0 = Date.now();
      try {
        await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
        return { ok: true, ms: Date.now() - t0 };
      } catch (e: any) {
        return { ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 120) };
      }
    };
    const s = await this.settings.all();
    const mon = await this.moncash.active();
    const [db, stripe, paypal, moncash, storage] = await Promise.all([
      timed(() => this.db.one('select 1')),
      this.stripe.enabled ? timed(() => this.stripe.ping()) : Promise.resolve(null),
      this.paypal.enabled ? timed(() => this.paypal.ping()) : Promise.resolve(null),
      mon ? timed(() => this.moncash.ping()) : Promise.resolve(null),
      this.supa.enabled ? timed(() => this.supa.ping()) : Promise.resolve(null),
    ]);
    const q = async <T>(sql: string, fallback: T) => (await this.db.one<any>(sql).catch(() => null)) ?? fallback;

    // Payments: every configured processor answers; test keys are reported as such.
    const procs = [stripe && { name: 'Stripe', ...stripe, test: this.stripe.environment === 'TEST' }, paypal && { name: 'PayPal', ...paypal, test: this.paypal.environment === 'TEST' }, moncash && { name: 'MonCash', ...moncash, test: mon!.environment === 'TEST' }].filter(Boolean) as any[];
    const failedHooks = (await q(`select count(*)::int as n from public.integration_webhook_receipts where status = 'FAILED' and provider_code in ('STRIPE','PAYPAL') and received_at > now() - interval '24 hours'`, { n: 0 })).n;
    const payStatus = !procs.length ? 'Sin configurar' : procs.every((p) => !p.ok) ? 'Caído' : procs.some((p) => !p.ok) || failedHooks ? 'Con fallas' : procs.some((p) => p.test) ? 'Modo prueba' : 'Operativo';
    // Details go as translatable pieces ({text, vars}); `detail` keeps the Spanish string.
    const payParts: Part[] = procs.map((p) => ({ text: p.ok ? (p.test ? '{p}: prueba' : '{p}: ok') : '{p}: sin respuesta', vars: { p: p.name } }));
    if (failedHooks) payParts.push({ text: '{n} webhooks fallidos (24 h)', vars: { n: failedHooks } });

    // E-mail: key configured, switch on, and how the last day's deliveries went.
    const mail = await q(`select count(*) filter (where status = 'SENT')::int as sent, count(*) filter (where status = 'FAILED')::int as failed from public.email_deliveries where created_at > now() - interval '24 hours'`, { sent: 0, failed: 0 });
    const mailStatus = !config.resendApiKey ? 'Sin configurar' : s['features.email_notifications'] === false ? 'Desactivado' : mail.failed && !mail.sent ? 'Caído' : mail.failed ? 'Con fallas' : 'Operativo';

    // Moderation: switch on and how long the oldest product has been waiting.
    const mod = await q(`select count(*)::int as n, extract(epoch from now() - min(submitted_at))::int as oldest from public.product_moderation_reviews where status = 'PENDING'`, { n: 0, oldest: null });
    const modStatus = s['features.mandatory_moderation'] === false ? 'Desactivado' : mod.n && mod.oldest > 48 * 3600 ? 'Con retraso' : 'Operativo';

    const ship = config.shippoApiKey ? (config.shippoApiKey.startsWith('shippo_test_') ? 'Modo prueba' : 'Operativo') : 'Sin configurar';
    const modParts: Part[] = [{ text: '{n} en cola', vars: { n: mod.n } }];
    if (mod.n && mod.oldest) modParts.push({ text: 'el más antiguo hace {h} h', vars: { h: Math.round(mod.oldest / 3600) } });
    const ms = (n: number): Part[] => [{ text: '{n} ms', vars: { n } }];
    return [
      { code: 'API', name: 'API', description: 'Servicios de integración y acceso.', status: !db.ok ? 'Caído' : db.ms > 1500 ? 'Con retraso' : 'Operativo', details: ms(db.ms), latencyMs: db.ms },
      { code: 'PAYMENTS', name: 'Pagos', description: 'Procesamiento de transacciones.', status: payStatus, details: payParts },
      { code: 'STORAGE', name: 'Almacenamiento', description: 'Archivos, imágenes y recursos.', status: !storage ? 'Sin configurar' : storage.ok ? 'Operativo' : 'Caído', details: storage ? ms(storage.ms) : [] },
      { code: 'SHIPPING', name: 'Envíos (Shippo)', description: 'Tarifas en vivo, etiquetas y rastreo.', status: s['shipping.shippo_enabled'] === false && ship !== 'Sin configurar' ? 'Desactivado' : ship, details: [] as Part[] },
      { code: 'EMAIL', name: 'Correo (Resend)', description: 'Notificaciones transaccionales.', status: mailStatus, details: <Part[]>[{ text: '{a} enviados · {b} fallidos (24 h)', vars: { a: mail.sent, b: mail.failed } }] },
      { code: 'MODERATION', name: 'Moderación', description: 'Cola de revisión y aprobaciones.', status: modStatus, details: modParts },
    ].map((x) => ({ ...x, detail: x.details.length ? x.details.map((d) => d.text.replace(/\{(\w+)\}/g, (_, k) => String(d.vars[k]))).join(' · ') : null }));
  }


  // ------------------------------------------------------------------ users & roles
  async users(q: { search?: string; role?: string; page?: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.search?.trim()) {
      params.push(likeText(q.search));
      where.push(`(u.email::text ilike $${params.length} or coalesce(up.display_name,'') ilike $${params.length})`);
    }
    if (q.role) {
      params.push(q.role);
      where.push(`exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id where ur.user_id = u.id and ur.revoked_at is null and r.code = $${params.length})`);
    }
    const size = await this.adminRows();
    const { rows, ...paging } = await readPage(q.page, size, (offset) => this.db.many(
      `select u.id, u.email::text as email, u.status, u.created_at, u.last_login_at, coalesce(up.display_name, u.email::text) as name,
              coalesce((select json_agg(r.code order by r.code) from public.user_roles ur join public.roles r on r.id = ur.role_id
                         where ur.user_id = u.id and ur.revoked_at is null), '[]') as roles,
              (select count(*) from public.orders o where o.customer_id = u.id)::int as orders,
              count(*) over() as total
         from public.users u left join public.user_profiles up on up.user_id = u.id
        ${where.length ? 'where ' + where.join(' and ') : ''} order by u.created_at desc, u.id limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, size, offset],
    ));
    return { items: rows.map((r: any) => ({ id: r.id, email: r.email, name: r.name, status: r.status, roles: r.roles, orders: r.orders, createdAt: r.created_at, lastLoginAt: r.last_login_at })), ...paging };
  }

  /**
   * Locks the target user and enforces the staff hierarchy: only a SUPER_ADMIN may
   * act on administrators or hand out administrator roles, and the last active
   * SUPER_ADMIN can never be demoted or suspended.
   */
  private async guardStaffChange(c: PoolClient, admin: RequestUser, userId: string, opts: { role?: RoleCode; grant?: boolean; status?: string }) {
    await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:staff-hierarchy'))`, [], c);
    const target = await this.db.one(
      `select u.id, u.status, coalesce(array_agg(r.code) filter (where r.code is not null), '{}') as roles
         from public.users u
         left join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null
         left join public.roles r on r.id = ur.role_id
        where u.id = $1 group by u.id`,
      [userId],
      c,
    );
    if (!target) throw notFound('Usuario');
    // Re-check the actor's own authority now, under the lock: the roles on the request may be cached
    // and the grant may have expired or been revoked (or the account suspended) since.
    const actor = await this.db.one<{ status: string; roles: string[] }>(
      `select u.status, coalesce(array_agg(r.code) filter (where r.code is not null), '{}') as roles
         from public.users u
         left join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())
         left join public.roles r on r.id = ur.role_id and r.is_active
        where u.id = $1 group by u.id`,
      [admin.id],
      c,
    );
    const actorRoles: string[] = actor?.roles ?? [];
    if (!actor || actor.status !== 'ACTIVE' || !(actorRoles.includes('ADMIN') || actorRoles.includes('SUPER_ADMIN'))) {
      invalidateUserCache(admin.id);
      throw forbidden('Tu acceso de administrador ya no está vigente.');
    }
    const isSuper = actorRoles.includes('SUPER_ADMIN');
    const targetRoles: string[] = target.roles ?? [];
    const targetIsAdmin = targetRoles.includes('ADMIN') || targetRoles.includes('SUPER_ADMIN');
    if (!isSuper && (targetIsAdmin || (opts.role && ['ADMIN', 'SUPER_ADMIN'].includes(opts.role))))
      throw forbidden('Solo un super administrador puede modificar cuentas o roles de administrador.');
    const removesSuper = (opts.role === 'SUPER_ADMIN' && opts.grant === false) || (opts.status === 'SUSPENDED' && targetRoles.includes('SUPER_ADMIN'));
    if (removesSuper) {
      const others = await this.db.one(
        `select count(*)::int as n from public.user_roles ur join public.roles r on r.id = ur.role_id join public.users u on u.id = ur.user_id
          where r.code = 'SUPER_ADMIN' and ur.revoked_at is null and u.status = 'ACTIVE' and u.id <> $1`,
        [userId],
        c,
      );
      if (!others?.n) throw conflict('LAST_SUPER_ADMIN', 'Debe quedar al menos un super administrador activo.');
    }
    return target;
  }

  async setRole(admin: RequestUser, userId: string, role: RoleCode, grant: boolean) {
    // (guardStaffChange re-validates the actor's current SUPER_ADMIN authority inside the transaction.)
    if (role === 'SUPER_ADMIN' && !admin.roles.includes('SUPER_ADMIN')) throw badRequest('FORBIDDEN_ROLE', 'Solo un super administrador puede asignar este rol.');
    if (userId === admin.id && !grant && ['ADMIN', 'SUPER_ADMIN'].includes(role)) throw badRequest('SELF_REVOKE', 'No puedes quitarte tu propio rol de administrador.');
    await this.db.tx(async (c) => {
      await this.guardStaffChange(c, admin, userId, { role, grant });
      if (grant)
        await this.db.exec(
          `insert into public.user_roles (user_id, role_id, assigned_by, reason)
           select $1, r.id, $2, 'Asignado desde el panel' from public.roles r
            where r.code = $3 and not exists (select 1 from public.user_roles ur where ur.user_id = $1 and ur.role_id = r.id and ur.revoked_at is null)`,
          [userId, admin.id, role],
          c,
        );
      else
        await this.db.exec(
          `update public.user_roles ur set revoked_at = now(), revoked_by = $2 from public.roles r
            where r.id = ur.role_id and ur.user_id = $1 and r.code = $3 and ur.revoked_at is null`,
          [userId, admin.id, role],
          c,
        );
    });
    invalidateUserCache(userId);
    return { ok: true };
  }

  async setUserStatus(admin: RequestUser, userId: string, status: 'ACTIVE' | 'SUSPENDED', reason?: string) {
    if (userId === admin.id) throw badRequest('SELF_STATUS', 'No puedes cambiar el estado de tu propia cuenta.');
    const why = reason?.trim() ?? '';
    if (status === 'SUSPENDED' && !why) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    const from = await this.db.tx(async (c) => {
      const target = await this.guardStaffChange(c, admin, userId, { status });
      if (!['ACTIVE', 'SUSPENDED'].includes(target.status))
        throw conflict('USER_STATUS_LOCKED', 'Esta cuenta no se puede suspender ni reactivar desde aquí (aún no confirmó su correo o fue eliminada).');
      if (target.status === status) return null;
      await this.db.exec(`update public.users set status = $2 where id = $1`, [userId, status], c);
      // Also at the identity provider: no new sign-in and no session refresh while suspended. Inside the
      // transaction, so a failure there leaves the account as it was instead of half suspended.
      await this.supa.setSignInBlocked(userId, status === 'SUSPENDED');
      return target.status as string;
    });
    invalidateUserCache(userId);
    // Who did it and why (public.users keeps only the current status).
    if (from)
      await recordAudit(this.db, {
        actorId: admin.id, action: status === 'SUSPENDED' ? 'USER.ACCOUNT.SUSPENDED' : 'USER.ACCOUNT.REACTIVATED', entityType: 'user', entityId: userId,
        meta: { from, to: status, reason: why || null },
      });
    return { ok: true, status };
  }
}

/** Help center texts (Spanish required, English optional) and footer social links. */
const SOCIAL_HOSTS: Record<string, string[]> = {
  facebook: ['facebook.com', 'fb.com'], instagram: ['instagram.com'], youtube: ['youtube.com', 'youtu.be'], x: ['x.com', 'twitter.com'],
  tiktok: ['tiktok.com'], linkedin: ['linkedin.com'], whatsapp: ['wa.me', 'whatsapp.com'], pinterest: ['pinterest.com'],
};
/** SEO defaults: plain text without tags, https URLs, an @handle and a title template with %s. */
function validateSeo(s: Record<string, any>) {
  const v = s['seo.defaults'];
  if (v == null) return;
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('SEO_INVALID', 'Configuración SEO inválida.');
  const str = (k: string, max: number, label: string) => {
    const x = v[k] == null ? '' : v[k];
    if (typeof x !== 'string' || x.trim().length > max || /[\u0000-\u001f<>]/.test(x)) throw badRequest('SEO_INVALID', `${label}: máximo ${max} caracteres, sin etiquetas.`);
    return x.trim();
  };
  const url = (k: string, label: string, allowPath: boolean) => {
    const x = str(k, 500, label);
    if (!x) return '';
    if (allowPath && /^\/(?!\/)[\w\-./%]*$/.test(x)) return x;
    try {
      const u = new URL(x);
      if (u.protocol === 'https:' && u.hostname && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(u.hostname)) return allowPath ? u.toString() : u.origin;
    } catch {}
    throw badRequest('SEO_INVALID', `${label}: ingresa un enlace válido que empiece por https://`);
  };
  const out: Record<string, any> = {
    siteName: str('siteName', 60, 'Nombre del sitio'),
    titleTemplate: str('titleTemplate', 80, 'Plantilla de título'),
    keywords: str('keywords', 300, 'Palabras clave'),
    canonicalUrl: url('canonicalUrl', 'URL canónica', false),
    ogImage: url('ogImage', 'Imagen para compartir', true),
    ogImageAlt: str('ogImageAlt', 200, 'Texto alternativo de la imagen'),
    twitterHandle: str('twitterHandle', 16, 'Usuario de X'),
    twitterCard: v.twitterCard === 'summary' ? 'summary' : 'summary_large_image',
    googleVerification: str('googleVerification', 120, 'Verificación de Google'),
    bingVerification: str('bingVerification', 120, 'Verificación de Bing'),
    noindex: v.noindex === true,
  };
  if (out.titleTemplate && !out.titleTemplate.includes('%s')) throw badRequest('SEO_INVALID', 'La plantilla de título debe incluir %s (el título de cada página).');
  if (out.twitterHandle) {
    out.twitterHandle = '@' + out.twitterHandle.replace(/^@/, '');
    if (!/^@\w{1,15}$/.test(out.twitterHandle)) throw badRequest('SEO_INVALID', 'Usuario de X inválido (ej.: @nexovax).');
  }
  for (const k of ['googleVerification', 'bingVerification']) if (out[k] && !/^[\w\-.=+/]+$/.test(out[k])) throw badRequest('SEO_INVALID', 'El código de verificación solo admite letras, números y - _ . = + /');
  for (const l of ['', 'En', 'Fr', 'Ht', 'Pt']) {
    const t = str(`title${l}`, 70, 'Título de la portada');
    const d = str(`description${l}`, 300, 'Descripción');
    if (!l || t) out[`title${l}`] = t;
    if (!l || d) out[`description${l}`] = d;
  }
  s['seo.defaults'] = out;
}

/** Company data for the footer, /sobre-nosotros and the legal texts: plain text, every field optional. */
function validateCompany(s: Record<string, any>) {
  const v = s['company.info'];
  if (v == null) return;
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('COMPANY_INVALID', 'Datos de la empresa inválidos.');
  const LIMITS: Record<string, [number, string]> = {
    legalName: [120, 'Razón social'], jurisdiction: [120, 'Jurisdicción'], address: [300, 'Dirección'], registrationNumber: [60, 'Número de registro'], taxId: [40, 'Identificación fiscal'], legalRepresentative: [120, 'Representante legal'],
    phone: [40, 'Teléfono'], supportHours: [160, 'Horario de atención'], footerText: [400, 'Texto del pie de página'],
  };
  const out: Record<string, string> = {};
  for (const [k, [max, label]] of Object.entries(LIMITS))
    for (const l of k === 'supportHours' || k === 'footerText' ? ['', 'En', 'Fr', 'Ht', 'Pt'] : ['']) {
      const x = v[`${k}${l}`] == null ? '' : v[`${k}${l}`];
      if (typeof x !== 'string' || x.trim().length > max || /[\u0000-\u001f<>]/.test(x)) throw badRequest('COMPANY_INVALID', `${label}: máximo ${max} caracteres, sin etiquetas.`);
      if (!l || x.trim()) out[`${k}${l}`] = x.trim();
    }
  if (out.phone && !/^\+?[\d\s().-]{6,40}$/.test(out.phone)) throw badRequest('COMPANY_INVALID', 'Teléfono inválido (ej.: +1 717 555 0100).');
  s['company.info'] = out;
}

function validateHelpAndSocial(s: Record<string, any>) {
  const multi = (v: unknown, min: number, max: number) =>
    typeof v === 'string' && v.trim().length >= min && v.trim().length <= max && !/[\u0000-\u0009\u000b-\u001f<>]/.test(v) && /\p{L}/u.test(v);
  const optional = (v: unknown, min: number, max: number) => v == null || v === '' || multi(v, min, max);
  const clean = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o[k] != null && String(o[k]).trim() !== '').map((k) => [k, typeof o[k] === 'string' ? o[k].trim() : o[k]]));
  const faq = s['help.faq'];
  if (faq != null) {
    if (!Array.isArray(faq) || faq.length > 40) throw badRequest('HELP_INVALID', 'Máximo 40 preguntas frecuentes.');
    faq.forEach((f: any, i: number) => {
      if (!f || !multi(f.q, 5, 200) || !multi(f.a, 5, 2000) || ['En', 'Fr', 'Ht', 'Pt'].some((l) => !optional(f[`q${l}`], 5, 200) || !optional(f[`a${l}`], 5, 2000)))
        throw badRequest('HELP_INVALID', `Revisa la pregunta ${i + 1}: pregunta de 5 a 200 caracteres y respuesta de 5 a 2.000, sin etiquetas.`);
    });
    s['help.faq'] = faq.map((f: any) => clean(f, ['q', 'a', 'qEn', 'aEn', 'qFr', 'aFr', 'qHt', 'aHt', 'qPt', 'aPt']));
  }
  const sellers = s['help.sellers'];
  if (sellers != null) {
    if (typeof sellers !== 'object' || !Array.isArray(sellers.sections) || sellers.sections.length > 12) throw badRequest('HELP_INVALID', 'Máximo 12 secciones de ayuda para vendedores.');
    sellers.sections.forEach((x: any, i: number) => {
      if (!x || !multi(x.title, 3, 120) || !multi(x.body, 5, 3000) || ['En', 'Fr', 'Ht', 'Pt'].some((l) => !optional(x[`title${l}`], 3, 120) || !optional(x[`body${l}`], 5, 3000)))
        throw badRequest('HELP_INVALID', `Revisa la sección ${i + 1} de vendedores: título de 3 a 120 caracteres y texto de 5 a 3.000.`);
    });
    s['help.sellers'] = { sections: sellers.sections.map((x: any) => clean(x, ['title', 'body', 'titleEn', 'bodyEn', 'titleFr', 'bodyFr', 'titleHt', 'bodyHt', 'titlePt', 'bodyPt'])) };
  }
  const com = s['help.commissions'];
  if (com != null) {
    if (typeof com !== 'object' || !multi(com.body, 5, 3000) || ['En', 'Fr', 'Ht', 'Pt'].some((l) => !optional(com[`body${l}`], 5, 3000)) || typeof com.showRate !== 'boolean' || typeof com.showPayoutMinimum !== 'boolean')
      throw badRequest('HELP_INVALID', 'Revisa el texto de comisiones (5 a 3.000 caracteres).');
    s['help.commissions'] = { ...clean(com, ['body', 'bodyEn', 'bodyFr', 'bodyHt', 'bodyPt']), showRate: com.showRate, showPayoutMinimum: com.showPayoutMinimum };
  }
  const social = s['social.links'];
  if (social != null) {
    if (!Array.isArray(social) || social.length > 8) throw badRequest('SOCIAL_INVALID', 'Máximo 8 redes sociales.');
    const seen = new Set<string>();
    s['social.links'] = social.map((l: any) => {
      const hosts = SOCIAL_HOSTS[l?.network];
      if (!hosts) throw badRequest('SOCIAL_INVALID', 'Red social no soportada.');
      if (seen.has(l.network)) throw badRequest('SOCIAL_INVALID', 'Cada red social solo puede aparecer una vez.');
      seen.add(l.network);
      let u: URL;
      try {
        u = new URL(String(l.url).trim());
      } catch {
        throw badRequest('SOCIAL_INVALID', `El enlace de ${l.network} no es válido.`);
      }
      const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
      if (u.protocol !== 'https:' || !hosts.some((h) => host === h || host.endsWith('.' + h)) || u.pathname.length < 2)
        throw badRequest('SOCIAL_INVALID', `El enlace de ${l.network} debe ser https://${hosts[0]}/tu-perfil`);
      return { network: l.network, url: u.toString() };
    });
  }
}
