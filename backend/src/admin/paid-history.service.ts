import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ORDER_PREFIX } from '../common/refs';
import { likeText } from '../common/paging';
import { SettingsService } from '../settings/settings.service';
import { day, inDays } from './invoice-search';
import { fromMinor, toMinor } from '../common/money';
import { affiliatePaymentsSql } from './affiliate-payments.sql';

/** Every kind of payment the marketplace makes (money that leaves the platform). */
export const PAID_TYPES = ['SELLER_PAYOUT', 'CUSTOMER_REFUND', 'AFFILIATE_PAYOUT', 'TAX_REMITTANCE', 'SHIPPING_LABEL', 'HUB_PAYOUT'] as const;
export type PaidType = (typeof PAID_TYPES)[number];

export type PaidRow = {
  id: string;
  type: PaidType;
  date: string;
  party: string | null;
  partyId: string | null;
  amount: string;
  currency: string;
  method: string | null;
  reference: string | null;
  document: string | null;
  documentId: string | null;
  batch: string | null;
  batchId: string | null;
  /** PAID, or REVERSED / VOIDED when the payment was undone later (left out of the totals). */
  status: 'PAID' | 'REVERSED' | 'VOIDED';
  paidBy: string | null;
  environment: string | null;
  detail: string | null;
  periodFrom: string | null;
  periodTo: string | null;
};

const MAX_ROWS = 500;

/**
 * Admin → Pagados: the history of every payment the marketplace has made: seller payouts (one by one
 * or in a batch), refunds to customers, affiliate commissions, sales tax paid to the authority,
 * shipping labels bought from the label provider and payments to pickup points (Hubs). Read only; each row links to its source.
 * Money that comes in (customer transfers, store debt payments) lives in Referencias bancarias.
 */
@Injectable()
export class PaidHistoryService {
  private batchesReady = false;
  private hubsReady = false;

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  private async hasBatches() {
    if (this.batchesReady) return true;
    const r = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_payout_batches') is not null as ok`);
    this.batchesReady = !!r?.ok;
    return this.batchesReady;
  }

  private async hasHubs() {
    if (this.hubsReady) return true;
    const r = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_hub_movements') is not null as ok`);
    this.hubsReady = !!r?.ok;
    return this.hubsReady;
  }

  async list(q: { type?: string; q?: string; from?: string; to?: string; includeTest?: boolean }) {
    const type = (PAID_TYPES as readonly string[]).includes(q.type ?? '') ? (q.type as PaidType) : null;
    const search = q.q?.trim() ? likeText(q.q) : null;
    // Whole days of the accounting time zone, like Facturación: a payment made tonight belongs to today.
    const [from, to] = [day(q.from), day(q.to)];
    const { timeZone } = await this.settings.get('finance.period_close');
    const who = (col: string) => `(select coalesce(up.display_name, u.email::text) from public.users u left join public.user_profiles up on up.user_id = u.id where u.id = ${col})`;
    const store = (col: string) => `(select coalesce(ssp.display_name, s.slug) from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = ${col})`;
    const batchId = (await this.hasBatches())
      ? `(select b.id::text from public.nx_payout_batches b where b.number = pa.provider_evidence->>'batch' limit 1)`
      : 'null::text';
    const parts = [
      // Seller payouts that reached the store: «Liquidar» one by one, a closed batch or a payout provider.
      `select p.id::text as id, 'SELLER_PAYOUT'::text as type, p.paid_at as date, ${store('p.seller_id')} as party, p.seller_id::text as party_id,
              p.requested_amount as amount, p.currency_code::text as currency, coalesce(pa.provider_evidence->>'method', pa.provider_code) as method,
              case when pa.provider_evidence->>'method' = 'BATCH_FILE' then nullif(pa.provider_evidence->>'bank_reference', '') else pa.external_transfer_id end as reference,
              'PO-' || p.public_number as document, p.id::text as document_id, pa.provider_evidence->>'batch' as batch, ${batchId} as batch_id,
              case when p.status = 'REVERSED' then 'REVERSED' else 'PAID' end as status,
              ${who("nullif(pa.provider_evidence->>'recorded_by', '')::uuid")} as paid_by, pa.environment as environment,
              nullif(concat_ws(' ', a.display_label, '•••• ' || a.display_last4), '') as detail, null::text as period_from, null::text as period_to
         from public.payouts p
         left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
         left join lateral (select x.provider_code, x.environment, x.external_transfer_id, x.provider_evidence from public.payout_attempts x
                             where x.payout_id = p.id order by x.created_at desc limit 1) pa on true
        where p.paid_at is not null and p.status in ('PAID', 'REVERSED')`,
      // Refunds the payment provider (or finance) completed: the money went back to the customer.
      `select r.id::text, 'CUSTOMER_REFUND', coalesce(r.completed_at, r.updated_at), ${who('r.customer_id')}, r.customer_id::text,
              r.refund_amount, r.currency_code::text, r.provider_code, r.provider_refund_id,
              '${ORDER_PREFIX}-' || o.public_number, o.id::text, null, null, 'PAID',
              ${who('r.approved_by')}, pay.environment, '${ORDER_PREFIX}-REE-' || r.public_number, null, null
         from public.refunds r left join public.payments pay on pay.id = r.payment_id left join public.orders o on o.id = r.order_id
        where r.status = 'COMPLETED'`,
      // Affiliate commissions paid outside the platform: one row per payment (all the earnings settled together).
      `select ap.id, 'AFFILIATE_PAYOUT', ap.paid_at, ${who('ap.owner_user_id')}, ap.owner_user_id::text,
              ap.amount, ap.currency_code::text, 'MANUAL', ap.reference, null, null, null, null, 'PAID',
              ${who('ap.actor_user_id')}, null, null, null, null
         from (${affiliatePaymentsSql}) ap`,
      // Sales tax paid to the tax authority (Finanzas → Registrar pago de impuestos).
      `select lb.id::text, 'TAX_REMITTANCE', lb.posted_at, null, null, lb.debit_total, lb.currency_code::text, 'MANUAL', lb.metadata->>'reference',
              null, null, null, null, 'PAID', ${who('lb.actor_user_id')}, null, lb.metadata->>'notes', lb.metadata->>'periodFrom', lb.metadata->>'periodTo'
         from public.ledger_batches lb where lb.batch_type = 'TAX_REMITTANCE' and lb.status = 'POSTED'`,
      // Shipping labels the marketplace bought from the label provider (not the shipping a seller arranged and paid).
      `select l.id::text, 'SHIPPING_LABEL', l.purchased_at, l.shipping_provider_code, null, l.actual_cost_amount, l.currency_code::text,
              l.shipping_provider_code, l.provider_transaction_id, '${ORDER_PREFIX}-' || o.public_number, o.id::text, null, null,
              case when l.voided_at is not null then 'VOIDED' else 'PAID' end, null,
              case when l.provider_messages->>'test' = 'true' then 'TEST' when l.provider_messages->>'test' = 'false' then 'LIVE' end,
              nullif(concat_ws(' · ', coalesce(l.carrier_name, l.carrier_code), l.service_name), ''), null, null
         from public.shipping_labels l join public.shipments sh on sh.id = l.shipment_id left join public.orders o on o.id = sh.order_id
        where l.purchased_at is not null and l.shipping_provider_code <> 'SELLER_MANUAL' and coalesce(l.actual_cost_amount, 0) > 0`,
    ];
    if (await this.hasHubs())
      // Payments to a pickup point (Admin → Hubs → Pagos).
      parts.push(
        `select m.id::text, 'HUB_PAYOUT', m.created_at, h.name, h.id::text, m.amount, m.currency_code::text, 'MANUAL', m.reference,
                'HM-' || m.public_number, h.application_id::text, null, null, 'PAID', ${who('m.created_by')}, null, m.destination, null, null
           from public.nx_hub_movements m join public.nx_hubs h on h.id = m.hub_id where m.kind = 'PAYOUT'`,
      );
    const where = `where ($1::text is null or x.type = $1)
          and ($2::text is null or x.reference ilike $2 or x.party ilike $2 or x.document ilike $2 or x.detail ilike $2 or x.batch ilike $2)
          and ${inDays('x.date', '$3', '$4', '$6')}
          and ($5::boolean or coalesce(x.environment, 'LIVE') <> 'TEST')`;
    const base = `(${parts.join('\n union all\n')}) x`;
    const params = [type, search, from, to, !!q.includeTest, timeZone];
    const [rows, summary] = await Promise.all([
      this.db.many<any>(`select * from ${base} ${where} order by x.date desc nulls last, x.id limit ${MAX_ROWS}`, params),
      this.db.many<{ type: PaidType; currency: string; n: number; amount: string }>(
        `select x.type, x.currency, count(*)::int as n, coalesce(sum(x.amount), 0)::text as amount from ${base} ${where} and x.status = 'PAID'
          group by x.type, x.currency order by x.type, x.currency`,
        params,
      ),
    ]);
    // Totals of what was really paid (reversed payouts and voided labels are left out), per type and currency.
    const totals = new Map<string, bigint>();
    for (const s of summary) totals.set(s.currency, (totals.get(s.currency) ?? 0n) + toMinor(s.amount));
    return {
      types: PAID_TYPES,
      truncated: rows.length >= MAX_ROWS,
      summary: summary.map((s) => ({ type: s.type, currency: s.currency, count: s.n, amount: fromMinor(toMinor(s.amount)) })),
      totals: [...totals].map(([currency, v]) => ({ currency, amount: fromMinor(v) })),
      rows: rows.map(
        (r): PaidRow => ({
          id: r.id, type: r.type, date: r.date, party: r.party, partyId: r.party_id, amount: fromMinor(toMinor(r.amount)), currency: r.currency,
          method: r.method, reference: r.reference, document: r.document, documentId: r.document_id, batch: r.batch, batchId: r.batch_id,
          status: r.status, paidBy: r.paid_by, environment: r.environment, detail: r.detail, periodFrom: r.period_from, periodTo: r.period_to,
        }),
      ),
    };
  }
}
