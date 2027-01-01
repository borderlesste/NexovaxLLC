import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { badRequest, conflict, notFound } from '../common/errors';
import { fromMinor, toMinor } from '../common/money';
import { realOrder } from '../common/live-orders';
import { inDays, invoiceFilters, InvoiceSearch } from './invoice-search';
import { pageWithin } from '../common/paging';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export type InvoiceLine = { kind: 'COMMISSION' | 'COMMISSION_REFUND' | 'ADJUSTMENT'; ref: string | null; description: string; at: string; amount: string };
type Raw = { seller_id: string; currency: string; kind: InvoiceLine['kind']; ref: string | null; reason: string | null; at: Date; amount: string };

/**
 * Monthly commission invoice for each store (Admin → Facturación, Vendedor → Finanzas).
 *
 * Lines come from the ledger, in the month cut with the accounting-close time zone:
 * - COMMISSION: credits to PLATFORM_COMMISSION_REVENUE of each seller order (the commission charged on a sale).
 * - COMMISSION_REFUND: debits to it (commission given back when the sale was refunded), negative.
 * - ADJUSTMENT: charges the team made to the store balance (SELLER_ADJUSTMENT_REVENUE), when the setting says so.
 * An invoice is a frozen copy (issuer, store details, lines, totals) with a gapless number per prefix and year.
 * It is never edited: voiding keeps it (with reason) and, if asked, a new one is issued with a new number.
 */
@Injectable()
export class CommissionInvoicesService {
  private readonly logger = new Logger(CommissionInvoicesService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  private async bounds(month: string, tz: string, c?: PoolClient) {
    if (!MONTH.test(month)) throw badRequest('PERIOD_INVALID', 'Mes inválido (usa AAAA-MM).');
    const r = await this.db.one<{ s: Date; e: Date }>(
      `select (($1 || '-01')::date)::timestamp at time zone $2 as s, (($1 || '-01')::date + interval '1 month')::timestamp at time zone $2 as e`,
      [month, tz],
      c,
    );
    return { start: r!.s, end: r!.e };
  }

  /** Lines of every store (or one) for a period. */
  async lines(start: Date, end: Date, opts: { sellerId?: string | null; includeAdjustments: boolean; excludeTest: boolean }, c?: PoolClient) {
    const live = opts.excludeTest ? `(lb.order_id is null or ${realOrder('lb.order_id')})` : 'true';
    const rows = await this.db.many<Raw>(
      `select so.seller_id, la.currency_code as currency,
              case when e.side = 'CREDIT' then 'COMMISSION' else 'COMMISSION_REFUND' end as kind,
              '#V-' || so.public_number as ref, null::text as reason, min(lb.posted_at) as at,
              sum(case e.side when 'CREDIT' then e.amount else -e.amount end)::numeric(18,2)::text as amount
         from public.ledger_entries e join public.ledger_batches lb on lb.id = e.batch_id
         join public.ledger_accounts la on la.id = e.account_id
         left join public.order_items oi on oi.id = e.order_item_id
         join public.seller_orders so on so.id = coalesce(nullif(e.metadata->>'seller_order_id', '')::uuid, lb.seller_order_id, oi.seller_order_id)
        where la.definition_code = 'PLATFORM_COMMISSION_REVENUE' and lb.status = 'POSTED' and lb.posted_at >= $1 and lb.posted_at < $2
          and ($3::uuid is null or so.seller_id = $3) and ${live}
        group by so.seller_id, la.currency_code, e.side, so.public_number
       union all
       select lb.source_id, la.currency_code, 'ADJUSTMENT', lb.public_number::text, coalesce(lb.metadata->>'reason', lb.description), lb.posted_at, e.amount::numeric(18,2)::text
         from public.ledger_entries e join public.ledger_batches lb on lb.id = e.batch_id
         join public.ledger_accounts la on la.id = e.account_id
        where $4::boolean and la.definition_code = 'SELLER_ADJUSTMENT_REVENUE' and e.side = 'CREDIT' and lb.status = 'POSTED'
          and lb.posted_at >= $1 and lb.posted_at < $2 and ($3::uuid is null or lb.source_id = $3)
        order by 6`,
      [start, end, opts.sellerId ?? null, opts.includeAdjustments],
      c,
    );
    const groups = new Map<string, { sellerId: string; currency: string; lines: InvoiceLine[]; subtotal: bigint }>();
    for (const r of rows) {
      if (toMinor(r.amount) === 0n) continue;
      const k = `${r.seller_id}:${r.currency}`;
      const g = groups.get(k) ?? { sellerId: r.seller_id, currency: r.currency, lines: [], subtotal: 0n };
      const description = r.kind === 'COMMISSION' ? `Comisión de la plataforma por la venta ${r.ref}`
        : r.kind === 'COMMISSION_REFUND' ? `Comisión devuelta por reembolso de la venta ${r.ref}`
        : `Cargo al saldo: ${r.reason ?? ''}`.trim();
      g.lines.push({ kind: r.kind, ref: r.kind === 'ADJUSTMENT' ? `#${r.ref}` : r.ref, description, at: new Date(r.at).toISOString(), amount: fromMinor(toMinor(r.amount)) });
      g.subtotal += toMinor(r.amount);
      groups.set(k, g);
    }
    return [...groups.values()];
  }

  /** Store details printed on an invoice (also used by the per-order invoice). */
  async billTo(sellerId: string, c?: PoolClient) {
    const r = await this.db.one(
      `select coalesce(ssp.display_name, s.slug) as store, s.public_number::text as "storeNumber", slp.legal_name as "legalName",
              f.business_name, f.name, f.address_line1, f.address_line2, f.city, f.region, f.postal_code, f.address_country_code, f.tin_last4, f.form_type
         from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_legal_profiles slp on slp.seller_id = s.id
         left join lateral (select * from public.nx_seller_tax_forms t where t.seller_id = s.id and t.status in ('SUBMITTED', 'APPROVED')
                             order by (t.status = 'APPROVED') desc, t.signed_at desc limit 1) f on true
        where s.id = $1`,
      [sellerId],
      c,
    ).catch(async () =>
      // Without the tax-forms migration: store and legal name only.
      this.db.one(`select coalesce(ssp.display_name, s.slug) as store, s.public_number::text as "storeNumber", slp.legal_name as "legalName"
                     from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id left join public.seller_legal_profiles slp on slp.seller_id = s.id where s.id = $1`, [sellerId], c),
    );
    if (!r) throw notFound('Tienda');
    const address = [r.address_line1, r.address_line2, [r.city, r.region, r.postal_code].filter(Boolean).join(', '), r.address_country_code].filter(Boolean).join('\n');
    return {
      store: r.store,
      storeNumber: r.storeNumber,
      name: r.business_name || r.name || r.legalName || r.store,
      address: address || null,
      taxIdLast4: r.tin_last4 ?? null,
    };
  }

  async issuer() {
    const ci = await this.settings.get('company.info');
    return { legalName: ci.legalName, address: ci.address, taxId: ci.taxId || null, registrationNumber: ci.registrationNumber || null, phone: ci.phone || null };
  }

  private async nextNumber(prefix: string, year: number, c: PoolClient) {
    const r = await this.db.one<{ n: number }>(
      `insert into public.nx_commission_invoice_counters (prefix, year, last_number) values ($1, $2, 1)
       on conflict (prefix, year) do update set last_number = public.nx_commission_invoice_counters.last_number + 1 returning last_number as n`,
      [prefix, year],
      c,
    );
    return `${prefix}-${year}-${String(r!.n).padStart(6, '0')}`;
  }

  private migration(e: any): never {
    if (/nx_commission_invoice/.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de las facturas de comisión (20261210110000).');
    throw e;
  }

  /**
   * Issues the invoices of a month (all stores, or one). Skips stores that already have one for that month
   * (a voided one too, unless `reissue`), and stores whose net commission is zero or negative.
   */
  async issueMonth(month: string, opts: { actor?: RequestUser | null; sellerId?: string | null; reissue?: boolean; replaces?: string | null } = {}) {
    const cfg = await this.settings.get('finance.commission_invoices');
    const pc = await this.settings.get('finance.period_close');
    const b = await this.bounds(month, pc.timeZone);
    if (Date.now() < new Date(b.end).getTime()) throw conflict('INVOICE_MONTH_NOT_ENDED', 'Las facturas de un mes se emiten cuando el mes termina.');
    const groups = await this.lines(b.start, b.end, { sellerId: opts.sellerId, includeAdjustments: cfg.includeAdjustmentCharges, excludeTest: pc.excludeTestOrders });
    const existing = await this.db
      .many<{ seller_id: string; currency_code: string; status: string }>(
        `select seller_id, currency_code, status from public.nx_commission_invoices where period_month = ($1 || '-01')::date and ($2::uuid is null or seller_id = $2)`,
        [month, opts.sellerId ?? null],
      )
      .catch((e) => this.migration(e));
    const issued: string[] = [];
    let skipped = 0;
    const issuer = await this.issuer();
    for (const g of groups) {
      const prev = existing.filter((x) => x.seller_id === g.sellerId && x.currency_code === g.currency);
      if (prev.some((x) => x.status === 'ISSUED') || (prev.length && !opts.reissue) || g.subtotal <= 0n) {
        skipped++;
        continue;
      }
      try {
        const billTo = await this.billTo(g.sellerId);
        const id = await this.db.tx(async (c) => {
          await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:commission-invoice:' || $1::text))`, [cfg.numberPrefix], c);
          const dup = await this.db.one(`select 1 from public.nx_commission_invoices where seller_id = $1 and period_month = ($2 || '-01')::date and currency_code = $3 and status = 'ISSUED'`, [g.sellerId, month, g.currency], c);
          if (dup) return null;
          const taxRate = cfg.taxRate / 100;
          const tax = (g.subtotal * BigInt(Math.round(cfg.taxRate * 100)) + 5000n) / 10000n;
          const number = await this.nextNumber(cfg.numberPrefix, Number(month.slice(0, 4)), c);
          const r = await this.db.one<{ id: string }>(
            `insert into public.nx_commission_invoices (number, seller_id, period_month, currency_code, subtotal, tax_rate, tax_label, tax_amount, total, lines, issuer, bill_to, notes,
                                                         period_starts_at, period_ends_at, issued_by, replaces_invoice_id)
             values ($1,$2,($3 || '-01')::date,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17) returning id`,
            [number, g.sellerId, month, g.currency, fromMinor(g.subtotal), taxRate, cfg.taxRate > 0 ? cfg.taxLabel : null, fromMinor(tax), fromMinor(g.subtotal + tax),
             JSON.stringify(g.lines), JSON.stringify(issuer), JSON.stringify(billTo), cfg.footerNote || null, b.start, b.end, opts.actor?.id ?? null, opts.replaces ?? null],
            c,
          );
          return r!.id;
        });
        if (!id) {
          skipped++;
          continue;
        }
        issued.push(id);
        if (cfg.notifySellers) this.mail.fire(() => this.mail.commissionInvoiceIssued(id));
      } catch (e: any) {
        this.logger.warn(`commission invoice ${g.sellerId} ${month}: ${e?.message ?? e}`);
        if (opts.sellerId) throw e;
      }
    }
    if (opts.actor && issued.length) await this.audit(opts.actor.id, 'FINANCE.COMMISSION_INVOICES.ISSUED', null, { month, count: issued.length, sellerId: opts.sellerId ?? null });
    return { month, issued: issued.length, skipped, ids: issued };
  }

  /** Job: on the configured day, the invoices of the previous month. */
  async autoIssue() {
    const cfg = await this.settings.get('finance.commission_invoices');
    if (!cfg.enabled) return 0;
    const pc = await this.settings.get('finance.period_close');
    const r = await this.db.one<{ day: number; prev: string }>(
      `select extract(day from now() at time zone $1)::int as day, to_char((date_trunc('month', now() at time zone $1) - interval '1 month'), 'YYYY-MM') as prev`,
      [pc.timeZone],
    );
    if (!r || r.day < cfg.autoIssueDay) return 0;
    if (!(await this.db.one(`select to_regclass('public.nx_commission_invoices') is not null as ok`))?.ok) return 0;
    return (await this.issueMonth(r.prev)).issued;
  }

  /** Preview of a month: what each store would be billed, and the invoices already issued. */
  async month(month: string) {
    const cfg = await this.settings.get('finance.commission_invoices');
    const pc = await this.settings.get('finance.period_close');
    const b = await this.bounds(month, pc.timeZone);
    const [groups, invoices] = await Promise.all([
      this.lines(b.start, b.end, { includeAdjustments: cfg.includeAdjustmentCharges, excludeTest: pc.excludeTestOrders }),
      this.list({ month }),
    ]);
    const names = groups.length
      ? await this.db.many<{ id: string; name: string }>(`select s.id, coalesce(ssp.display_name, s.slug) as name from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = any($1::uuid[])`, [groups.map((g) => g.sellerId)])
      : [];
    const ended = Date.now() >= new Date(b.end).getTime();
    return {
      month,
      from: b.start,
      to: b.end,
      ended,
      rules: cfg,
      stores: groups.map((g) => {
        const inv = invoices.find((i: any) => i.sellerId === g.sellerId && i.currency === g.currency && i.status === 'ISSUED');
        return { sellerId: g.sellerId, store: names.find((n) => n.id === g.sellerId)?.name ?? '—', currency: g.currency, lines: g.lines.length, subtotal: fromMinor(g.subtotal), invoice: inv ? { id: inv.id, number: inv.number, total: inv.total } : null };
      }),
      invoices,
    };
  }

  async list(q: { month?: string; sellerId?: string }) {
    if (q.month && !MONTH.test(q.month)) throw badRequest('PERIOD_INVALID', 'Mes inválido (usa AAAA-MM).');
    return this.db
      .many(
        `select i.id, i.number, i.seller_id as "sellerId", coalesce(ssp.display_name, s.slug) as store, to_char(i.period_month, 'YYYY-MM') as month, i.currency_code as currency,
                i.status, i.subtotal::text as subtotal, i.tax_amount::text as tax, i.total::text as total, i.issued_at as "issuedAt", i.emailed_at as "emailedAt",
                i.voided_at as "voidedAt", i.void_reason as "voidReason"
           from public.nx_commission_invoices i join public.sellers s on s.id = i.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where ($1::text is null or i.period_month = ($1 || '-01')::date) and ($2::uuid is null or i.seller_id = $2)
          order by i.period_month desc, i.number desc limit 500`,
        [q.month ?? null, q.sellerId ?? null],
      )
      .catch((e) => this.migration(e));
  }

  /** Admin → Facturación → Comisiones: the invoices of every month by store, number and issue date. */
  async search(q: InvoiceSearch) {
    const f = invoiceFilters(q);
    const [pageSize, tz] = await Promise.all([
      this.settings.get('catalog.listing').then((l) => l.sellerStats.adminListRows),
      this.settings.get('finance.period_close').then((c) => c.timeZone),
    ]);
    const from = `from public.nx_commission_invoices i join public.sellers s on s.id = i.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where ($1::text is null or i.number ilike $2 or public.nx_search_norm(coalesce(ssp.display_name, s.slug)) like public.nx_search_norm($1)
                 or public.nx_search_norm(i.bill_to->>'name') like public.nx_search_norm($1))
            and ${inDays('i.issued_at', '$3', '$4', '$5')}`;
    const filter = [f.text, f.number, f.from, f.to, tz];
    const total = (await this.db.one<{ n: number }>(`select count(*)::int as n ${from}`, filter).catch((e) => this.migration(e)))?.n ?? 0;
    const page = pageWithin(q.page, total, pageSize);
    const items = await this.db.many(
      `select i.id, i.number, i.seller_id as "sellerId", coalesce(ssp.display_name, s.slug) as store, to_char(i.period_month, 'YYYY-MM') as month, i.currency_code as currency,
              i.status, i.total::text as total, i.issued_at as "issuedAt", i.emailed_at as "emailedAt"
         ${from}
        order by i.issued_at desc, i.number desc limit $6 offset $7`,
      [...filter, pageSize, (page - 1) * pageSize],
    );
    return { items, total, page, pageSize, timeZone: tz };
  }

  /** One invoice; with `sellerId` only if it belongs to that store. */
  async get(id: string, sellerId?: string) {
    const r = await this.db
      .one(
        `select i.id, i.number, i.seller_id as "sellerId", to_char(i.period_month, 'YYYY-MM') as month, i.currency_code as currency, i.status,
                i.subtotal::text as subtotal, (i.tax_rate * 100)::float as "taxRate", i.tax_label as "taxLabel", i.tax_amount::text as tax, i.total::text as total,
                i.lines, i.issuer, i.bill_to as "billTo", i.notes, i.period_starts_at as "from", i.period_ends_at as "to", i.issued_at as "issuedAt",
                i.voided_at as "voidedAt", i.void_reason as "voidReason", r.number as "replaces", n.number as "replacedBy"
           from public.nx_commission_invoices i left join public.nx_commission_invoices r on r.id = i.replaces_invoice_id
           left join public.nx_commission_invoices n on n.replaces_invoice_id = i.id
          where i.id = $1 and ($2::uuid is null or i.seller_id = $2)`,
        [id, sellerId ?? null],
      )
      .catch((e) => this.migration(e));
    if (!r) throw notFound('Factura');
    return r;
  }

  /** Admin → Facturación → Comisiones → «Enviar al vendedor»: e-mails the invoice again to the store owner. */
  async sendToSeller(admin: RequestUser, id: string) {
    const inv = await this.db.one<{ status: string }>(`select status from public.nx_commission_invoices where id = $1`, [id]);
    if (!inv) throw notFound('Factura');
    if (inv.status !== 'ISSUED') throw badRequest('INVOICE_NOT_ISSUED', 'Solo se pueden enviar facturas emitidas (no anuladas).');
    if (!this.mail.enabled) throw badRequest('MAIL_DISABLED', 'El envío de correos no está configurado en el servidor.');
    const r = await this.mail.commissionInvoiceIssued(id, { resend: true });
    if (r === 'NO_CONTACT') throw badRequest('INVOICE_SELLER_NO_EMAIL', 'La tienda no tiene un correo de contacto al que enviar la factura.');
    if (r === 'SKIPPED' || r === 'SUPPRESSED') throw badRequest('INVOICE_EMAIL_SKIPPED', 'El correo no se envió: la tienda desactivó estos avisos, su dirección rechaza correos o las notificaciones por correo están apagadas.');
    if (r !== 'SENT') throw badRequest('INVOICE_EMAIL_FAILED', 'No se pudo enviar el correo. Inténtalo de nuevo en unos minutos.');
    await this.audit(admin.id, 'FINANCE.COMMISSION_INVOICE.SENT', id, {});
    return { sent: true };
  }

  /** Voids an invoice (kept, with the reason) and, if asked, issues a new one for the same store and month. */
  async void(admin: RequestUser, id: string, dto: { reason: string; reissue?: boolean }) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 10) throw badRequest('INVOICE_VOID_REASON_REQUIRED', 'Explica por qué anulas la factura (al menos 10 caracteres).');
    const inv = await this.db
      .one(`update public.nx_commission_invoices set status = 'VOID', voided_at = now(), voided_by = $2, void_reason = $3 where id = $1 and status = 'ISSUED'
            returning seller_id, to_char(period_month, 'YYYY-MM') as month, number`, [id, admin.id, reason])
      .catch((e) => this.migration(e));
    if (!inv) throw conflict('INVOICE_NOT_ISSUED', 'La factura no existe o ya está anulada.');
    await this.audit(admin.id, 'FINANCE.COMMISSION_INVOICE.VOIDED', id, { number: inv.number, reason });
    const next = dto.reissue ? await this.issueMonth(inv.month, { actor: admin, sellerId: inv.seller_id, reissue: true, replaces: id }) : null;
    return { voided: inv.number, reissued: next?.ids[0] ?? null };
  }

  private async audit(userId: string, action: string, id: string | null, meta: Record<string, unknown>) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', $2, 'commission_invoice', $3::uuid, null::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $4::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, action, id, JSON.stringify(meta)],
      );
    } catch (e: any) {
      this.logger.warn(`invoice audit ${action}: ${e?.message ?? e}`);
    }
  }
}
