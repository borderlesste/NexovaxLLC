// CI provides an empty PostgreSQL 17 database. Local runs must opt in with the
// loopback port of a disposable nexovax_test database and its PGPASSWORD.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { AdminService } from '../src/admin/admin.service';
import { BankReferencesService } from '../src/admin/bank-references.service';
import { PaidHistoryService } from '../src/admin/paid-history.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';
import { config } from '../src/config';
import { DbService } from '../src/db/db.service';
import { ProcessorFeesService } from '../src/payments/processor-fees.service';
import { PAYOUT_PROVIDER_CODE } from '../src/seller/payout-provider';
import { toCsv } from '../../frontend/src/lib/csv';

const port = process.env.MARKETPLACE_TEST_PG_PORT;
// The days of the history are those of the accounting time zone.
const zone: any = { get: async () => ({ timeZone: 'America/New_York' }) };
const withPostgres = port ? describe : describe.skip;
const sql = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
const migration = (name: string) => sql(`../../supabase/migrations/${name}.sql`);

withPostgres('marketplace regressions in PostgreSQL', () => {
  const client = new Client({ host: '127.0.0.1', port: Number(port), user: 'nexovax_test', database: 'nexovax_test' });
  const db: DbService = Object.assign(Object.create(DbService.prototype), { pool: client });

  beforeAll(async () => { await client.connect(); });
  beforeEach(async () => {
    await client.query('begin');
    await client.query(sql('fixtures/marketplace-postgres.sql'));
  });
  afterEach(async () => { await client.query('rollback'); });
  afterAll(async () => { await client.end(); });

  describe('first manual withdrawal', () => {
    const backfill = migration('20261212010000_nexovax_payout_provider_live');
    const firstMethod = migration('20261213010000_nexovax_first_manual_payout');
    beforeEach(async () => {
      await client.query(`insert into public.payment_provider_configurations values ('STRIPE','LIVE','ACTIVE');
        insert into public.platform_payment_provider_accounts values ('STRIPE','LIVE','ACTIVE',true)`);
      await client.query(`insert into public.payout_provider_configurations
        (provider_code, environment, version, execution_mode, settlement_ledger_account_code, status, public_configuration,
         webhook_confirmation_required, supports_idempotency)
        values ($1, 'TEST', 1, 'MANUAL_EXTERNAL', 'BANK_CASH', 'ACTIVE', '{"testOnly":true}', false, true)`, [PAYOUT_PROVIDER_CODE]);
    });

    it('does not activate payouts on a TEST-only installation or when LIVE charging is disabled', async () => {
      await client.query('update public.platform_payment_provider_accounts set charges_enabled = false');
      expect((await client.query(firstMethod)).rowCount).toBe(0);
      await client.query(`update public.platform_payment_provider_accounts set environment = 'TEST', charges_enabled = true;
        update public.payment_provider_configurations set environment = 'TEST'`);
      expect((await client.query(firstMethod)).rowCount).toBe(0);
    });

    it('supports the first LIVE account added after migrations and remains idempotent', async () => {
      expect((await client.query(backfill)).rowCount).toBe(0);
      expect((await client.query(firstMethod)).rowCount).toBe(1);
      await client.query(`insert into public.seller_payout_accounts (provider_code, environment, status) values ($1,'LIVE','ACTIVE')`, [PAYOUT_PROVIDER_CODE]);
      expect((await client.query(firstMethod)).rowCount).toBe(0);
      const result = await client.query(`select c.version, c.execution_mode, c.public_configuration
        from public.seller_payout_accounts a join public.payout_provider_configurations c using (provider_code, environment)
        where c.status = 'ACTIVE' and (c.starts_at is null or c.starts_at <= now()) and (c.ends_at is null or c.ends_at > now())`);
      expect(result.rows).toEqual([{ version: 1, execution_mode: 'MANUAL_EXTERNAL', public_configuration: {} }]);
    });

    it.each(['ACTIVE', 'DISABLED'])('preserves an existing %s LIVE version', async (status) => {
      await client.query(`insert into public.payout_provider_configurations (provider_code, environment, version, status)
        values ($1, 'LIVE', 3, $2)`, [PAYOUT_PROVIDER_CODE, status]);
      expect((await client.query(firstMethod)).rowCount).toBe(0);
      expect((await client.query("select version, status from public.payout_provider_configurations where environment = 'LIVE'")).rows)
        .toEqual([{ version: 3, status }]);
    });

    it('leaves the previous migration in charge when a LIVE account already exists', async () => {
      await client.query(`insert into public.seller_payout_accounts (provider_code, environment, status) values ($1,'LIVE','ACTIVE')`, [PAYOUT_PROVIDER_CODE]);
      expect((await client.query(backfill)).rowCount).toBe(1);
      expect((await client.query(firstMethod)).rowCount).toBe(0);
      expect((await client.query("select count(*)::int as n from public.payout_provider_configurations where environment = 'LIVE'")).rows[0].n).toBe(1);
    });

    it('leaves an expired source and unrelated providers alone', async () => {
      await client.query(`update public.payout_provider_configurations set ends_at = now() - interval '1 day';
        insert into public.payout_provider_configurations (provider_code, environment, version, status, execution_mode, settlement_ledger_account_code)
        values ('OTHER', 'TEST', 1, 'ACTIVE', 'MANUAL_EXTERNAL', 'BANK_CASH')`);
      expect((await client.query(firstMethod)).rowCount).toBe(0);
    });
  });

  it('restricts Realtime broadcast subscriptions to the signed-in, active inbox owner after the schema move', async () => {
    await client.query(`
      create schema auth;
      create schema rd_authz;
      create schema realtime;
      create function auth.uid() returns uuid language sql stable as $$select current_setting('test.uid')::uuid$$;
      create function auth.jwt() returns jsonb language sql stable as $$select current_setting('test.jwt')::jsonb$$;
      create function realtime.topic() returns text language sql stable as $$select current_setting('test.topic')$$;
      create table realtime.messages (extension text);
      insert into realtime.messages values ('broadcast'), ('presence');
      alter table realtime.messages enable row level security;
      grant usage on schema realtime, rd_authz to authenticated;
      grant select on realtime.messages to authenticated;
    `);
    await client.query(migration('20261122160000_nexovax_realtime_inbox_suspension'));
    await client.query(migration('20261211221952_nexovax_inbox_user_private_schema'));
    const first = randomUUID(), second = randomUUID(), suspended = randomUUID();
    await client.query("insert into public.users (id, status) values ($1,'ACTIVE'),($2,'ACTIVE'),($3,'SUSPENDED')", [first, second, suspended]);
    expect((await client.query("select to_regprocedure('public.nx_current_inbox_user()') as old")).rows[0].old).toBeNull();
    await client.query('set local role authenticated');
    async function allowed(user: string, owner: string, anonymous = false) {
      await client.query(`select set_config('test.uid',$1,true), set_config('test.topic',$2,true), set_config('test.jwt',$3,true)`,
        [user, `user:${owner}`, JSON.stringify({ is_anonymous: anonymous })]);
      return (await client.query('select extension from realtime.messages')).rows;
    }
    for (const [owner, other] of [[first, second], [second, first]]) {
      expect(await allowed(owner, owner)).toEqual([{ extension: 'broadcast' }]);
      expect(await allowed(other, owner)).toEqual([]);
    }
    expect(await allowed(first, first, true)).toEqual([]);
    expect(await allowed(suspended, suspended)).toEqual([]);
  });

  it('advances past a full Stripe batch of unsettled charges and currency mismatches', async () => {
    await client.query(migration('20261207060000_nexovax_processor_fee_sync'));
    await client.query(`with p as (
      insert into public.payments (id, paid_at, currency_code)
      select gen_random_uuid(), now() - n * interval '1 minute', 'USD' from generate_series(1,26) n returning id, paid_at
    ) insert into public.payment_charges (payment_id, provider_code, environment, external_charge_id)
      select id, 'STRIPE', 'TEST', 'ch_' || row_number() over (order by paid_at) from p`);
    const retrieve = jest.fn(async (id: string) => ({
      balance_transaction: id === 'ch_1' ? { id: 'txn_1', amount: 1000, fee: 30, net: 970, currency: 'eur' } : null,
    }));
    const stripe = { enabled: true, environment: 'TEST', api: { charges: { retrieve } } };
    const settings = { get: async () => ({ processorFeeBatchSize: 25, processorFeeRetryMinutes: 60, processorFeeMaxAttempts: 12 }) };
    const fees = new ProcessorFeesService(db, stripe as any, { enabled: false } as any, settings as any, { enabled: false } as any);
    expect(await fees.syncPending()).toEqual({ waiting: 24, review: 1, failed: 0, recorded: 0 });
    retrieve.mockClear();
    expect(await fees.syncPending()).toEqual({ waiting: 1, review: 0, failed: 0, recorded: 0 });
    expect(retrieve.mock.calls.map(([id]) => id)).toEqual(['ch_26']);
    expect(await fees.syncPending()).toEqual({ waiting: 0, review: 0, failed: 0, recorded: 0 });
  });

  it('matches the paid seller withdrawal to its bank reference, excluding tests and reversals from totals', async () => {
    await client.query(`with payouts as (
      insert into public.payouts (id, status, requested_amount, currency_code, public_number, paid_at)
      values (gen_random_uuid(),'PAID',15.45,'USD',1,now()), (gen_random_uuid(),'REVERSED',5,'USD',2,now()),
             (gen_random_uuid(),'PAID',10,'USD',3,now()) returning id, public_number
    ) insert into public.payout_attempts (payout_id, environment, provider_evidence, external_transfer_id)
      select id, case when public_number = 3 then 'TEST' else 'LIVE' end, '{"method":"MANUAL_BANK_TRANSFER"}', 'BANK-' || public_number from payouts`);
    const paid = await new PaidHistoryService(db, zone).list({ type: 'SELLER_PAYOUT' });
    expect(paid.rows).toHaveLength(2);
    expect(paid.totals).toEqual([{ currency: 'USD', amount: '15.45' }]);
    const refs = await new BankReferencesService(db, zone).list({ q: 'BANK-1' });
    expect(refs.rows).toHaveLength(1);
    expect(refs.rows[0]).toMatchObject({ document: 'PO-1', reference: 'BANK-1', amount: '15.45', currency: 'USD' });
    // Every reference is listed; what adds to the totals is the same as in the history of payments.
    const all = await new BankReferencesService(db, zone).list({ type: 'SELLER_PAYOUT' });
    expect(all.rows.map(row => [row.reference, Number(row.countedAmount)]).sort()).toEqual([['BANK-1', 15.45], ['BANK-2', 0], ['BANK-3', 0]]);
    expect(paid.rows.find(row => row.status === 'PAID')).toMatchObject({ documentId: refs.rows[0].documentId, reference: 'BANK-1', amount: '15.45' });
  });

  it('a payment made at night belongs to that day of the accounting zone, not to the next one', async () => {
    // 03:30 UTC of the 12th is still 22:30 of the 11th in New York.
    await client.query(`with p as (insert into public.payouts (id, status, requested_amount, currency_code, public_number, paid_at)
        values (gen_random_uuid(),'PAID',9,'USD',7,'2026-12-12T03:30:00Z') returning id)
      insert into public.payout_attempts (payout_id, environment, provider_evidence, external_transfer_id) select id, 'LIVE', '{"method":"MANUAL_BANK_TRANSFER"}', 'NOCHE' from p`);
    for (const service of [new PaidHistoryService(db, zone), new BankReferencesService(db, zone)]) {
      const day = async (d: string) => (await service.list({ type: 'SELLER_PAYOUT', from: d, to: d })).rows.length;
      expect([await day('2026-12-10'), await day('2026-12-11'), await day('2026-12-12')]).toEqual([0, 1, 0]);
      // A day that does not exist is no filter, not an error.
      expect(await day('2026-02-31')).toBe(1);
    }
  });

  it('counts a payout batch only for what was really paid', async () => {
    await client.query(`create table public.nx_payout_batches (id uuid primary key default gen_random_uuid(), number text, status text, total_amount numeric(18,2), currency_code text,
        bank_reference text, created_at timestamptz default now(), sent_at timestamptz, completed_at timestamptz, sent_by uuid, completed_by uuid);
      create table public.nx_payout_batch_items (batch_id uuid, payout_id uuid, amount numeric(18,2), status text)`);
    await client.query(`with p as (insert into public.payouts (id, status, requested_amount, currency_code, public_number) values
        (gen_random_uuid(),'PAID',10,'USD',1), (gen_random_uuid(),'REVERSED',20,'USD',2), (gen_random_uuid(),'FAILED',30,'USD',3), (gen_random_uuid(),'PAID',40,'USD',4), (gen_random_uuid(),'PROCESSING',50,'USD',5)
        returning id, public_number, requested_amount),
      t as (insert into public.payout_attempts (payout_id, environment) select id, case when public_number = 4 then 'TEST' else 'LIVE' end from p),
      b as (insert into public.nx_payout_batches (number, status, total_amount, currency_code, bank_reference) values ('L-1','COMPLETED',100,'USD','LOTE-1'), ('L-2','SENT',50,'USD','LOTE-2') returning id, number)
      insert into public.nx_payout_batch_items select b.id, p.id, p.requested_amount, case p.public_number when 3 then 'FAILED' when 5 then 'INCLUDED' else 'PAID' end
        from p join b on b.number = case when p.public_number = 5 then 'L-2' else 'L-1' end`);
    const refs = await new BankReferencesService(db, zone).list({ type: 'PAYOUT_BATCH' });
    expect(refs.rows.map(row => [row.reference, Number(row.amount), Number(row.countedAmount)]).sort()).toEqual([['LOTE-1', 100, 10], ['LOTE-2', 50, 0]]);
  });

  it('archives a category whose subcategories are all archived, and still protects the others', async () => {
    await client.query(`create table public.categories (id uuid primary key, parent_id uuid, name text, status text, archived_at timestamptz);
      create table public.products (id uuid primary key, category_id uuid, status text)`);
    const [parent, child, busy, busyChild] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await client.query(`insert into public.categories values ($1,null,'Ropa','ACTIVE'), ($2,$1,'Gorras','ARCHIVED'), ($3,null,'Hogar','ACTIVE'), ($4,$3,'Cocina','INACTIVE')`, [parent, child, busy, busyChild]);
    const admin: AdminService = Object.assign(Object.create(AdminService.prototype), { db });
    await admin.archiveCategory(parent);
    expect((await client.query('select status from public.categories where id = $1', [parent])).rows).toEqual([{ status: 'ARCHIVED' }]);
    await expect(admin.archiveCategory(busy)).rejects.toMatchObject({ code: 'CATEGORY_HAS_CHILDREN' });
    await client.query(`insert into public.products values ($1,$2,'ACTIVE')`, [randomUUID(), busyChild]);
    await expect(admin.archiveCategory(busy)).rejects.toMatchObject({ code: 'CATEGORY_IN_USE' });
  });

  /** Tables of the ledger the monthly close reads, and its migration. */
  const ledger = async () => {
    await client.query(`alter table public.ledger_batches add column order_id uuid, add column payment_id uuid, add column created_at timestamptz default now();
      alter table public.orders add column placed_at timestamptz;
      alter table public.payouts add column reserve_ledger_batch_id uuid, add column settlement_ledger_batch_id uuid,
        add column release_ledger_batch_id uuid, add column reversal_ledger_batch_id uuid;
      alter table public.payments add column created_at timestamptz default now();
      create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
      create table public.ledger_account_definitions (code text primary key, account_class text, normal_side text, description text);
      create table public.ledger_accounts (id uuid primary key, definition_code text, currency_code text);
      create table public.ledger_entries (batch_id uuid, account_id uuid, side text, amount numeric(18,2));`);
    await client.query(migration('20261210090000_nexovax_accounting_periods'));
  };

  it('an earlier month with only test orders neither shows as pending nor blocks the close', async () => {
    await ledger();
    const [test, real] = [randomUUID(), randomUUID()];
    await client.query(`insert into public.payments (id, order_id, environment) values (gen_random_uuid(),$1,'TEST'), (gen_random_uuid(),$2,'LIVE')`, [test, real]);
    await client.query(`insert into public.ledger_batches (id, order_id, status, posted_at, currency_code, debit_total) values
      (gen_random_uuid(),$1,'POSTED','2026-01-10T12:00Z','USD',5), (gen_random_uuid(),$2,'POSTED','2026-02-10T12:00Z','USD',7)`, [test, real]);
    const settings: any = { get: async () => ({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 0 }) };
    const svc = new AccountingPeriodsService(db, settings);
    const before = config.paymentEnvironment;
    (config as any).paymentEnvironment = 'LIVE';
    try {
      expect((await svc.months()).items.map((m: any) => m.month)).not.toContain('2026-01');
      expect((await svc.months()).nextToClose).toBe('2026-02');
      expect((await svc.trialBalance('2026-02')).checks).toMatchObject({ earlierOpen: [], canClose: true });
      // A month with real movements still has to be closed first.
      expect((await svc.trialBalance('2026-03')).checks).toMatchObject({ earlierOpen: ['2026-02'], canClose: false });
    } finally {
      (config as any).paymentEnvironment = before;
    }
  });

  it('reads the copy of a closed month as it was saved, and gives no figures when the row has none', async () => {
    await ledger();
    const [cash, sales, batch] = [randomUUID(), randomUUID(), randomUUID()];
    await client.query(`insert into public.ledger_account_definitions values ('BANK_CASH','ASSET','DEBIT',null), ('PLATFORM_COMMISSION_REVENUE','REVENUE','CREDIT',null)`);
    await client.query(`insert into public.ledger_accounts values ($1,'BANK_CASH','USD'), ($2,'PLATFORM_COMMISSION_REVENUE','USD')`, [cash, sales]);
    await client.query(`insert into public.ledger_batches (id, status, posted_at, currency_code, debit_total) values ($1,'POSTED','2026-02-10T12:00Z','USD',7)`, [batch]);
    await client.query(`insert into public.ledger_entries values ($1,$2,'DEBIT',7), ($1,$3,'CREDIT',7)`, [batch, cash, sales]);
    const settings: any = { get: async () => ({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 0 }) };
    const svc = new AccountingPeriodsService(db, settings);
    const open = await svc.trialBalance('2026-02');
    expect(open).toMatchObject({ status: 'OPEN', source: 'LIVE', currencies: [{ debits: '7.00', credits: '7.00', balanced: true }] });

    const copy = { rows: open.rows, currencies: open.currencies, computedAt: '2026-03-06T12:00:00.000Z', comparisonCriteria: { version: 1, excludeTestOrdersEffective: false } };
    await client.query(`insert into public.nx_accounting_periods (period_month, time_zone, starts_at, ends_at, status, closed_at, snapshot)
      values ('2026-02-01','America/New_York',$1,$2,'CLOSED',now(),$3::jsonb)`, [open.from, open.to, JSON.stringify(copy)]);
    await client.query('update public.ledger_entries set amount = 9');
    const saved = await svc.trialBalance('2026-02');
    expect(saved).toMatchObject({ source: 'SNAPSHOT', computedAt: copy.computedAt, rows: copy.rows, currencies: copy.currencies });
    expect(saved.differences.map((d) => [d.code, d.snapshot, d.live])).toEqual([['BANK_CASH', '7.00', '9.00'], ['PLATFORM_COMMISSION_REVENUE', '-7.00', '-9.00']]);

    // Both ways a jsonb column can be empty.
    for (const empty of ['null', "'null'::jsonb"]) {
      await client.query(`update public.nx_accounting_periods set snapshot = ${empty}`);
      expect(await svc.trialBalance('2026-02')).toMatchObject({ status: 'CLOSED', source: 'MISSING', rows: [], currencies: [], computedAt: null, differences: [] });
    }
  });

  it('keeps different affiliate payments separate even if they share a reference and timestamp', async () => {
    const owner = randomUUID(), first = randomUUID(), second = randomUUID();
    await client.query(`with reservations as (
      insert into public.referral_user_settlement_reservations (id,owner_user_id,amount,currency_code)
      values (gen_random_uuid(),$1,10.10,'USD'), (gen_random_uuid(),$1,4.15,'USD'), (gen_random_uuid(),$1,7.20,'USD')
      returning id, amount
    ) insert into public.referral_user_settlement_results (reservation_id,paid_at,correlation_id,approval_reference,result)
      select id,now(),case when amount = 7.20 then $2::uuid else $3::uuid end,'REF-1','SETTLED' from reservations`,
      [owner, second, first]);
    const paid = await new PaidHistoryService(db, zone).list({ type: 'AFFILIATE_PAYOUT' });
    const refs = await new BankReferencesService(db, zone).list({ type: 'AFFILIATE_PAYOUT' });
    const csv = (rows: { reference: string | null; amount: string; currency: string }[]) =>
      toCsv(rows.map(row => [row.reference, row.amount, row.currency]).sort());
    expect(paid.totals).toEqual([{ currency: 'USD', amount: '21.45' }]);
    expect(paid.rows.map(row => row.amount).sort()).toEqual(['14.25', '7.20']);
    expect(csv(refs.rows)).toEqual(csv(paid.rows));
  });

  it('preserves legacy reservations without a correlation ID and excludes unsettled amounts', async () => {
    await client.query(`with reservations as (
      insert into public.referral_user_settlement_reservations (id,owner_user_id,amount,currency_code)
      values (gen_random_uuid(),$1,1.10,'USD'), (gen_random_uuid(),$1,2.20,'USD'), (gen_random_uuid(),$1,3.30,'USD')
      returning id, amount
    ) insert into public.referral_user_settlement_results (reservation_id,paid_at,approval_reference,result)
      select id,now(),'LEGACY',case when amount = 3.30 then 'FAILED' else 'SETTLED' end from reservations`, [randomUUID()]);
    const paid = await new PaidHistoryService(db, zone).list({ q: 'LEGACY' });
    const refs = await new BankReferencesService(db, zone).list({ q: 'LEGACY' });
    expect(paid.rows.map(row => row.amount).sort()).toEqual(['1.10', '2.20']);
    expect(refs.rows.map(row => row.id).sort()).toEqual(paid.rows.map(row => row.id).sort());
  });
});
