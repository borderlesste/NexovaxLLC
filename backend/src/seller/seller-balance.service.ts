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
import { DEFAULT_PERIOD_CLOSE } from '../admin/period-close-settings';
import { ROLLING_RESERVE_LIMITS } from './rolling-reserve-settings';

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
      const { id: batchId, entry } = await this.openBatch(c, { type: batchType, currency, sellerId, key, actorId: admin.id, description, meta: { kind: dto.kind, reason, note, reference } });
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
      await this.db.exec(`select public.post_ledger_batch($1)`, [batchId], c);
      // A credit to a store that owes money pays that debt first.
      if (dto.kind === 'CREDIT') await this.recoverDebt(sellerId, currency, c);
      return { id: batchId, replay: false, debt };
    });
    if (!out.replay && cfg.notifySellerOnAdjustment) this.mail.fire(() => this.mail.sellerBalanceAdjusted(out.id));
    return { id: out.id, debtCreated: 'debt' in out && out.debt ? fromMinor(out.debt) : '0.00', ...(await this.summary(sellerId, currency)) };
  }

  /** A draft batch of this module and how to add its entries. */
  private async openBatch(c: PoolClient, b: { type: string; currency: string; sellerId: string; key: string; actorId: string | null; description: string; meta: Record<string, unknown> }) {
    const { id } = (await this.db.one<{ id: string }>(
      `insert into public.ledger_batches (batch_type, status, currency_code, source_type, source_id, idempotency_key, actor_user_id, correlation_id, description, metadata)
       values ($1,'DRAFT',$2,'SELLER_BALANCE_ADJUSTMENT',$3,$4,$5,$6,$7,$8::jsonb) returning id`,
      [b.type, b.currency, b.sellerId, b.key, b.actorId, randomUUID(), b.description, JSON.stringify({ seller_id: b.sellerId, ...b.meta })],
      c,
    ))!;
    const entry = async (code: string, side: 'DEBIT' | 'CREDIT', amt: bigint, k: string, seller: string | null) => {
      if (amt <= 0n) return;
      const acc = await this.account(code, b.currency, seller, c).catch((e: any) => {
        // SELLER_ADJUSTMENT_* come with migration 20261210030000.
        if (/definition|foreign key|not found|NOT_FOUND/i.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de ajustes de saldo (20261210030000).');
        throw e;
      });
      await this.db.exec(`select public.add_ledger_entry($1,$2,$3,$4,$5,null,null,$6,'{}'::jsonb)`, [id, acc, side, fromMinor(amt), k, b.description], c);
    };
    return { id, entry };
  }

  /**
   * Pays a store what it lost through no fault of its own (e.g. its package was lost at a Hub), inside the caller's
   * transaction and at most once per `key`. Returns the batch, or null when it was already paid.
   */
  async compensate(c: PoolClient, x: { sellerId: string; currency: string; amount: bigint; key: string; actorId: string | null; reason: string; note: string }) {
    if (x.amount <= 0n || (await this.db.one(`select 1 from public.ledger_batches where idempotency_key = $1`, [x.key], c))) return null;
    await this.lock(x.sellerId, c);
    const { id, entry } = await this.openBatch(c, {
      type: ADJUSTMENT_BATCH, currency: x.currency, sellerId: x.sellerId, key: x.key, actorId: x.actorId, description: 'Abono al saldo de la tienda', meta: { kind: 'CREDIT', reason: x.reason, note: x.note, reference: null },
    });
    await entry('SELLER_ADJUSTMENT_EXPENSE', 'DEBIT', x.amount, 'expense', null);
    await entry('SELLER_AVAILABLE', 'CREDIT', x.amount, 'store', x.sellerId);
    await this.db.exec(`select public.post_ledger_batch($1)`, [id], c);
    await this.recoverDebt(x.sellerId, x.currency, c);
    return id;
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

  // ------------------------------------------------------------------ rolling reserve
  /**
   * Part of each released sale that stays held for some days (setting finance.rolling_reserve, per-store
   * override in nx_seller_reserve_overrides). No ledger movement: the money stays in SELLER_AVAILABLE and
   * what can be withdrawn is available − held. A hold is active until release_at unless released early.
   * Holds are created here, idempotently (one per release batch), from the job, the store's finance page
   * and right before every withdrawal. A store with an override CUSTOM is held even if the setting is off.
   */
  async syncReserveHolds(sellerId: string | null, c?: PoolClient): Promise<number> {
    if (!(await this.reserveReady(c))) return 0;
    const cfg = await this.settings.get('finance.rolling_reserve', c);
    const r = await this.db.one<{ n: number }>(
      `with cand as (
         select lb.id as batch_id, t.seller_id, t.currency_code, lb.seller_order_id, t.available_delta as amt, lb.posted_at,
                o.mode, o.percent as o_pct, o.hold_days as o_days, coalesce(s.activated_at, s.created_at) as since,
                (select count(*) from public.ledger_batches p join public.seller_balance_transactions pt on pt.ledger_batch_id = p.id
                  where p.batch_type = 'SELLER_FUNDS_RELEASE_AVAILABLE' and p.status = 'POSTED' and pt.seller_id = t.seller_id and p.posted_at < lb.posted_at) as prior
           from public.ledger_batches lb join public.seller_balance_transactions t on t.ledger_batch_id = lb.id
           join public.sellers s on s.id = t.seller_id
           left join public.nx_seller_reserve_overrides o on o.seller_id = t.seller_id
          where lb.batch_type = 'SELLER_FUNDS_RELEASE_AVAILABLE' and lb.status = 'POSTED' and t.available_delta > 0
            and lb.posted_at > now() - interval '366 days' and ($1::uuid is null or t.seller_id = $1)
            and not exists (select 1 from public.nx_seller_reserve_holds h where h.ledger_batch_id = lb.id)
       ), rule as (
         select cand.*, case when mode = 'CUSTOM' then o_pct else $2::numeric end as pct,
                case when mode = 'CUSTOM' then o_days else $3::int end as days
           from cand
          where mode is distinct from 'EXEMPT'
            and (mode = 'CUSTOM' or ($6::boolean and ($7::boolean or since > posted_at - make_interval(days => $4::int) or prior < $5::int)))
       ), ins as (
         insert into public.nx_seller_reserve_holds (seller_id, currency_code, ledger_batch_id, seller_order_id, released_amount, amount, percent, held_at, release_at)
         select seller_id, currency_code, batch_id, seller_order_id, amt, round(amt * pct, 2), pct, posted_at, posted_at + make_interval(days => days)
           from rule where pct > 0 and round(amt * pct, 2) > 0 and posted_at + make_interval(days => days) > now()
         on conflict (ledger_batch_id) do nothing returning 1
       ) select count(*)::int as n from ins`,
      [sellerId, cfg.percent / 100, cfg.holdDays, cfg.newStoreDays, cfg.newStoreOrders, cfg.enabled, cfg.scope === 'ALL'],
      c,
    );
    return r?.n ?? 0;
  }

  private reserveTables = false;
  /** Until migration 20261210070000 runs there are no holds (payouts keep working as before). */
  private async reserveReady(c?: PoolClient) {
    if (this.reserveTables) return true;
    const r = await this.db.one(`select to_regclass('public.nx_seller_reserve_holds') is not null and to_regclass('public.nx_seller_reserve_overrides') is not null as ok`, [], c);
    this.reserveTables = !!r?.ok;
    return this.reserveTables;
  }

  /** Held amount still active for a store and currency (minor units). */
  async heldAmount(sellerId: string, currency: string, c?: PoolClient): Promise<bigint> {
    if (!(await this.reserveReady(c))) return 0n;
    const r = await this.db.one(
      `select coalesce(sum(amount),0)::numeric(18,2)::text as held from public.nx_seller_reserve_holds
        where seller_id = $1 and currency_code = $2 and released_early_at is null and release_at > now()`,
      [sellerId, currency],
      c,
    );
    return toMinor(r?.held ?? 0);
  }

  /**
   * What the store can withdraw now: available − held (never below zero). Call inside the payout
   * transaction, under the store lock, after recoverDebt.
   */
  async withdrawable(sellerId: string, currency: string, c: PoolClient): Promise<{ available: bigint; held: bigint; withdrawable: bigint }> {
    await this.syncReserveHolds(sellerId, c);
    const b = await this.db.one(`select available_amount::text as available from public.seller_balance_projections where seller_id = $1 and currency_code = $2`, [sellerId, currency], c);
    const available = toMinor(b?.available ?? 0);
    const held = await this.heldAmount(sellerId, currency, c);
    const blocked = held < available ? held : available > 0n ? available : 0n;
    return { available, held, withdrawable: available - blocked };
  }

  /** Throws when a withdrawal asks for money still held in the reserve. */
  async assertWithdrawable(sellerId: string, currency: string, amount: bigint, c: PoolClient) {
    const w = await this.withdrawable(sellerId, currency, c);
    if (w.held > 0n && amount > w.withdrawable)
      throw conflict('RESERVE_HELD', `Una parte de tu saldo (${fromMinor(w.held)}) está en la reserva de seguridad. Puedes retirar hasta ${fromMinor(w.withdrawable)}.`);
  }

  // ------------------------------------------------------------------ "ya puedes solicitar tu dinero"
  /**
   * Tells the store owner (bell + e-mail) when the money of a delivered sale becomes available, with what
   * can be withdrawn now. It runs from a job, so it always sees committed releases whatever released them
   * (job, tracking update, finance page). Only releases of the last 2 days are announced, so old ones never
   * arrive late; one notice per released sale (e-mail dedupe key funds-available:<record id>). A store that
   * turned off both channels for payments is looked at again on each run until the 2 days pass (no notice).
   */
  async fundsAvailableNotices(): Promise<number> {
    const rows = await this.db.many<{ id: string; seller_id: string; currency_code: string }>(
      `select per.id, per.seller_id, per.currency_code
         from public.payout_eligibility_records per
        where per.status = 'RELEASED' and per.released_at > now() - interval '2 days'
          and coalesce(per.available_release_amount, 0) > 0
          and not exists (select 1 from public.email_deliveries ed where ed.dedupe_key = 'funds-available:' || per.id::text)
          and not exists (select 1 from public.notifications n where n.deduplication_key = 'mail:funds-available:' || per.id::text)
        order by per.released_at limit 100`,
    );
    let sent = 0;
    for (const r of rows) {
      try {
        // The reserve hold of this release is created here if the reserve job has not run yet.
        const w = await this.db.tx((c) => this.withdrawable(r.seller_id, r.currency_code, c));
        const until = w.held > 0n && (await this.reserveReady())
          ? (await this.db.one(
              `select min(release_at) as at from public.nx_seller_reserve_holds where seller_id = $1 and currency_code = $2 and released_early_at is null and release_at > now()`,
              [r.seller_id, r.currency_code],
            ))?.at ?? null
          : null;
        await this.mail.sellerFundsAvailable(r.id, { withdrawable: fromMinor(w.withdrawable), held: fromMinor(w.held), heldUntil: until });
        sent++;
      } catch (e: any) {
        this.logger.warn(`Funds-available notice for ${r.id}: ${e?.message ?? e}`);
      }
    }
    return sent;
  }

  /** Whether the reserve applies to a store today, and with what % and days. */
  async reserveRule(sellerId: string) {
    const cfg = await this.settings.get('finance.rolling_reserve');
    const row = await this.db.one(
      `select s.created_at, coalesce(s.activated_at, s.created_at) as since, o.mode, o.percent::float as o_pct, o.hold_days as o_days, o.note, o.set_at as "setAt",
              (select count(*)::int from public.ledger_batches p join public.seller_balance_transactions pt on pt.ledger_batch_id = p.id
                where p.batch_type = 'SELLER_FUNDS_RELEASE_AVAILABLE' and p.status = 'POSTED' and pt.seller_id = s.id and pt.available_delta > 0) as releases
         from public.sellers s left join public.nx_seller_reserve_overrides o on o.seller_id = s.id where s.id = $1`,
      [sellerId],
    ).catch((e: any) => {
      if (/nx_seller_reserve/.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de la reserva de seguridad (20261210070000).');
      throw e;
    });
    if (!row) throw notFound('Tienda');
    const ageDays = Math.floor((Date.now() - new Date(row.since).getTime()) / 86_400_000);
    const isNew = ageDays < cfg.newStoreDays || row.releases < cfg.newStoreOrders;
    const override = row.mode ? { mode: row.mode as 'EXEMPT' | 'CUSTOM', percent: row.o_pct != null ? Math.round(row.o_pct * 10000) / 100 : null, holdDays: row.o_days, note: row.note, setAt: row.setAt } : null;
    let reason: 'EXEMPT' | 'CUSTOM' | 'OFF' | 'ALL' | 'NEW' | 'NOT_NEW';
    if (override?.mode === 'EXEMPT') reason = 'EXEMPT';
    else if (override?.mode === 'CUSTOM') reason = 'CUSTOM';
    else if (!cfg.enabled || cfg.percent <= 0) reason = 'OFF';
    else if (cfg.scope === 'ALL') reason = 'ALL';
    else reason = isNew ? 'NEW' : 'NOT_NEW';
    const applies = reason === 'CUSTOM' ? (override!.percent ?? 0) > 0 : reason === 'ALL' || reason === 'NEW';
    return {
      applies,
      reason,
      percent: reason === 'CUSTOM' ? override!.percent : cfg.percent,
      holdDays: reason === 'CUSTOM' ? override!.holdDays : cfg.holdDays,
      newStore: { ageDays, releases: row.releases, days: cfg.newStoreDays, orders: cfg.newStoreOrders, isNew },
      override,
    };
  }

  /** Reserve card (store finance page and admin store page). */
  async reserveSummary(sellerId: string, currency?: string) {
    const cur = currency || (await this.settings.currency());
    await this.syncReserveHolds(sellerId).catch((e: any) => this.logger.warn(`reserve sync ${sellerId}: ${e?.message ?? e}`));
    const rule = await this.reserveRule(sellerId);
    const [bal, holds, next] = await Promise.all([
      this.db.one(`select coalesce(available_amount,0)::text as available from public.seller_balance_projections where seller_id = $1 and currency_code = $2`, [sellerId, cur]),
      this.db.many(
        `select h.id, h.amount::text as amount, h.released_amount::text as "releasedAmount", round(h.percent * 100, 2)::float as percent, h.held_at as "heldAt", h.release_at as "releaseAt",
                so.public_number::text as "sellerOrder"
           from public.nx_seller_reserve_holds h left join public.seller_orders so on so.id = h.seller_order_id
          where h.seller_id = $1 and h.currency_code = $2 and h.released_early_at is null and h.release_at > now()
          order by h.release_at limit 50`,
        [sellerId, cur],
      ),
      this.db.one(
        `select min(release_at) as at from public.nx_seller_reserve_holds where seller_id = $1 and currency_code = $2 and released_early_at is null and release_at > now()`,
        [sellerId, cur],
      ),
    ]);
    const available = toMinor(bal?.available ?? 0);
    const held = await this.heldAmount(sellerId, cur);
    const blocked = held < available ? held : available > 0n ? available : 0n;
    const nextAmount = next?.at ? holds.filter((h: any) => new Date(h.releaseAt).getTime() === new Date(next.at).getTime()).reduce((a: bigint, h: any) => a + toMinor(h.amount), 0n) : 0n;
    return {
      currency: cur,
      held: fromMinor(held),
      withdrawable: fromMinor(available - blocked),
      nextRelease: next?.at ? { at: next.at, amount: fromMinor(nextAmount) } : null,
      holds,
      rule,
    };
  }

  /** Team exception for one store: EXEMPT (never held) or CUSTOM (own % and days). Only new releases. */
  async setReserveOverride(admin: RequestUser, sellerId: string, dto: { mode: 'EXEMPT' | 'CUSTOM'; percent?: number | string | null; holdDays?: number | string | null; note: string }) {
    const note = dto.note?.trim() ?? '';
    if (note.length < 5) throw badRequest('RESERVE_NOTE_REQUIRED', 'Explica el motivo de la excepción (al menos 5 caracteres).');
    if (dto.mode !== 'EXEMPT' && dto.mode !== 'CUSTOM') throw badRequest('RESERVE_MODE_INVALID', 'Elige si la tienda queda exenta o con una reserva propia.');
    let pct: number | null = null;
    let days: number | null = null;
    if (dto.mode === 'CUSTOM') {
      const [pmin, pmax] = ROLLING_RESERVE_LIMITS.percent;
      const [dmin, dmax] = ROLLING_RESERVE_LIMITS.customHoldDays;
      pct = Number(dto.percent);
      days = Number(dto.holdDays);
      if (!Number.isFinite(pct) || pct <= pmin || pct > pmax) throw badRequest('RESERVE_PERCENT_INVALID', `El porcentaje debe ser mayor que ${pmin} y como máximo ${pmax}.`);
      if (!Number.isInteger(days) || days < dmin || days > dmax) throw badRequest('RESERVE_DAYS_INVALID', `Los días deben estar entre ${dmin} y ${dmax}.`);
    }
    const store = await this.db.one(`select id from public.sellers where id = $1`, [sellerId]);
    if (!store) throw notFound('Tienda');
    await this.db.exec(
      `insert into public.nx_seller_reserve_overrides (seller_id, mode, percent, hold_days, note, set_by, set_at) values ($1,$2,$3,$4,$5,$6,now())
       on conflict (seller_id) do update set mode = excluded.mode, percent = excluded.percent, hold_days = excluded.hold_days, note = excluded.note, set_by = excluded.set_by, set_at = now()`,
      [sellerId, dto.mode, pct != null ? pct / 100 : null, days, note, admin.id],
    );
    await this.audit(admin.id, 'FINANCE.RESERVE.OVERRIDE_SET', sellerId, { mode: dto.mode, percent: pct, holdDays: days, note });
    return this.reserveSummary(sellerId);
  }

  async clearReserveOverride(admin: RequestUser, sellerId: string) {
    const r = await this.db.one(`delete from public.nx_seller_reserve_overrides where seller_id = $1 returning mode`, [sellerId]);
    if (r) await this.audit(admin.id, 'FINANCE.RESERVE.OVERRIDE_CLEARED', sellerId, { previous: r.mode });
    return this.reserveSummary(sellerId);
  }

  /** Releases every active hold of a store now (the money becomes withdrawable). */
  async releaseReserveEarly(admin: RequestUser, sellerId: string, dto: { note: string; currency?: string }) {
    const note = dto.note?.trim() ?? '';
    if (note.length < 5) throw badRequest('RESERVE_NOTE_REQUIRED', 'Explica el motivo de la liberación (al menos 5 caracteres).');
    const cur = dto.currency || (await this.settings.currency());
    const r = await this.db.tx(async (c) => {
      await this.lock(sellerId, c);
      return this.db.one(
        `with u as (update public.nx_seller_reserve_holds set released_early_at = now(), released_early_by = $3
                     where seller_id = $1 and currency_code = $2 and released_early_at is null and release_at > now() returning amount)
         select count(*)::int as n, coalesce(sum(amount),0)::numeric(18,2)::text as amount from u`,
        [sellerId, cur, admin.id],
        c,
      );
    });
    if (!r || r.n === 0) throw conflict('RESERVE_NOTHING_HELD', 'Esta tienda no tiene dinero retenido en la reserva.');
    await this.audit(admin.id, 'FINANCE.RESERVE.RELEASED_EARLY', sellerId, { holds: r.n, amount: r.amount, currency: cur, note });
    return this.reserveSummary(sellerId, cur);
  }

  private async audit(userId: string, action: string, sellerId: string, meta: Record<string, unknown>) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', $2, 'seller', $3::uuid, null::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $4::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, action, sellerId, JSON.stringify(meta)],
      );
    } catch (e: any) {
      this.logger.warn(`reserve audit ${action}: ${e?.message ?? e}`);
    }
  }

  // ------------------------------------------------------------------ account statement
  /**
   * Every movement of the store's balance between two dates (inclusive), straight from the ledger
   * (seller_balance_transactions), with the opening and closing balances and a running total.
   * Balance = pending + available + reserved for payouts − owed. Movements of TEST orders are left out
   * once payments are live, like everywhere else.
   * `forStore`: the store's own view. The platform commission of each sale is only sent when the admin keeps
   * «Mostrar el desglose de comisión al vendedor» on; the balances and movements are the same either way.
   */
  async statement(sellerId: string, q: { from?: string; to?: string; currency?: string }, forStore = false) {
    const currency = (q.currency || (await this.settings.currency())).toUpperCase();
    // Days are cut in the accounting time zone, like the month close and the commission invoices: in UTC, the
    // movements of an American evening were left out of «today» and of the last day of the month.
    const timeZone = (await this.settings.get('finance.period_close'))?.timeZone ?? DEFAULT_PERIOD_CLOSE.timeZone;
    const today = new Date().toLocaleDateString('en-CA', { timeZone });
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
        where t.seller_id = $1 and t.currency_code = $2 and t.occurred_at < ($3::date::timestamp at time zone $4) and ${LIVE}`,
      [sellerId, currency, from, timeZone],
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
        where t.seller_id = $1 and t.currency_code = $2 and t.occurred_at >= ($3::date::timestamp at time zone $6) and t.occurred_at < (($4::date + 1)::timestamp at time zone $6) and ${LIVE}
        order by t.occurred_at, lb.public_number
        limit ${STATEMENT_MAX_ROWS + 1}`,
      [sellerId, currency, from, to, opening!.balance, timeZone],
    );
    const truncated = rows.length > STATEMENT_MAX_ROWS;
    if (truncated) rows.length = STATEMENT_MAX_ROWS;
    if (forStore && (await this.settings.get('features.seller_commission_breakdown')) !== true) for (const r of rows as any[]) delete r.saleCommission;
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
