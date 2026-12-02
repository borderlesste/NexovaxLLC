import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';

/** Columns that are internal security material, never personal data worth handing out (hashes, ciphertexts, tokens). */
const INTERNAL_KEY = /(hash|cipher|secret|token|encrypt|password|key_version)/i;

/** Drops internal columns from a row (and from the rows nested in it). */
export function scrubRow(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrubRow);
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !INTERNAL_KEY.test(k)).map(([k, x]) => [k, scrubRow(x)]));
}

/** Rows per section: enough for any real account, bounded so one request can't pull an unbounded table. */
const LIMIT = 5000;

/**
 * «Descargar mis datos»: a copy of the personal data the account holds, in a portable format (JSON).
 * Right of access and portability (GDPR art. 15 and 20, CCPA right to know, Ley 172-13 in DR…).
 * Each section is read on its own: one that fails is reported as unavailable instead of failing the whole copy.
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
    const [account, profile, addresses, orders, reviews, favorites, following, policies, support, messages, notifications, deletion] = await Promise.all([
      s('account', `select to_jsonb(u) as row from public.users u where u.id = $1 limit $2`),
      s('profile', `select to_jsonb(p) as row from public.user_profiles p where p.user_id = $1 limit $2`),
      s('addresses', `select to_jsonb(a) as row from public.addresses a where a.user_id = $1 and a.deleted_at is null order by a.created_at limit $2`),
      s('orders', `select to_jsonb(o) || jsonb_build_object('items', coalesce((select jsonb_agg(to_jsonb(oi) order by oi.created_at) from public.order_items oi where oi.order_id = o.id), '[]'::jsonb)) as row
                     from public.orders o where o.customer_id = $1 order by o.placed_at desc nulls last limit $2`),
      s('reviews', `select to_jsonb(r) as row from public.product_reviews r where r.user_id = $1 order by r.created_at desc limit $2`),
      s('favorites', `select jsonb_build_object('productId', f.product_id, 'title', p.title, 'addedAt', f.created_at) as row
                        from public.customer_favorites f left join public.products p on p.id = f.product_id where f.user_id = $1 order by f.created_at desc limit $2`),
      s('following', `select jsonb_build_object('storeId', sf.seller_id, 'store', coalesce(ssp.display_name, s.slug), 'followedAt', sf.created_at) as row
                        from public.seller_followers sf left join public.sellers s on s.id = sf.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = sf.seller_id
                       where sf.user_id = $1 order by sf.created_at desc limit $2`),
      s('policies', `select to_jsonb(a) || jsonb_build_object('policy', p.code, 'version', v.version_number) as row
                       from public.policy_acceptances a join public.policy_versions v on v.id = a.policy_version_id join public.policies p on p.id = v.policy_id
                      where a.user_id = $1 order by v.version_number limit $2`),
      s('support', `select to_jsonb(t) as row from public.support_tickets t where t.requester_user_id = $1 order by t.created_at desc limit $2`),
      s('messages', `select jsonb_build_object('conversationId', m.conversation_id, 'text', m.body_text, 'sentAt', m.created_at, 'status', m.status) as row
                       from public.conversation_messages m where m.sender_user_id = $1 order by m.created_at desc limit $2`),
      s('notifications', `select jsonb_build_object('title', n.title, 'body', n.body, 'category', n.category_code, 'createdAt', n.created_at) as row
                            from public.notifications n where n.user_id = $1 order by n.created_at desc limit $2`),
      s('deletion', `select to_jsonb(d) as row from public.nx_account_deletion_requests d where d.user_id = $1 order by d.requested_at desc limit $2`),
    ]);
    const sections = { addresses, orders, reviews, favorites, following, policies, support, messages, notifications, deletion };
    await this.audit(userId, Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, Array.isArray(v) ? v.length : 'unavailable'])));
    return {
      format: 'nexovax-data-export',
      version: 1,
      generatedAt: new Date().toISOString(),
      note: 'Copia de los datos personales de tu cuenta. Los pagos con tarjeta los guarda el procesador (Stripe/PayPal), no NEXOVAX.',
      account: Array.isArray(account) ? account[0] ?? null : account,
      profile: Array.isArray(profile) ? profile[0] ?? null : profile,
      addresses, orders, reviews, favorites, following, policies, support, messages, notifications, deletion,
    };
  }
}
