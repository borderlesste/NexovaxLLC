import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { RequestUser } from '../auth/auth';
import { badRequest, conflict } from '../common/errors';
import { fromMinor, toMinor } from '../common/money';
import { paymentsLive, realBatch, realOrder } from '../common/live-orders';
import { orderRef, payoutRef } from '../common/refs';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Order of the account classes in the trial balance (assets and expenses carry debit balances). */
const CLASS_ORDER = ['ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE'];
/** Orders (and cancelled withdrawals) listed on the screen; the amounts always cover all of the month. */
const SALES_LIST_MAX = 200;

type Row = { code: string; class: string; side: string; description: string | null; currency: string; opening: string; debits: string; credits: string; closing: string; batches: number };
type CancelledPayout = { id: string; number: string; seller: string | null; currency: string; amount: string; reservedAt: Date; cancelledAt: Date; sameMonth: boolean; lines: { code: string; debits: string; credits: string; batches: number }[] };

/**
 * Trial balance and monthly close of the ledger (Admin → Finanzas → Cierre contable).
 *
 * The trial balance of a month lists every ledger account type (all stores' accounts added up) with its
 * opening balance, the month's debits and credits and the closing balance, as debit − credit (positive =
 * debit balance). In a double-entry ledger both the month's debits = credits and the closing balances add
 * up to zero; the close refuses a month where that fails.
 * Closing keeps a snapshot of the trial balance and locks the month (trigger on ledger_batches, migration
 * 20261210090000). Viewing a closed month shows the snapshot and any difference with the live figures.
 */
@Injectable()
export class AccountingPeriodsService {
  private readonly logger = new Logger(AccountingPeriodsService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  private async cfg(c?: PoolClient) {
    return this.settings.get('finance.period_close', c);
  }

  private async bounds(month: string, tz: string, c?: PoolClient) {
    if (!MONTH.test(month)) throw badRequest('PERIOD_INVALID', 'Mes inválido (usa AAAA-MM).');
    const r = await this.db.one<{ s: Date; e: Date; now: string }>(
      `select (($1 || '-01')::date)::timestamp at time zone $2 as s, (($1 || '-01')::date + interval '1 month')::timestamp at time zone $2 as e,
              to_char(now() at time zone $2, 'YYYY-MM') as now`,
      [month, tz],
      c,
    );
    return { start: r!.s, end: r!.e, current: r!.now };
  }

  private live(cfg: { excludeTestOrders: boolean }, effective = cfg.excludeTestOrders && paymentsLive()) {
    return effective ? realBatch('lb', true) : 'true';
  }

  private async period(month: string, c?: PoolClient) {
    return this.db.one(`select * from public.nx_accounting_periods where period_month = ($1 || '-01')::date`, [month], c).catch((e: any) => {
      if (/nx_accounting_periods/.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración del cierre contable (20261210090000).');
      throw e;
    });
  }

  /** Every month from the first ledger movement to the current one, newest first, with its state. */
  async months() {
    const cfg = await this.cfg();
    const rows = await this.db.many(
      `with b as (select date_trunc('month', lb.posted_at at time zone $1)::date as m, lb.currency_code, count(*)::int as n, sum(lb.debit_total) as d
                    from public.ledger_batches lb where lb.status = 'POSTED' and ${this.live(cfg)} group by 1, 2),
            span as (select coalesce(min(m), date_trunc('month', now() at time zone $1)::date) as first from b)
       select to_char(g.m, 'YYYY-MM') as month,
              coalesce((select sum(n) from b where b.m = g.m), 0)::int as batches,
              coalesce((select json_agg(json_build_object('currency', currency_code, 'debits', d::numeric(18,2)::text)) from b where b.m = g.m), '[]'::json) as totals,
              p.status, p.closed_at as "closedAt", p.reopened_at as "reopenedAt",
              coalesce(cu.display_name, cuu.email::text) as "closedBy",
              ((g.m + interval '1 month')::timestamp at time zone $1) + make_interval(days => $2::int) as "closableFrom"
         from span, generate_series(span.first, date_trunc('month', now() at time zone $1)::date, interval '1 month') g(m)
         left join public.nx_accounting_periods p on p.period_month = g.m::date
         left join public.users cuu on cuu.id = p.closed_by left join public.user_profiles cu on cu.user_id = cuu.id
        order by g.m desc limit 120`,
      [cfg.timeZone, cfg.closeAfterDays],
    ).catch((e: any) => {
      if (/nx_accounting_periods/.test(String(e?.message))) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración del cierre contable (20261210090000).');
      throw e;
    });
    const now = Date.now();
    const items = rows.map((r: any) => ({
      ...r,
      status: r.status === 'CLOSED' ? 'CLOSED' : r.status === 'REOPENED' ? 'REOPENED' : 'OPEN',
      canCloseFrom: r.closableFrom,
      ended: new Date(r.closableFrom).getTime() <= now,
    }));
    // Oldest month with movements that is still open: the next one to close when closing in order.
    const pending = [...items].reverse().find((m) => m.status !== 'CLOSED' && m.ended && m.batches > 0) ?? null;
    return { rules: cfg, nextToClose: pending?.month ?? null, items };
  }

  /** Trial balance of a month, live from the ledger (and the stored snapshot when the month is closed). */
  async trialBalance(month: string) {
    const cfg = await this.cfg();
    const p = await this.period(month);
    // A closed month keeps the time zone it was closed with.
    const tz = p?.status === 'CLOSED' ? p.time_zone : cfg.timeZone;
    const calculatedBounds = await this.bounds(month, tz);
    const b = p?.status === 'CLOSED' ? { ...calculatedBounds, start: p.starts_at, end: p.ends_at } : calculatedBounds;
    const snapshot = p?.status === 'CLOSED' ? (p.snapshot as (ReturnType<AccountingPeriodsService['summarize']> & { comparisonCriteria?: { version?: number; excludeTestOrdersEffective?: boolean } }) | null) : null;
    const criteria = snapshot?.comparisonCriteria;
    // Version 1 amounts originate from PostgreSQL numeric(18,2)::text.
    const validSnapshotAmount = (v: unknown) => typeof v === 'string' && /^-?(?:0|[1-9][0-9]{0,15})[.][0-9]{2}$/.test(v) && v !== '-0.00';
    const comparisonAvailable = criteria?.version === 1 && typeof criteria.excludeTestOrdersEffective === 'boolean' && Array.isArray(snapshot?.rows) && snapshot.rows.every((r: Row) => r && typeof r.code === 'string' && typeof r.currency === 'string' && validSnapshotAmount(r.closing) && validSnapshotAmount(r.debits) && validSnapshotAmount(r.credits)) && new Set(snapshot.rows.map((r: Row) => JSON.stringify([r.currency, r.code]))).size === snapshot.rows.length;
    const effective = comparisonAvailable ? criteria!.excludeTestOrdersEffective : undefined;
    // Read before the balance: a withdrawal cancelled in between is then only missing here, never taken off twice.
    const cancelled = await this.cancelledPayouts(b.start, b.end, cfg, effective);
    const live = await this.compute(b.start, b.end, cfg, undefined, effective);
    const sales = await this.sales(b.start, b.end, cfg, effective);
    const differences = comparisonAvailable ? this.diff(snapshot!.rows, live.rows) : [];
    const checks = await this.checks(month, b, cfg, live);
    return {
      month,
      timeZone: tz,
      from: b.start,
      to: b.end,
      status: p?.status ?? 'OPEN',
      closedAt: p?.closed_at ?? null,
      closeNote: p?.close_note ?? null,
      reopenedAt: p?.reopened_at ?? null,
      reopenNote: p?.reopen_note ?? null,
      ...live,
      ...this.withoutCancelledPayouts(live, cancelled),
      sales,
      snapshotAt: snapshot?.computedAt ?? null,
      differences,
      comparisonAvailable,
      checks,
      rules: cfg,
    };
  }

  private async compute(start: Date, end: Date, cfg: { excludeTestOrders: boolean }, c?: PoolClient, effective?: boolean) {
    const rows = await this.db.many<Row>(
      `select d.code, d.account_class as class, d.normal_side as side, d.description, la.currency_code as currency,
              coalesce(sum(case when lb.posted_at < $1 then case e.side when 'DEBIT' then e.amount else -e.amount end end), 0)::numeric(18,2)::text as opening,
              coalesce(sum(case when lb.posted_at >= $1 and e.side = 'DEBIT' then e.amount end), 0)::numeric(18,2)::text as debits,
              coalesce(sum(case when lb.posted_at >= $1 and e.side = 'CREDIT' then e.amount end), 0)::numeric(18,2)::text as credits,
              coalesce(sum(case e.side when 'DEBIT' then e.amount else -e.amount end), 0)::numeric(18,2)::text as closing,
              count(distinct case when lb.posted_at >= $1 then lb.id end)::int as batches
         from public.ledger_entries e join public.ledger_batches lb on lb.id = e.batch_id
         join public.ledger_accounts la on la.id = e.account_id join public.ledger_account_definitions d on d.code = la.definition_code
        where lb.status = 'POSTED' and lb.posted_at < $2 and ${this.live(cfg, effective)}
        group by 1, 2, 3, 4, 5`,
      [start, end],
      c,
    );
    return this.summarize(rows);
  }

  /**
   * Orders with money collected or refunded in the month, with what was cancelled apart from what stands. TEST orders
   * are listed and flagged (so the list matches Admin → Pedidos), but never add to the money that stands.
   */
  private async sales(start: Date, end: Date, cfg: { excludeTestOrders: boolean }, effective = cfg.excludeTestOrders && paymentsLive()) {
    const rows = await this.db.many<{ id: string; number: string; placedAt: Date; currency: string; test: boolean; collected: string; cancelled: string }>(
      `select o.id, o.public_number::text as number, o.placed_at as "placedAt", lb.currency_code as currency,
              ${effective ? `not ${realOrder('o.id', true)}` : 'false'} as test,
              coalesce(sum(case when lb.batch_type = 'PAYMENT_CAPTURE' and e.side = 'DEBIT' then e.amount end), 0)::numeric(18,2)::text as collected,
              coalesce(sum(case when lb.batch_type = 'REFUND' and e.side = 'CREDIT' and la.definition_code in ('BANK_CASH','PROCESSOR_CLEARING') then e.amount end), 0)::numeric(18,2)::text as cancelled
         from public.ledger_batches lb join public.orders o on o.id = lb.order_id
         join public.ledger_entries e on e.batch_id = lb.id join public.ledger_accounts la on la.id = e.account_id
        where lb.status = 'POSTED' and lb.batch_type in ('PAYMENT_CAPTURE','REFUND') and lb.posted_at >= $1 and lb.posted_at < $2
        group by o.id, lb.currency_code order by o.placed_at desc, o.id`,
      [start, end],
    );
    const orders = rows.map((r) => ({ ...r, number: orderRef(r.number), kept: fromMinor(toMinor(r.collected) - toMinor(r.cancelled)) }));
    const currencies = [...new Set(orders.map((r) => r.currency))].sort().map((currency) => {
      const all = orders.filter((r) => r.currency === currency);
      const sum = (rs: typeof all, k: 'kept' | 'cancelled') => fromMinor(rs.reduce((n, r) => n + toMinor(r[k]), 0n));
      const real = all.filter((r) => !r.test);
      const test = all.filter((r) => r.test);
      return {
        currency,
        kept: sum(real, 'kept'),
        keptOrders: real.filter((r) => toMinor(r.kept) > 0n).length,
        cancelled: sum(all, 'cancelled'),
        cancelledOrders: all.filter((r) => toMinor(r.cancelled) > 0n).length,
        cancelledTest: sum(test, 'cancelled'),
        testKept: sum(test, 'kept'),
      };
    });
    return { currencies, orders: orders.slice(0, SALES_LIST_MAX), orderCount: orders.length };
  }

  /**
   * Withdrawals whose money went back to the store in the month (cancelled, rejected or failed before being paid). The
   * reservation and its release are two real batches that undo each other. Only exact mirrors are returned: same
   * accounts and amounts, opposite sides.
   */
  private async cancelledPayouts(start: Date, end: Date, cfg: { excludeTestOrders: boolean }, effective = cfg.excludeTestOrders && paymentsLive()) {
    const rows = await this.db.many<CancelledPayout>(
      `select p.id, p.public_number::text as number, coalesce(ssp.display_name, s.slug) as seller, lb.currency_code as currency,
              rb.debit_total::numeric(18,2)::text as amount, rb.posted_at as "reservedAt", lb.posted_at as "cancelledAt", rb.posted_at >= $1 as "sameMonth",
              (select json_agg(x) from (
                 select la.definition_code as code, count(distinct e.batch_id)::int as batches,
                        coalesce(sum(e.amount) filter (where e.side = 'DEBIT'), 0)::numeric(18,2)::text as debits,
                        coalesce(sum(e.amount) filter (where e.side = 'CREDIT'), 0)::numeric(18,2)::text as credits
                   from public.ledger_entries e join public.ledger_accounts la on la.id = e.account_id
                  where e.batch_id in (rb.id, lb.id) group by 1 order by 1) x) as lines
         from public.payouts p
         join public.ledger_batches rb on rb.id = p.reserve_ledger_batch_id and rb.status = 'POSTED'
         join public.ledger_batches lb on lb.id = p.release_ledger_batch_id and lb.status = 'POSTED'
         left join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where lb.posted_at >= $1 and lb.posted_at < $2 and rb.posted_at < $2 and rb.currency_code = lb.currency_code
          and ${effective ? realBatch('lb', true) : 'true'} and ${effective ? realBatch('rb', true) : 'true'}
          and not exists (select 1 from public.ledger_entries e where e.batch_id in (rb.id, lb.id)
                           group by e.account_id having sum(case e.side when 'DEBIT' then e.amount else -e.amount end) <> 0)
        order by lb.posted_at desc, p.id`,
      [start, end],
    );
    return rows.map((r) => ({ ...r, number: payoutRef(r.number) }));
  }

  /**
   * Same figures without the withdrawals requested and cancelled inside the month, for the screen and its exports.
   * It is only a second reading: the ledger totals (debits, credits), the saved copy of the close and its comparison stay
   * complete, and no balance changes. A withdrawal requested in an earlier month is not taken off, because that month
   * ended with the money set aside and its return is a movement of this one.
   */
  private withoutCancelledPayouts(live: ReturnType<AccountingPeriodsService['summarize']>, payouts: CancelledPayout[]) {
    const off = payouts.filter((p) => p.sameMonth);
    const less = (total: string, currency: string, k: 'debits' | 'credits', code?: string) =>
      fromMinor(off.filter((p) => p.currency === currency).flatMap((p) => p.lines).filter((l) => !code || l.code === code).reduce((n, l) => n - toMinor(l[k]), toMinor(total)));
    return {
      rows: live.rows.map((r) => ({
        ...r,
        netDebits: less(r.debits, r.currency, 'debits', r.code),
        netCredits: less(r.credits, r.currency, 'credits', r.code),
        netBatches: r.batches - off.filter((p) => p.currency === r.currency).flatMap((p) => p.lines).filter((l) => l.code === r.code).reduce((n, l) => n + l.batches, 0),
      })),
      currencies: live.currencies.map((c) => ({ ...c, netDebits: less(c.debits, c.currency, 'debits'), netCredits: less(c.credits, c.currency, 'credits') })),
      cancelledPayouts: { items: payouts.slice(0, SALES_LIST_MAX).map(({ lines, ...p }) => p), count: payouts.length },
    };
  }

  private summarize(rows: Row[]) {
    rows.sort((a, b) => a.currency.localeCompare(b.currency) || CLASS_ORDER.indexOf(a.class) - CLASS_ORDER.indexOf(b.class) || a.code.localeCompare(b.code));
    const currencies = [...new Set(rows.map((r) => r.currency))].map((currency) => {
      const rs = rows.filter((r) => r.currency === currency);
      const sum = (f: (r: Row) => bigint) => rs.reduce((a, r) => a + f(r), 0n);
      const debits = sum((r) => toMinor(r.debits));
      const credits = sum((r) => toMinor(r.credits));
      const closingDebit = sum((r) => (toMinor(r.closing) > 0n ? toMinor(r.closing) : 0n));
      const closingCredit = sum((r) => (toMinor(r.closing) < 0n ? -toMinor(r.closing) : 0n));
      const openingNet = sum((r) => toMinor(r.opening));
      const byClass = CLASS_ORDER.map((k) => ({ class: k, closing: fromMinor(rs.filter((r) => r.class === k).reduce((a, r) => a + toMinor(r.closing), 0n)) }));
      // Revenue − expenses of the month (the platform's own result; store money is a liability, not income).
      const result = rs.filter((r) => r.class === 'REVENUE' || r.class === 'EXPENSE').reduce((a, r) => a + toMinor(r.credits) - toMinor(r.debits), 0n);
      return {
        currency,
        debits: fromMinor(debits),
        credits: fromMinor(credits),
        closingDebit: fromMinor(closingDebit),
        closingCredit: fromMinor(closingCredit),
        result: fromMinor(result),
        byClass,
        balanced: debits === credits && closingDebit === closingCredit && openingNet === 0n,
      };
    });
    return { rows, currencies, computedAt: new Date().toISOString() };
  }

  private diff(before: Row[], now: Row[]) {
    const key = (r: Row) => JSON.stringify([r.currency, r.code]);
    const map = new Map(now.map((r) => [key(r), r]));
    const out: { code: string; currency: string; snapshot: string; live: string }[] = [];
    for (const r of before) {
      const n = map.get(key(r));
      map.delete(key(r));
      if (!n || n.closing !== r.closing || n.debits !== r.debits || n.credits !== r.credits) out.push({ code: r.code, currency: r.currency, snapshot: r.closing, live: n?.closing ?? '0.00' });
    }
    for (const n of map.values()) if (toMinor(n.closing) !== 0n || toMinor(n.debits) !== 0n || toMinor(n.credits) !== 0n) out.push({ code: n.code, currency: n.currency, snapshot: '0.00', live: n.closing });
    return out;
  }

  /** What blocks (or warns about) closing this month. */
  private async checks(month: string, b: { start: Date; end: Date; current: string }, cfg: { closeAfterDays: number; requireSequential: boolean; timeZone: string; excludeTestOrders: boolean }, live: ReturnType<AccountingPeriodsService['summarize']>, c?: PoolClient, effective?: boolean) {
    const closableFrom = new Date(new Date(b.end).getTime() + cfg.closeAfterDays * 86_400_000);
    const ended = Date.now() >= closableFrom.getTime();
    // Same filter as months(): a month with only TEST orders is not listed, so it must not block the next one.
    const earlierOpen = cfg.requireSequential
      ? await this.db.many<{ month: string }>(
          `select distinct to_char(date_trunc('month', lb.posted_at at time zone $2), 'YYYY-MM') as month
             from public.ledger_batches lb
            where lb.status = 'POSTED' and lb.posted_at < $1 and ${this.live(cfg, effective)}
              and not exists (select 1 from public.nx_accounting_periods p where p.status = 'CLOSED' and lb.posted_at >= p.starts_at and lb.posted_at < p.ends_at)
            order by 1 limit 12`,
          [b.start, cfg.timeZone],
          c,
        )
      : [];
    const drafts = await this.db.one<{ n: number }>(
      `select count(*)::int as n from public.ledger_batches where status = 'DRAFT' and created_at >= $1 and created_at < $2`,
      [b.start, b.end],
      c,
    );
    const unbalanced = live.currencies.filter((x) => !x.balanced).map((x) => x.currency);
    return {
      ended,
      closableFrom,
      earlierOpen: earlierOpen.map((r) => r.month),
      draftBatches: drafts?.n ?? 0,
      unbalanced,
      canClose: ended && !earlierOpen.length && !unbalanced.length,
    };
  }

  async close(admin: RequestUser, month: string, note?: string) {
    const out = await this.db.tx(async (c) => {
      await this.db.exec('set transaction isolation level read committed', [], c);
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:period-close'))`, [], c);
      // Read under the lock and not from the cache: the time zone cannot change once a month is closed.
      const cfg = await this.cfg(c);
      const p = await this.period(month, c);
      if (p?.status === 'CLOSED') throw conflict('PERIOD_ALREADY_CLOSED', 'Este mes ya está cerrado.');
      const b = await this.bounds(month, cfg.timeZone, c);
      const effective = cfg.excludeTestOrders && paymentsLive();
      const live = await this.compute(b.start, b.end, cfg, c, effective);
      const ch = await this.checks(month, b, cfg, live, c, effective);
      if (!ch.ended) throw conflict('PERIOD_NOT_ENDED', `Este mes se podrá cerrar a partir del ${ch.closableFrom.toISOString().slice(0, 10)}.`);
      if (ch.earlierOpen.length) throw conflict('PERIOD_EARLIER_OPEN', `Primero cierra los meses anteriores: ${ch.earlierOpen.join(', ')}.`);
      if (ch.unbalanced.length) throw conflict('PERIOD_UNBALANCED', `El balance no cuadra en ${ch.unbalanced.join(', ')}: revisa los asientos antes de cerrar.`);
      await this.db.exec(
        `insert into public.nx_accounting_periods (period_month, time_zone, starts_at, ends_at, status, closed_at, closed_by, close_note, snapshot, close_count, updated_at)
         values (($1 || '-01')::date, $2, $3, $4, 'CLOSED', now(), $5, $6, $7::jsonb, 1, now())
         on conflict (period_month) do update set time_zone = excluded.time_zone, starts_at = excluded.starts_at, ends_at = excluded.ends_at, status = 'CLOSED',
           closed_at = now(), closed_by = excluded.closed_by, close_note = excluded.close_note, snapshot = excluded.snapshot,
           close_count = public.nx_accounting_periods.close_count + 1, updated_at = now()`,
        [month, cfg.timeZone, b.start, b.end, admin.id, note?.trim() || null, JSON.stringify(Object.assign({}, live, { comparisonCriteria: { version: 1, excludeTestOrdersEffective: effective } }))],
        c,
      );
      return live;
    });
    await this.audit(admin.id, 'FINANCE.PERIOD.CLOSED', month, { note: note?.trim() || null, totals: out.currencies.map((x) => ({ currency: x.currency, debits: x.debits, credits: x.credits })) });
    return this.trialBalance(month);
  }

  async reopen(admin: RequestUser, month: string, note: string) {
    const reason = note?.trim() ?? '';
    if (reason.length < 10) throw badRequest('PERIOD_REOPEN_NOTE_REQUIRED', 'Explica por qué reabres el mes (al menos 10 caracteres).');
    await this.db.tx(async (c) => {
      await this.db.exec('set transaction isolation level read committed', [], c);
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:period-close'))`, [], c);
      const p = await this.period(month, c);
      if (p?.status !== 'CLOSED') throw conflict('PERIOD_NOT_CLOSED', 'Este mes no está cerrado.');
      const later = await this.db.one(`select to_char(period_month, 'YYYY-MM') as m from public.nx_accounting_periods where status = 'CLOSED' and period_month > ($1 || '-01')::date order by period_month limit 1`, [month], c);
      if (later) throw conflict('PERIOD_LATER_CLOSED', `Primero reabre ${later.m}: solo se puede reabrir el último mes cerrado.`);
      await this.db.exec(
        `update public.nx_accounting_periods set status = 'REOPENED', reopened_at = now(), reopened_by = $2, reopen_note = $3, updated_at = now() where period_month = ($1 || '-01')::date`,
        [month, admin.id, reason],
        c,
      );
    });
    await this.audit(admin.id, 'FINANCE.PERIOD.REOPENED', month, { note: reason });
    return this.trialBalance(month);
  }

  private async audit(userId: string, action: string, month: string, meta: Record<string, unknown>) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', $2, 'accounting_period', null::uuid, $3::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $4::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, action, month, JSON.stringify({ month, ...meta })],
      );
    } catch (e: any) {
      this.logger.warn(`period audit ${action}: ${e?.message ?? e}`);
    }
  }
}
