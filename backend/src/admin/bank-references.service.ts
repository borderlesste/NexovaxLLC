import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ORDER_PREFIX } from '../common/refs';
import { likeText } from '../common/paging';
import { SettingsService } from '../settings/settings.service';
import { day, inDays } from './invoice-search';
import { affiliatePaymentsSql } from './affiliate-payments.sql';

/** Every kind of money movement that carries a bank reference typed by the team. */
export const BANK_REFERENCE_TYPES = ['SELLER_PAYOUT', 'PAYOUT_BATCH', 'AFFILIATE_PAYOUT', 'TAX_REMITTANCE', 'CUSTOMER_TRANSFER', 'SELLER_DEBT_PAYMENT', 'HUB_PAYOUT', 'HUB_DEBT_PAYMENT'] as const;
export type BankReferenceType = (typeof BANK_REFERENCE_TYPES)[number];

export type BankReferenceRow = {
  id: string;
  type: BankReferenceType;
  direction: 'IN' | 'OUT';
  date: string;
  reference: string;
  party: string | null;
  partyId: string | null;
  amount: string;
  currency: string;
  document: string | null;
  documentId: string | null;
  status: string | null;
  recordedBy: string | null;
  environment: string | null;
  /** What this row adds to the totals: 0 for tests and for payouts that were not paid (or were undone). */
  countedAmount: string;
};

const MAX_ROWS = 500;

/**
 * Admin → Referencias bancarias: one list of every bank reference recorded in the marketplace, in and out:
 * seller payouts paid one by one, payout batches, affiliate payments, tax remittances, customer bank
 * transfers confirmed by finance, payments of store debt and payments to and from pickup points (Hubs). Read only; each row links to its source.
 */
@Injectable()
export class BankReferencesService {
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

  async list(q: { type?: string; q?: string; from?: string; to?: string }) {
    const type = (BANK_REFERENCE_TYPES as readonly string[]).includes(q.type ?? '') ? (q.type as BankReferenceType) : null;
    const search = q.q?.trim() ? likeText(q.q) : null;
    // Whole days of the accounting time zone, like Facturación: a payment made tonight belongs to today.
    const [from, to] = [day(q.from), day(q.to)];
    const { timeZone } = await this.settings.get('finance.period_close');
    const who = (col: string) => `(select coalesce(up.display_name, u.email::text) from public.users u left join public.user_profiles up on up.user_id = u.id where u.id = ${col})`;
    const store = (col: string) => `(select coalesce(ssp.display_name, s.slug) from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = ${col})`;
    const parts: string[] = [
      // Seller payouts paid one by one («Liquidar»): the reference the admin typed.
      `select pa.id::text as id, 'SELLER_PAYOUT' as type, 'OUT' as direction, coalesce(p.paid_at, pa.submitted_at, pa.created_at) as date,
              pa.external_transfer_id as reference, ${store('p.seller_id')} as party, p.seller_id::text as party_id,
              p.requested_amount as amount, p.currency_code as currency, 'PO-' || p.public_number as document, p.id::text as document_id,
              p.status, ${who("nullif(pa.provider_evidence->>'recorded_by','')::uuid")} as recorded_by, pa.environment,
              case when p.status = 'PAID' and coalesce(pa.environment, 'LIVE') <> 'TEST' then p.requested_amount else 0 end as counted
         from public.payout_attempts pa join public.payouts p on p.id = pa.payout_id
        where pa.provider_evidence->>'method' = 'MANUAL_BANK_TRANSFER' and pa.external_transfer_id is not null`,
      `select ap.id, 'AFFILIATE_PAYOUT', 'OUT', ap.paid_at, ap.reference, ${who('ap.owner_user_id')}, ap.owner_user_id::text,
              ap.amount, ap.currency_code, null, null, 'PAID', ${who('ap.actor_user_id')}, null, ap.amount
         from (${affiliatePaymentsSql}) ap where ap.reference is not null`,
      // Sales tax paid to the authority (Finanzas → Registrar pago de impuestos).
      `select lb.id::text, 'TAX_REMITTANCE', 'OUT', lb.posted_at, lb.metadata->>'reference', null, null,
              lb.debit_total, lb.currency_code, null, null, 'POSTED', ${who('lb.actor_user_id')}, null, lb.debit_total
         from public.ledger_batches lb where lb.batch_type = 'TAX_REMITTANCE' and lb.status = 'POSTED' and lb.metadata->>'reference' is not null`,
      // Store debt paid back to the marketplace (Vendedores → tienda → Saldo y ajustes).
      `select lb.id::text, 'SELLER_DEBT_PAYMENT', 'IN', lb.posted_at, lb.metadata->>'reference', ${store('lb.source_id')}, lb.source_id::text,
              lb.debit_total, lb.currency_code, null, null, 'POSTED', ${who('lb.actor_user_id')}, null, lb.debit_total
         from public.ledger_batches lb where lb.batch_type = 'SELLER_DEBT_PAYMENT' and lb.status = 'POSTED' and lb.metadata->>'reference' is not null`,
      // Customer bank transfers confirmed by finance: the bank reference is kept on the charge as bt_<reference>.
      `select pc.id::text, 'CUSTOMER_TRANSFER', 'IN', coalesce(pc.captured_at, pc.created_at), substr(pc.external_charge_id, 4), ${who('pay.customer_id')}, pay.customer_id::text,
              coalesce(nullif(pc.amount_captured, 0), pc.amount), pc.currency_code, '${ORDER_PREFIX}-' || o.public_number, o.id::text, pay.status, null, pc.environment,
              case when coalesce(pc.environment, 'LIVE') <> 'TEST' then coalesce(nullif(pc.amount_captured, 0), pc.amount) else 0 end
         from public.payment_charges pc join public.payments pay on pay.id = pc.payment_id left join public.orders o on o.id = pay.order_id
        where pc.external_charge_id like 'bt\\_%'`,
    ];
    if (await this.hasBatches())
      // Payout batches: the reference of the bank transfer (or file) that paid the whole batch.
      parts.push(
        `select b.id::text, 'PAYOUT_BATCH', 'OUT', coalesce(b.completed_at, b.sent_at, b.created_at), b.bank_reference,
                null, null, b.total_amount, b.currency_code, b.number, b.id::text, b.status,
                ${who('coalesce(b.completed_by, b.sent_by)')}, null,
                case when b.status = 'COMPLETED' then coalesce((
                  select sum(i.amount) from public.nx_payout_batch_items i join public.payouts bp on bp.id = i.payout_id
                   where i.batch_id = b.id and i.status = 'PAID' and bp.status = 'PAID'
                     and not exists (select 1 from public.payout_attempts t where t.payout_id = i.payout_id and t.environment = 'TEST')), 0) else 0 end
           from public.nx_payout_batches b where b.bank_reference is not null`,
      );
    if (await this.hasHubs())
      // Admin → Hubs → Pagos: what was paid to a pickup point and what it paid back.
      parts.push(
        `select m.id::text, case m.kind when 'PAYOUT' then 'HUB_PAYOUT' else 'HUB_DEBT_PAYMENT' end, case m.kind when 'PAYOUT' then 'OUT' else 'IN' end, m.created_at, m.reference, h.name, h.id::text,
                m.amount, m.currency_code, 'HM-' || m.public_number, h.application_id::text, 'POSTED', ${who('m.created_by')}, null, m.amount
           from public.nx_hub_movements m join public.nx_hubs h on h.id = m.hub_id where m.kind in ('PAYOUT', 'DEBT_PAYMENT')`,
      );
    const rows = await this.db.many<any>(
      `select * from (${parts.join('\n union all\n')}) x
        where ($1::text is null or x.type = $1)
          and ($2::text is null or x.reference ilike $2 or x.party ilike $2 or x.document ilike $2)
          and ${inDays('x.date', '$3', '$4', '$5')}
        order by x.date desc nulls last, x.id limit ${MAX_ROWS}`,
      [type, search, from, to, timeZone],
    );
    return {
      types: BANK_REFERENCE_TYPES,
      truncated: rows.length >= MAX_ROWS,
      rows: rows.map(
        (r): BankReferenceRow => ({
          id: r.id, type: r.type, direction: r.direction, date: r.date, reference: r.reference, party: r.party, partyId: r.party_id,
          amount: String(r.amount), currency: r.currency, document: r.document, documentId: r.document_id, status: r.status,
          recordedBy: r.recorded_by, environment: r.environment, countedAmount: String(r.counted),
        }),
      ),
    };
  }
}
