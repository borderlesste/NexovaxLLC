// CI provides an empty PostgreSQL 17 database. Local runs must opt in with the
// loopback port of a disposable nexovax_test database and its PGPASSWORD.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { BankReferencesService } from '../src/admin/bank-references.service';
import { PaidHistoryService } from '../src/admin/paid-history.service';
import { DbService } from '../src/db/db.service';
import { ProcessorFeesService } from '../src/payments/processor-fees.service';
import { PAYOUT_PROVIDER_CODE } from '../src/seller/payout-provider';
import { toCsv } from '../../frontend/src/lib/csv';

const port = process.env.MARKETPLACE_TEST_PG_PORT;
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
    const fees = new ProcessorFeesService(db, stripe as any, { enabled: false } as any, settings as any);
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
    const paid = await new PaidHistoryService(db).list({ type: 'SELLER_PAYOUT' });
    expect(paid.rows).toHaveLength(2);
    expect(paid.totals).toEqual([{ currency: 'USD', amount: '15.45' }]);
    const refs = await new BankReferencesService(db).list({ q: 'BANK-1' });
    expect(refs.rows).toHaveLength(1);
    expect(refs.rows[0]).toMatchObject({ document: 'PO-1', reference: 'BANK-1', amount: '15.45', currency: 'USD' });
    expect(paid.rows.find(row => row.status === 'PAID')).toMatchObject({ documentId: refs.rows[0].documentId, reference: 'BANK-1', amount: '15.45' });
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
    const paid = await new PaidHistoryService(db).list({ type: 'AFFILIATE_PAYOUT' });
    const refs = await new BankReferencesService(db).list({ type: 'AFFILIATE_PAYOUT' });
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
    const paid = await new PaidHistoryService(db).list({ q: 'LEGACY' });
    const refs = await new BankReferencesService(db).list({ q: 'LEGACY' });
    expect(paid.rows.map(row => row.amount).sort()).toEqual(['1.10', '2.20']);
    expect(refs.rows.map(row => row.id).sort()).toEqual(paid.rows.map(row => row.id).sort());
  });
});
