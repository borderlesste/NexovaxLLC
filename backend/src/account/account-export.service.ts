import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';

/** Columns that are internal security material, never personal data worth handing out (hashes, ciphertexts, tokens). */
const INTERNAL_KEY = /(hash|cipher|secret|token|encrypt|password|key_version)/i;

/**
 * Bookkeeping columns that say nothing about the person: optimistic-lock counters, idempotency and
 * correlation keys, links to internal calculation runs and checkout sessions.
 */
const INTERNAL_FIELDS = new Set([
  'version', 'correlation_id', 'checkout_session_id', 'creation_idempotency_key', 'source_calculation_run_id',
  'source_checkout_item_id', 'client_message_key', 'deduplication_key', 'policy_version_id', 'session_id',
]);

/** Drops internal columns from a row (and from the rows nested in it). */
export function scrubRow(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrubRow);
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !INTERNAL_KEY.test(k) && !INTERNAL_FIELDS.has(k))
      .map(([k, x]) => [k, scrubRow(x)]),
  );
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Hides e-mail addresses of other people inside free text (the account's own address stays). */
export function hideOtherEmails(text: unknown, own?: string | null): unknown {
  if (typeof text !== 'string') return text;
  const me = own?.trim().toLowerCase();
  return text.replace(EMAIL, (m) => (me && m.toLowerCase() === me ? m : '[correo oculto]'));
}

/** Rows per section: enough for any real account, bounded so one request can't pull an unbounded table. */
const LIMIT = 5000;

/**
 * Notification audience, read from the screen each one links to: staff work queues (/admin…) are
 * about other people and stay out of the copy; store notices (/vendedor…) go in their own section.
 */
const STAFF_LINK = '^/admin(/|\\?|$)';
const STORE_LINK = '^/vendedor(/|\\?|$)';

/** Phone as E.164 when it was written internationally ("+1 809…" → "+1809…"); local numbers as typed. Covers rows saved before E.164. */
const E164 = (col: string) => `case when ${col} ~ '^\\s*\\+' then '+' || regexp_replace(${col}, '\\D', '', 'g') else ${col} end`;

/**
 * «Descargar mis datos»: a copy of the personal data the account holds, in a portable format (JSON).
 * Right of access and portability (GDPR art. 15 and 20, CCPA right to know, Ley 172-13 in DR…).
 * Each section is read on its own: one that fails is reported as unavailable instead of failing the whole copy.
 * Other people's data is left out (staff notices) or anonymised (the other side of a chat is a role, never a name or e-mail).
 */
@Injectable()
export class AccountExportService {
  private readonly logger = new Logger(AccountExportService.name);
  constructor(private readonly db: DbService) {}

  private async section(name: string, sql: string, userId: string) {
    try {
      const rows = await this.db.many<{ row: unknown }>(sql, [userId, LIMIT]);
      return rows.map((r) => scrubRow(r.row));
    } catch (e: any) {
      this.logger.warn(`data export section ${name}: ${e?.message ?? e}`);
      return { unavailable: true };
    }
  }

  /** What the person's Hub earned, was paid and owed. */
  private async hubMoney(userId: string) {
    const on = await this.db.many<{ ok: boolean }>(`select to_regclass('public.nx_hub_earnings') is not null and to_regclass('public.nx_hub_movements') is not null as ok`).catch(() => []);
    if (!on[0]?.ok) return {};
    return {
      hubEarnings: await this.section('hubEarnings', `select jsonb_build_object('hub', 'HUB-' || h.public_number, 'fee', e.fee, 'sharePercent', e.share_percent, 'amount', e.hub_amount, 'currency', e.currency_code,
                 'availableAt', e.available_at, 'createdAt', e.created_at) as row
            from public.nx_hub_earnings e join public.nx_hubs h on h.id = e.hub_id where h.user_id = $1 order by e.created_at desc limit $2`, userId),
      hubMovements: await this.section('hubMovements', `select jsonb_build_object('hub', 'HUB-' || h.public_number, 'number', 'HM-' || m.public_number, 'kind', m.kind, 'amount', m.amount, 'currency', m.currency_code,
                 'method', m.method, 'destination', m.destination, 'reference', m.reference, 'createdAt', m.created_at) as row
            from public.nx_hub_movements m join public.nx_hubs h on h.id = m.hub_id where h.user_id = $1 order by m.created_at desc limit $2`, userId),
    };
  }

  /** Hub applications, with the declaration accepted each time, and the Hub itself. Left out while that module is not installed. */
  private async hubs(userId: string) {
    const on = await this.db.many<{ ok: boolean }>(`select to_regclass('public.nx_hub_applications') is not null and to_regclass('public.nx_hubs') is not null as ok`).catch(() => []);
    if (!on[0]?.ok) return {};
    return {
      hubs: await this.section('hubs', `select jsonb_build_object('status', a.status, 'country', a.country_code, 'pointName', a.point_name, 'contactName', a.contact_name, 'phone', a.phone,
                 'region', a.region, 'city', a.city, 'sector', a.sector, 'address', a.address_line, 'reference', a.reference, 'openingHours', a.hours, 'capacityPackages', a.capacity_packages,
                 'submittedAt', a.submitted_at, 'reviewedAt', a.reviewed_at, 'reason', a.decision_reason, 'note', a.decision_note,
                 'files', (select coalesce(jsonb_agg(jsonb_build_object('kind', f.kind, 'name', f.original_filename, 'uploadedAt', f.created_at, 'deletedAt', f.deleted_at) order by f.created_at), '[]'::jsonb) from public.nx_hub_files f where f.application_id = a.id),
                 'declarations', (select coalesce(jsonb_agg(jsonb_build_object('text', d.declaration_text, 'acceptedAt', d.accepted_at, 'ip', d.ip, 'device', d.user_agent) order by d.submission), '[]'::jsonb) from public.nx_hub_declarations d where d.application_id = a.id),
                 'hub', (select jsonb_build_object('number', 'HUB-' || h.public_number, 'status', h.status, 'approvedAt', h.approved_at, 'currency', h.currency_code,
                                                   'maxPackageValue', h.max_package_value, 'maxHeldValue', h.max_held_value) from public.nx_hubs h where h.application_id = a.id)) as row
            from public.nx_hub_applications a where a.user_id = $1 order by a.created_at desc limit $2`, userId),
      ...(await this.hubMoney(userId)),
    };
  }

  /** Each copy handed out is recorded in the audit log (who and when; row counts, never the data itself). */
  private async audit(userId: string, counts: Record<string, number | string>) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', 'PRIVACY.DATA_EXPORT.GENERATED', 'user', $1::uuid, null::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $2::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, JSON.stringify({ counts })],
      );
    } catch (e: any) {
      this.logger.warn(`data export audit: ${e?.message ?? e}`);
    }
  }

  async export(userId: string) {
    const s = (name: string, sql: string) => this.section(name, sql, userId);
    const notificationRow = `jsonb_build_object('title', n.title, 'body', n.body, 'category', n.category_code, 'link', n.payload->>'url', 'createdAt', n.created_at, 'readAt', n.read_at) as row`;
    const [account, profile, roles, addresses, paymentMethods, notificationPreferences, orders, reviews, favorites, following, policies, support,
      conversations, notifications, stores, storeNotifications, deletion] = await Promise.all([
      s('account', `select to_jsonb(u) as row from public.users u where u.id = $1 limit $2`),
      s('profile', `select to_jsonb(p) as row from public.user_profiles p where p.user_id = $1 limit $2`),
      s('roles', `select jsonb_build_object('role', r.code, 'name', r.name, 'since', ur.assigned_at, 'expiresAt', ur.expires_at) as row
                    from public.user_roles ur join public.roles r on r.id = ur.role_id
                   where ur.user_id = $1 and ur.revoked_at is null order by ur.assigned_at limit $2`),
      s('addresses', `select to_jsonb(a) as row from public.addresses a where a.user_id = $1 and a.deleted_at is null order by a.created_at limit $2`),
      s('paymentMethods', `select jsonb_build_object('provider', pm.provider_code, 'type', pm.method_type, 'brand', pm.display_brand, 'last4', pm.display_last4,
                                  'expiryMonth', pm.expiry_month, 'expiryYear', pm.expiry_year, 'default', pm.is_default, 'status', pm.status, 'addedAt', pm.created_at) as row
                             from public.customer_payment_method_references pm where pm.customer_id = $1 order by pm.created_at limit $2`),
      // Effective choice per category: a category never changed is on (same default as Cuenta → Notificaciones).
      s('notificationPreferences', `select jsonb_build_object('category', c.code, 'name', c.name, 'configurable', c.user_configurable,
                                          'inApp', (not c.user_configurable) or coalesce((select p.enabled from public.notification_preferences p where p.user_id = $1 and p.category_code = c.code and p.channel_code = 'IN_APP'), true),
                                          'email', (not c.user_configurable) or coalesce((select p.enabled from public.notification_preferences p where p.user_id = $1 and p.category_code = c.code and p.channel_code = 'EMAIL'), true)) as row
                                      from public.notification_categories c where c.is_active order by c.code limit $2`),
      s('orders', `select jsonb_build_object(
                     'number', 'NX-' || o.public_number, 'placedAt', o.placed_at, 'paidAt', o.paid_at, 'completedAt', o.completed_at,
                     'cancelledAt', o.cancelled_at, 'closedAt', o.closed_at, 'currency', o.currency_code,
                     'status', o.lifecycle_status, 'paymentStatus', o.payment_status, 'fulfillmentStatus', o.fulfillment_status,
                     'returnStatus', o.return_status, 'refundStatus', o.refund_status, 'disputeStatus', o.dispute_status,
                     'totals', (select jsonb_build_object('products', f.product_gross_amount, 'discounts', f.discount_total, 'shipping', f.shipping_total,
                                                          'taxes', f.tax_total, 'fees', f.customer_fee_total, 'total', f.grand_total)
                                  from public.order_financial_snapshots f where f.order_id = o.id),
                     'addresses', coalesce((select jsonb_agg(jsonb_build_object('type', a.address_type, 'recipientName', a.recipient_name, 'companyName', a.company_name,
                                                  'line1', a.line1, 'line2', a.line2, 'city', a.city, 'region', a.region, 'postalCode', a.postal_code,
                                                  'countryCode', a.country_code, 'phone', ${E164('a.phone')}, 'taxIdLast4', a.tax_identifier_last4) order by a.address_type)
                                              from public.order_address_snapshots a where a.order_id = o.id), '[]'::jsonb),
                     'items', coalesce((select jsonb_agg(jsonb_build_object('product', sn.product_title, 'variant', sn.variant_title, 'sku', sn.sku,
                                              'store', coalesce(sp.display_name, se.slug), 'quantity', oi.quantity, 'unitPrice', fi.unit_price,
                                              'discount', fi.discount_amount, 'tax', fi.tax_amount, 'cancelledQuantity', oi.cancelled_quantity,
                                              'shippedQuantity', oi.shipped_quantity, 'deliveredQuantity', oi.delivered_quantity,
                                              'returnedQuantity', oi.returned_quantity, 'refundedQuantity', oi.refunded_quantity) order by oi.created_at)
                                          from public.order_items oi
                                          left join public.order_item_snapshots sn on sn.order_item_id = oi.id
                                          left join public.order_item_financial_snapshots fi on fi.order_item_id = oi.id
                                          left join public.sellers se on se.id = oi.seller_id
                                          left join public.seller_store_profiles sp on sp.seller_id = oi.seller_id
                                         where oi.order_id = o.id), '[]'::jsonb)) as row
                     from public.orders o where o.customer_id = $1 order by o.placed_at desc nulls last limit $2`),
      s('reviews', `select to_jsonb(r) as row from public.product_reviews r where r.user_id = $1 order by r.created_at desc limit $2`),
      s('favorites', `select jsonb_build_object('productId', f.product_id, 'title', p.title, 'addedAt', f.created_at) as row
                        from public.customer_favorites f left join public.products p on p.id = f.product_id where f.user_id = $1 order by f.created_at desc limit $2`),
      s('following', `select jsonb_build_object('storeId', sf.seller_id, 'store', coalesce(ssp.display_name, s.slug), 'followedAt', sf.created_at) as row
                        from public.seller_followers sf left join public.sellers s on s.id = sf.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = sf.seller_id
                       where sf.user_id = $1 order by sf.created_at desc limit $2`),
      s('policies', `select jsonb_build_object('policy', p.code, 'policyVersion', v.version_number, 'locale', a.locale, 'scope', a.acceptance_scope,
                              'method', a.acceptance_method, 'store', case when a.seller_id is not null then coalesce(sp.display_name, se.slug) end, 'acceptedAt', a.accepted_at) as row
                       from public.policy_acceptances a join public.policy_versions v on v.id = a.policy_version_id join public.policies p on p.id = v.policy_id
                       left join public.sellers se on se.id = a.seller_id left join public.seller_store_profiles sp on sp.seller_id = a.seller_id
                      where a.user_id = $1 order by a.accepted_at, p.code limit $2`),
      s('support', `select to_jsonb(t) || jsonb_build_object('number', 'NX-REP-' || t.public_number,
                             'rating', (select jsonb_build_object('score', r.score, 'comment', r.comment, 'ratedAt', r.created_at)
                                          from public.nx_support_ticket_ratings r where r.ticket_id = t.id and r.user_id = $1 order by r.created_at desc limit 1)) as row
                      from public.support_tickets t where t.requester_user_id = $1 order by t.created_at desc limit $2`),
      // Whole conversations, both sides. The other side is named by its role (store, customer, support), never by name or e-mail.
      s('conversations', `select jsonb_build_object('number', c.public_number, 'type', c.conversation_type, 'subject', c.subject, 'status', c.status,
                                  'store', coalesce(sp.display_name, se.slug), 'startedAt', c.created_at, 'lastMessageAt', c.last_message_at,
                                  'messages', coalesce((select jsonb_agg(jsonb_build_object(
                                      'from', case when m.sender_user_id = $1 then 'YOU' else coalesce(m.sender_role_snapshot, 'OTHER') end,
                                      'type', m.message_type,
                                      'text', case when m.removed_at is null and m.redacted_at is null then m.body_text end,
                                      'removed', (m.removed_at is not null or m.redacted_at is not null),
                                      'sentAt', coalesce(m.sent_at, m.created_at)) order by m.sequence_number)
                                    from public.conversation_messages m where m.conversation_id = c.id), '[]'::jsonb)) as row
                             from public.conversations c
                             left join public.sellers se on se.id = c.seller_id
                             left join public.seller_store_profiles sp on sp.seller_id = c.seller_id
                            where c.requester_user_id = $1
                               or exists (select 1 from public.conversation_participants cp where cp.conversation_id = c.id and cp.user_id = $1)
                               or exists (select 1 from public.conversation_messages cm where cm.conversation_id = c.id and cm.sender_user_id = $1)
                            order by c.created_at desc limit $2`),
      s('notifications', `select ${notificationRow} from public.notifications n
                           where n.user_id = $1 and coalesce(n.payload->>'url', '') !~ '${STAFF_LINK}' and coalesce(n.payload->>'url', '') !~ '${STORE_LINK}'
                           order by n.created_at desc limit $2`),
      // Stores the person owns or works in. Store contact details and payout methods (masked) only for the owner.
      s('stores', `select jsonb_build_object('store', coalesce(sp.display_name, s.slug), 'slug', s.slug,
                          'role', case when s.owner_user_id = $1 then 'OWNER' else 'MEMBER' end,
                          'status', s.status, 'verificationStatus', s.verification_status, 'identityVerifiedAt', s.identity_verified_at, 'createdAt', s.created_at,
                          'profile', case when s.owner_user_id = $1 then jsonb_build_object('shortDescription', sp.short_description, 'description', sp.description,
                                       'supportEmail', sp.support_email, 'supportPhone', ${E164('sp.support_phone')}, 'locale', sp.locale, 'timezone', sp.timezone) end,
                          'payoutMethods', case when s.owner_user_id = $1 then coalesce((select jsonb_agg(jsonb_build_object('provider', pa.provider_code, 'method', pa.method_code,
                                              'label', pa.display_label, 'last4', pa.display_last4, 'country', pa.country_code, 'status', pa.status,
                                              'verificationStatus', pa.verification_status, 'verifiedAt', pa.verified_at, 'addedAt', pa.created_at) order by pa.created_at)
                                            from public.seller_payout_accounts pa where pa.seller_id = s.id), '[]'::jsonb) end) as row
                     from public.sellers s left join public.seller_store_profiles sp on sp.seller_id = s.id
                    where s.owner_user_id = $1
                       or exists (select 1 from public.seller_members m where m.seller_id = s.id and m.user_id = $1 and m.removed_at is null)
                    order by s.created_at limit $2`),
      s('storeNotifications', `select ${notificationRow} from public.notifications n
                                where n.user_id = $1 and coalesce(n.payload->>'url', '') ~ '${STORE_LINK}'
                                order by n.created_at desc limit $2`),
      s('deletion', `select to_jsonb(d) as row from public.nx_account_deletion_requests d where d.user_id = $1 order by d.requested_at desc limit $2`),
    ]);

    const acc = Array.isArray(account) ? (account[0] as Record<string, unknown> | undefined) ?? null : account;
    const own = acc && typeof (acc as any).email === 'string' ? ((acc as any).email as string) : null;
    // Free text written by the platform about third parties (a buyer's e-mail in a store notice) never leaks out.
    const redact = (rows: unknown) => (Array.isArray(rows) ? rows.map((r: any) => ({ ...r, title: hideOtherEmails(r.title, own), body: hideOtherEmails(r.body, own) })) : rows);

    const sections = {
      roles, addresses, paymentMethods, notificationPreferences, orders, reviews, favorites, following, policies, support,
      conversations, notifications: redact(notifications), stores, storeNotifications: redact(storeNotifications), deletion,
      ...(await this.hubs(userId)),
    };
    await this.audit(userId, Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, Array.isArray(v) ? v.length : 'unavailable'])));
    return {
      format: 'nexovax-data-export',
      version: 2,
      generatedAt: new Date().toISOString(),
      note: 'Copia de los datos personales de tu cuenta. Los números completos de tarjetas y cuentas los guarda el procesador de pagos (Stripe/PayPal), no NEXOVAX; aquí solo aparecen enmascarados. En las conversaciones, la otra parte aparece por su papel (tienda, cliente, soporte), sin su nombre ni su correo.',
      account: acc,
      profile: Array.isArray(profile) ? profile[0] ?? null : profile,
      ...sections,
    };
  }
}
