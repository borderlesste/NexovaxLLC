import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { badRequest, conflict, notFound } from '../common/errors';
import { fromMinor, toMinor } from '../common/money';
import { realOrder } from '../common/live-orders';

export type AdjustmentKind = 'CREDIT' | 'DEBIT' | 'DEBT_PAYMENT';

/** Ledger batch types written here (the store sees them in its account statement). */
export const ADJUSTMENT_BATCH = 'SELLER_BALANCE_ADJUSTMENT';
export const DEBT_PAYMENT_BATCH = 'SELLER_DEBT_PAYMENT';
export const DEBT_RECOVERY_BATCH = 'SELLER_DEBT_RECOVERY';

/** Most statement rows returned at once (a month of a busy store fits; a longer range says it was cut). */
const STATEMENT_MAX_ROWS = 3000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What a store owes the marketplace and what the team changes by hand in its balance.
 *
 * - Debt = ledger account SELLER_RECEIVABLE (a refund, return label or dispute charged after the money was
 *   paid out). `recoverDebt` takes it from the available balance (DEBIT SELLER_AVAILABLE / CREDIT
 *   SELLER_RECEIVABLE) whenever there is some; it runs before every payout, after adjustments and in a job.
 * - Adjustments are double-entry batches against SELLER_ADJUSTMENT_EXPENSE (credit to the store) or
 *   SELLER_ADJUSTMENT_REVENUE (charge to the store; whatever the available balance can't cover becomes debt).
 *   The reason, the note for the store, the reference and the admin are kept on the posted batch, which is
 *   immutable: a mistake is corrected with the opposite adjustment.
 * - A debt paid by the store outside the platform (bank transfer) is DEBIT BANK_CASH / CREDIT SELLER_RECEIVABLE.
 */
@Injectable()
export class SellerBalanceService {
  private readonly logger = new Logger(SellerBalanceService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  private async account(code: string, currency: string, sellerId: string | null, c: PoolClient) {
    const r = await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account($1,$2,$3,null,null) as id`, [code, currency, sellerId], c);
    return r!.id;
  }

  /** Same per-store lock as withdrawals: a debt recovery, an adjustment and a payout never interleave. */
  private lock(sellerId: string, c: PoolClient) {
    return this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:payout:' || $1::text))`, [sellerId], c);
  }

  private async balance(sellerId: string, currency: string, c: PoolClient) {
    const b = await this.db.one(
      `select available_amount::text as available, receivable_amount::text as receivable, version
         from public.seller_balance_projections where seller_id = $1 and currency_code = $2 for update`,
      [sellerId, currency],
      c,
    );
    return { available: toMinor(b?.available ?? 0), receivable: toMinor(b?.receivable ?? 0), version: Number(b?.version ?? 0) };
  }

  /**
   * Pays the store's debt from its available balance (inside the caller's transaction, under the store lock).
   * Returns the amount recovered. Does nothing when the setting is off or there is nothing to net.
   */
  async recoverDebt(sellerId: string, currency: string, c: PoolClient, opts: { force?: boolean } = {}): Promise<bigint> {
    if (!opts.force && !(await this.settings.get('finance.seller_balance', c)).autoRecoverDebt) return 0n;
    await this.lock(sellerId, c);
    const b = await this.balance(sellerId, currency, c);
    const amount = b.available < b.receivable ? b.available : b.receivable;
    if (amount <= 0n) return 0n;
    const key = `seller-debt-recovery:${sellerId}:${currency}:v${b.version}`;
    const batch = await this.db.one<{ id: string }>(
      `insert into public.ledger_batches (batch_type, status, currency_code, source_type, source_id, idempotency_key, correlation_id, description, metadata)
       values ($1,'DRAFT',$2,'SELLER_BALANCE_MOVEMENT',$3,$4,$5,'Saldo a deber descontado del saldo disponible',$6::jsonb)
       on conflict (idempotency_key) do nothing returning id`,
      [DEBT_RECOVERY_BATCH, currency, sellerId, key, randomUUID(), JSON.stringify({ seller_id: sellerId })],
      c,
    );
    if (!batch) return 0n; // the same balance version was already netted
    const amt = fromMinor(amount);
    await this.db.exec(`select public.add_ledger_entry($1,$2,'DEBIT',$3,'available',null,null,'Descuento del saldo disponible','{}'::jsonb)`, [batch.id, await this.account('SELLER_AVAILABLE', currency, sellerId, c), amt], c);
    await this.db.exec(`select public.add_ledger_entry($1,$2,'CREDIT',$3,'receivable',null,null,'Saldo a deber recuperado','{}'::jsonb)`, [batch.id, await this.account('SELLER_RECEIVABLE', currency, sellerId, c), amt], c);
    await this.db.exec(`select public.post_ledger_batch($1)`, [batch.id], c);
    return amount;
  }

  /** Job: every store that owes money and has available balance (any currency). */
  async recoverAllDue() {
    if (!(await this.settings.get('finance.seller_balance')).autoRecoverDebt) return 0;
    const due = await this.db.many<{ seller_id: string; currency_code: string }>(
      `select seller_id, currency_code from public.seller_balance_projections where receivable_amount > 0 and available_amount > 0 limit 200`,
    );
    let n = 0;
    for (const d of due) {
      try {
        if ((await this.db.tx((c) => this.recoverDebt(d.seller_id, d.currency_code, c))) > 0n) n++;
      } catch (e: any) {
        this.logger.warn(`debt recovery ${d.seller_id}/${d.currency_code}: ${e?.message ?? e}`);
      }
    }
    return n;
  }

  // ------------------------------------------------------------------ manual adjustments (admin)
  async adjust(admin: RequestUser, sellerId: string, dto: { kind: AdjustmentKind; amount: number | string; reason: string; note: string; reference?: string; idempotencyKey: string; currency?: string }) {
    const cfg = await this.settings.get('finance.seller_balance');
    const currency = (dto.currency || (await this.settings.currency())).toUpperCase();
    const amount = toMinor(dto.amount);
    if (amount <= 0n) throw badRequest('AMOUNT_INVALID', 'El monto debe ser mayor que cero.');
    if (amount > toMinor(cfg.maxAdjustmentAmount)) throw badRequest('ADJUSTMENT_TOO_LARGE', `El monto supera el máximo por ajuste (${cfg.maxAdjustmentAmount}).`);
    const note = dto.note?.trim() ?? '';
    if (note.length < 10) throw badRequest('ADJUSTMENT_NOTE_REQUIRED', 'Explica el ajuste a la tienda (al menos 10 caracteres).');
    const reference = dto.reference?.trim() || null;
    let reason = dto.reason?.trim() ?? '';
    if (dto.kind === 'DEBT_PAYMENT') {
      if (!reference) throw badRequest('REFERENCE_REQUIRED', 'Indica la referencia de la transferencia recibida.');
      reason = reason || 'Pago de saldo a deber';
    } else if (!cfg.adjustmentReasons.includes(reason)) throw badRequest('ADJUSTMENT_REASON_INVALID', 'Selecciona un motivo de la lista.');
    const store = await this.db.one(`select id from public.sellers where id = $1`, [sellerId]);
    if (!store) throw notFound('Tienda');
    const key = `seller-adjustment:${sellerId}:${dto.idempotencyKey}`.slice(0, 200);

    const out = await this.db.tx(async (c) => {
      const existing = await this.db.one(`select id from public.ledger_batches where idempotency_key = $1`, [key], c);
      if (existing) return { id: existing.id as string, replay: true };
      await this.lock(sellerId, c);
      const b = await this.balance(sellerId, currency, c);
      if (dto.kind === 'DEBT_PAYMENT') {
        if (amount > b.receivable) throw conflict('DEBT_PAYMENT_EXCEEDS_DEBT', 'El monto supera lo que la tienda debe.');
        const dup = await this.db.one(
          `select 1 from public.ledger_batches where batch_type = $1 and source_id = $2 and upper(metadata->>'reference') = upper($3) limit 1`,
          [DEBT_PAYMENT_BATCH, sellerId, reference],
          c,
        );
        if (dup) throw conflict('DEBT_PAYMENT_DUPLICATE', 'Ya registraste un pago de esta tienda con esa referencia.');
      }
      const batchType = dto.kind === 'DEBT_PAYMENT' ? DEBT_PAYMENT_BATCH : ADJUSTMENT_BATCH;
      const description = dto.kind === 'CREDIT' ? 'Abono al saldo de la tienda' : dto.kind === 'DEBIT' ? 'Cargo al saldo de la tienda' : 'Pago de saldo a deber recibido';
      const batch = await this.db.one<{ id: string }>(
        `insert into public.ledger_batches (batch_type, status, currency_code, source_type, source_id, idempotency_key, actor_user_id, correlation_id, description, metadata)
         values ($1,'DRAFT',$2,'SELLER_BALANCE_ADJUSTMENT',$3,$4,$5,$6,$7,$8::jsonb) returning id`,
        [batchType, currency, sellerId, key, admin.id, randomUUID(), description,
         JSON.stringify({ seller_id: sellerId, kind: dto.kind, reason, note, reference })],
        c,
      );
      const entry = async (code: string, side: 'DEBIT' | 'CREDIT', amt: bigint, k: string, seller: string | null) => {
        if (amt <= 0n) return;
        const acc = await this.account(code, currency, seller, c).catch((e: any) => {
          // SELLER_ADJUSTMENT_* come with migration 20261210030000.
          if (/definition|foreign key|not found|NOT_FOUND/i.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de ajustes de saldo (20261210030000).');
          throw e;
        });
        await this.db.exec(`select public.add_ledger_entry($1,$2,$3,$4,$5,null,null,$6,'{}'::jsonb)`, [batch!.id, acc, side, fromMinor(amt), k, description], c);
      };
      let debt = 0n;
      if (dto.kind === 'CREDIT') {
        await entry('SELLER_ADJUSTMENT_EXPENSE', 'DEBIT', amount, 'expense', null);
        await entry('SELLER_AVAILABLE', 'CREDIT', amount, 'store', sellerId);
      } else if (dto.kind === 'DEBIT') {
        const fromAvailable = b.available >= amount ? amount : b.available > 0n ? b.available : 0n;
        debt = amount - fromAvailable;
        await entry('SELLER_AVAILABLE', 'DEBIT', fromAvailable, 'store-available', sellerId);
        await entry('SELLER_RECEIVABLE', 'DEBIT', debt, 'store-receivable', sellerId);
        await entry('SELLER_ADJUSTMENT_REVENUE', 'CREDIT', amount, 'revenue', null);
      } else {
        await entry('BANK_CASH', 'DEBIT', amount, 'bank', null);
        await entry('SELLER_RECEIVABLE', 'CREDIT', amount, 'store-receivable', sellerId);
      }
      await this.db.exec(`select public.post_ledger_batch($1)`, [batch!.id], c);
      // A credit to a store that owes money pays that debt first.
      if (dto.kind === 'CREDIT') await this.recoverDebt(sellerId, currency, c);
      return { id: batch!.id, replay: false, debt };
    });
    if (!out.replay && cfg.notifySellerOnAdjustment) this.mail.fire(() => this.mail.sellerBalanceAdjusted(out.id));
    return { id: out.id, debtCreated: 'debt' in out && out.debt ? fromMinor(out.debt) : '0.00', ...(await this.summary(sellerId, currency)) };
  }

  /** Balances, debt and the latest team adjustments of one store (admin store page). */
  async summary(sellerId: string, currency?: string) {
    const cur = currency || (await this.settings.currency());
    const [bal, adjustments] = await Promise.all([
      this.db.one(
        `select coalesce(pending_amount,0)::text as pending, coalesce(available_amount,0)::text as available, coalesce(reserve_amount,0)::text as reserve, coalesce(receivable_amount,0)::text as receivable
           from public.seller_balance_projections where seller_id = $1 and currency_code = $2`,
        [sellerId, cur],
      ),
      this.adjustments(sellerId, 20),
    ]);
    const cfg = await this.settings.get('finance.seller_balance');
    return {
      currency: cur,
      balances: { pending: bal?.pending ?? '0.00', available: bal?.available ?? '0.00', reserve: bal?.reserve ?? '0.00', receivable: bal?.receivable ?? '0.00' },
      adjustments,
      rules: { autoRecoverDebt: cfg.autoRecoverDebt, maxAdjustmentAmount: cfg.maxAdjustmentAmount, reasons: cfg.adjustmentReasons },
    };
  }

  async adjustments(sellerId: string, limit = 50) {
    return this.db.many(
      `select lb.id, lb.public_number::text as number, lb.batch_type as type, lb.metadata->>'kind' as kind, lb.debit_total::numeric(18,2)::text as amount, lb.currency_code as currency,
              lb.metadata->>'reason' as reason, lb.metadata->>'note' as note, lb.metadata->>'reference' as reference, lb.posted_at as "postedAt",
              coalesce(up.display_name, u.email::text) as "recordedBy"
         from public.ledger_batches lb left join public.users u on u.id = lb.actor_user_id left join public.user_profiles up on up.user_id = u.id
        where lb.batch_type in ($2, $3) and lb.source_id = $1 and lb.status = 'POSTED'
        order by lb.posted_at desc limit $4`,
      [sellerId, ADJUSTMENT_BATCH, DEBT_PAYMENT_BATCH, limit],
    );
  }

  /** Stores that owe the marketplace (Admin → Finanzas). */
  async debts(currency?: string) {
    const cur = currency || (await this.settings.currency());
    const rows = await this.db.many(
      `select s.id, coalesce(ssp.display_name, s.slug) as name, s.status, p.receivable_amount::text as debt, p.available_amount::text as available, p.pending_amount::text as pending,
              (select max(t.occurred_at) from public.seller_balance_transactions t where t.seller_id = p.seller_id and t.currency_code = p.currency_code and t.receivable_delta > 0) as "since"
         from public.seller_balance_projections p join public.sellers s on s.id = p.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where p.currency_code = $1 and p.receivable_amount > 0
        order by p.receivable_amount desc limit 100`,
      [cur],
    );
    const total = await this.db.one(`select coalesce(sum(receivable_amount),0)::numeric(18,2)::text as t, count(*)::int as n from public.seller_balance_projections where currency_code = $1 and receivable_amount > 0`, [cur]);
    return { currency: cur, total: total!.t, stores: total!.n, items: rows };
  }

  // ------------------------------------------------------------------ account statement
  /**
   * Every movement of the store's balance between two dates (inclusive), straight from the ledger
   * (seller_balance_transactions), with the opening and closing balances and a running total.
   * Balance = pending + available + reserved for payouts − owed. Movements of TEST orders are left out
   * once payments are live, like everywhere else.
   */
  async statement(sellerId: string, q: { from?: string; to?: string; currency?: string }) {
    const currency = (q.currency || (await this.settings.currency())).toUpperCase();
    const today = new Date().toISOString().slice(0, 10);
    const to = q.to && DAY.test(q.to) ? q.to : today;
    const from = q.from && DAY.test(q.from) ? q.from : `${to.slice(0, 7)}-01`;
    if (from > to) throw badRequest('STATEMENT_RANGE_INVALID', 'La fecha inicial debe ser anterior a la final.');
    const LIVE = `(lb.order_id is null or ${realOrder('lb.order_id')})`;
    const BAL = `(t.pending_delta + t.available_delta + t.reserve_delta - t.receivable_delta)`;
    const opening = await this.db.one(
      `select coalesce(sum(t.pending_delta),0)::numeric(18,2)::text as pending, coalesce(sum(t.available_delta),0)::numeric(18,2)::text as available,
              coalesce(sum(t.reserve_delta),0)::numeric(18,2)::text as reserve, coalesce(sum(t.receivable_delta),0)::numeric(18,2)::text as receivable,
              coalesce(sum(${BAL}),0)::numeric(18,2)::text as balance
         from public.seller_balance_transactions t join public.ledger_batches lb on lb.id = t.ledger_batch_id
        where t.seller_id = $1 and t.currency_code = $2 and t.occurred_at < $3::date and ${LIVE}`,
      [sellerId, currency, from],
    );
    const rows = await this.db.many(
      `select t.occurred_at as at, lb.public_number::text as entry, lb.batch_type as type, lb.description,
              lb.metadata->>'reason' as reason, lb.metadata->>'note' as note, lb.metadata->>'reference' as reference,
              t.pending_delta::numeric(18,2)::text as pending, t.available_delta::numeric(18,2)::text as available,
              t.reserve_delta::numeric(18,2)::text as reserve, t.receivable_delta::numeric(18,2)::text as receivable,
              ${BAL}::numeric(18,2)::text as amount,
              ($5::numeric + sum(${BAL}) over (order by t.occurred_at, lb.public_number))::numeric(18,2)::text as balance,
              so.public_number::text as "sellerOrder", po.public_number::text as payout,
              sofs.customer_total::numeric(18,2)::text as "saleGross", sofs.platform_commission_total::numeric(18,2)::text as "saleCommission",
              sofs.referral_commission_total::numeric(18,2)::text as "saleAffiliate"
         from public.seller_balance_transactions t join public.ledger_batches lb on lb.id = t.ledger_batch_id
         left join lateral (select x.id, x.public_number from public.seller_orders x
                             where x.id = lb.seller_order_id or (lb.seller_order_id is null and x.order_id = lb.order_id and x.seller_id = t.seller_id)
                             order by (x.id = lb.seller_order_id) desc limit 1) so on true
         left join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id and lb.batch_type = 'SALE'
         left join lateral (select p.public_number from public.payouts p
                             where p.seller_id = t.seller_id and lb.id in (p.reserve_ledger_batch_id, p.settlement_ledger_batch_id, p.release_ledger_batch_id, p.reversal_ledger_batch_id) limit 1) po on true
        where t.seller_id = $1 and t.currency_code = $2 and t.occurred_at >= $3::date and t.occurred_at < $4::date + 1 and ${LIVE}
        order by t.occurred_at, lb.public_number
        limit ${STATEMENT_MAX_ROWS + 1}`,
      [sellerId, currency, from, to, opening!.balance],
    );
    const truncated = rows.length > STATEMENT_MAX_ROWS;
    if (truncated) rows.length = STATEMENT_MAX_ROWS;
    const sum = (k: string) => fromMinor(rows.reduce((a, r: any) => a + toMinor(r[k]), 0n));
    const inflow = fromMinor(rows.reduce((a, r: any) => { const v = toMinor(r.amount); return v > 0n ? a + v : a; }, 0n));
    const outflow = fromMinor(rows.reduce((a, r: any) => { const v = toMinor(r.amount); return v < 0n ? a - v : a; }, 0n));
    const add = (a: string, b: string) => fromMinor(toMinor(a) + toMinor(b));
    const closing = {
      pending: add(opening!.pending, sum('pending')),
      available: add(opening!.available, sum('available')),
      reserve: add(opening!.reserve, sum('reserve')),
      receivable: add(opening!.receivable, sum('receivable')),
      balance: add(opening!.balance, sum('amount')),
    };
    const store = await this.db.one(
      `select coalesce(ssp.display_name, s.slug) as name, slp.legal_name as "legalName", slp.registration_country_code as country from public.sellers s
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id left join public.seller_legal_profiles slp on slp.seller_id = s.id where s.id = $1`,
      [sellerId],
    );
    return { currency, from, to, store, opening, closing, totals: { inflow, outflow, net: sum('amount') }, rows, truncated, maxRows: STATEMENT_MAX_ROWS };
  }
}
