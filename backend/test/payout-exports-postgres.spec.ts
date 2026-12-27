// Real PostgreSQL, several connections: the races of the batch payout files audit (2026-12-14).
// CI provides an empty PostgreSQL database; local runs opt in with MARKETPLACE_TEST_PG_PORT (see
// marketplace-postgres.spec.ts). This suite works in its own throwaway database so it can commit.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client, Pool } from 'pg';
import { config } from '../src/config';
import { encrypt } from '../src/common/crypto';
import { DbService } from '../src/db/db.service';
import { PayoutBatchesService } from '../src/admin/payout-batches.service';
import { DEFAULT_PAYOUT_BATCHES, normalizePayoutBatches } from '../src/admin/payout-batch-settings';

const port = process.env.MARKETPLACE_TEST_PG_PORT;
const withPostgres = port ? describe : describe.skip;
const migration = (name: string) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}.sql`), 'utf8');
const conn = { host: '127.0.0.1', port: Number(port), user: 'nexovax_test' };

const ROLES = ['anon', 'authenticated', 'nexovax_api_runtime'];
const roleOf = (r: string) => `${r}_t${process.pid}`;
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => roleOf(r));

const FIXTURE = `
create role anon; create role authenticated; create role nexovax_api_runtime;
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
create table public.sellers (id uuid primary key, slug text);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.seller_payout_accounts (
  id uuid primary key, method_code text, country_code text, destination_details_ciphertext bytea, external_destination_id text, metadata jsonb,
  status text, verification_status text, display_label text, display_last4 text);
create table public.payouts (
  id uuid primary key, seller_id uuid, seller_payout_account_id uuid, status text, public_number bigint, requested_amount numeric(18,2),
  currency_code text, requested_at timestamptz default now());
create table public.seller_orders (id uuid primary key default gen_random_uuid(), seller_id uuid, order_id uuid, dispute_status text default 'NONE');
create table public.nx_payment_incidents (order_id uuid, status text);
create table public.payout_attempts (id uuid primary key default gen_random_uuid(), payout_id uuid, idempotency_key text unique, created_at timestamptz default now());
-- Stand-ins for the ledger functions: a payout goes PROCESSING once per idempotency key.
create function public.begin_payout_processing(p uuid, k text, corr uuid, at timestamptz) returns uuid language plpgsql as $$
declare a uuid;
begin
  if (select status from public.payouts where id = p) <> 'APPROVED' then raise exception 'payout not approved'; end if;
  insert into public.payout_attempts (payout_id, idempotency_key) values (p, k) returning id into a;
  update public.payouts set status = 'PROCESSING' where id = p;
  return a;
end $$;
create function public.record_payout_provider_submission(a uuid, k text, ext text, ev jsonb, at timestamptz) returns void language sql as $$ select $$;
create function public.confirm_payout_paid(p uuid, a uuid, x text, amt numeric, fee numeric, net numeric, actor uuid, corr uuid, at timestamptz) returns void language sql as $$ update public.payouts set status = 'PAID' where id = p $$;
create function public.fail_payout_processing(p uuid, a uuid, code text, detail text, at timestamptz) returns void language sql as $$ update public.payouts set status = 'FAILED' where id = p $$;
create function public.cancel_payout(p uuid, actor uuid, reason text, corr uuid, at timestamptz) returns void language sql as $$ update public.payouts set status = 'CANCELLED' where id = p $$;
create function public.record_audit_event(variadic x text[]) returns void language sql as $$ select $$;
`;

withPostgres('batch payout files in PostgreSQL (several connections)', () => {
  const dbName = `nx_payout_exports_${process.pid}_${Date.now()}`;
  let admin: Client;
  let pool: Pool;
  let svc: PayoutBatchesService;
  const cfg = normalizePayoutBatches({
    ...DEFAULT_PAYOUT_BATCHES,
    files: {
      countryFormats: [{ country: 'US', format: 'NACHA' }], otherCountries: 'NONE',
      nacha: { immediateDestination: '021000021', immediateDestinationName: 'BANK', immediateOrigin: '1123456789', immediateOriginName: 'NEXOVAX', companyName: 'NEXOVAX', companyId: '1123456789' },
    },
  });
  const A2: any = { id: randomUUID(), roles: ['ADMIN'], aal: 'aal2' };

  beforeAll(async () => {
    (config as any).dataEncryptionKey = randomBytes(32).toString('base64');
    admin = new Client({ ...conn, database: 'nexovax_test' });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    pool = new Pool({ ...conn, database: dbName, max: 8 });
    const c = await pool.connect();
    try {
      // Roles are cluster-wide and other suites create them in their own transactions: use names of this run only.
      for (const r of ROLES) await c.query(`create role ${roleOf(r)}`);
      await c.query(withRoles(FIXTURE.replace(/create role [a-z_]+;/g, '')));
      await c.query(withRoles(migration('20261210130000_nexovax_payout_batches')));
      await c.query(withRoles(migration('20261214010000_nexovax_payout_batch_exports')));
      // The real guard that refuses to move payouts of a store with an open dispute.
      const guard = migration('20261127170000_nexovax_security_findings').match(/create or replace function public\.nx_payout_incident_guard\(\)[\s\S]*?execute function public\.nx_payout_incident_guard\(\);/);
      await c.query(guard![0]);
    } finally {
      c.release();
    }
    const db: DbService = Object.assign(Object.create(DbService.prototype), { pool, logger: { warn() {}, error() {} } });
    svc = new PayoutBatchesService(db, { get: async () => cfg } as any, { fire() {}, payoutUpdated() {} } as any);
    (svc as any).logger = { log() {}, warn() {}, error() {} };
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`drop database if exists ${dbName}`);
    for (const r of ROLES) await admin?.query(`drop role if exists ${roleOf(r)}`);
    await admin?.end();
  });

  let n = 0;
  /** A batch with `count` approved US payouts ready to be issued. */
  async function batch(count = 2) {
    const id = randomUUID();
    const number = `NXP-2026-${String(++n).padStart(4, '0')}`;
    await pool.query(`insert into public.nx_payout_batches (id, number, currency_code, method_code, payout_count, total_amount) values ($1,$2,'USD','BANK_ACCOUNT',$3,$4)`, [id, number, count, count * 10]);
    const payouts: string[] = [];
    for (let i = 0; i < count; i++) {
      const seller = randomUUID();
      const account = randomUUID();
      const payout = randomUUID();
      await pool.query(`insert into public.sellers values ($1, $2)`, [seller, `s-${payout.slice(0, 6)}`]);
      await pool.query(`insert into public.seller_payout_accounts values ($1,'BANK_ACCOUNT','US',$2,null,'{}'::jsonb,'ACTIVE','VERIFIED','Banco','6789')`, [
        account, encrypt(JSON.stringify({ holder_name: 'Ana Diaz', account_number: '000123456789', routing_or_swift: '021000021' })),
      ]);
      await pool.query(`insert into public.payouts (id, seller_id, seller_payout_account_id, status, public_number, requested_amount, currency_code) values ($1,$2,$3,'APPROVED',$4,10,'USD')`, [
        payout, seller, account, 10000 + n * 10 + i,
      ]);
      await pool.query(`insert into public.nx_payout_batch_items (batch_id, payout_id, seller_id, amount) values ($1,$2,$3,10)`, [id, payout, seller]);
      payouts.push(payout);
    }
    return { id, number, payouts };
  }
  const settle = (ps: Promise<unknown>[]) => Promise.allSettled(ps);
  const codes = (r: PromiseSettledResult<unknown>[]) => r.map((x) => (x.status === 'fulfilled' ? 'OK' : (x.reason as any)?.code ?? String(x.reason)));

  it('issuing and cancelling at the same time: never a cancelled batch whose files are out', async () => {
    for (let round = 0; round < 4; round++) {
      const b = await batch();
      // Hold the batch row so both requests are waiting on it, then let them race.
      const hold = await pool.connect();
      await hold.query('begin');
      await hold.query(`select 1 from public.nx_payout_batches where id = $1 for update`, [b.id]);
      const race = round % 2 ? [svc.cancel(A2, b.id, 'cancelado en la prueba'), svc.file(A2, b.id)] : [svc.file(A2, b.id), svc.cancel(A2, b.id, 'cancelado en la prueba')];
      await new Promise((r) => setTimeout(r, 150));
      await hold.query('commit');
      hold.release();
      const out = codes(await settle(race));
      expect(out.filter((x) => x === 'OK')).toHaveLength(1);
      const st = (await pool.query(`select status from public.nx_payout_batches where id = $1`, [b.id])).rows[0].status;
      const live = (await pool.query(`select count(*)::int as n from public.nx_payout_batch_exports where batch_id = $1 and status in ('ACTIVE','SUBMITTED')`, [b.id])).rows[0].n;
      if (st === 'CANCELLED') {
        expect(live).toBe(0);
        expect(out).toContain('BATCH_CLOSED');
      } else {
        expect(live).toBe(1);
        expect(out).toContain('EXPORT_ACTIVE');
      }
    }
  });

  it('a dispute in one store never stops the others nor lets that store be paid', async () => {
    const statuses = async (ids: string[]) => Promise.all(ids.map(async (p) => (await pool.query(`select status from public.payouts where id = $1`, [p])).rows[0].status));
    const batchStatus = async (id: string) => (await pool.query(`select status from public.nx_payout_batches where id = $1`, [id])).rows[0].status;
    const b = await batch(3);
    const seller = (await pool.query(`select seller_id from public.payouts where id = $1`, [b.payouts[1]])).rows[0].seller_id;
    const ex = await svc.file(A2, b.id);
    await svc.markSent(A2, b.id, { exportId: ex.exportId });
    const order = randomUUID();
    await pool.query(`insert into public.seller_orders (seller_id, order_id) values ($1,$2)`, [seller, order]);
    await pool.query(`insert into public.nx_payment_incidents values ($1,'OPEN')`, [order]);
    const r: any = await svc.settle(A2, b.id, {});
    expect(await statuses(b.payouts)).toEqual(['PAID', 'PROCESSING', 'PAID']);
    expect(await batchStatus(b.id)).toBe('SENT');
    expect(r.items.filter((i: any) => i.disputed).map((i: any) => i.payoutId)).toEqual([b.payouts[1]]);
    expect(await svc.activeBatchOf(b.payouts[1])).toBe(b.number);
    await expect(svc.settle(A2, b.id, {})).rejects.toMatchObject({ code: 'BATCH_STORE_DISPUTE' });
    await pool.query(`update public.nx_payment_incidents set status = 'RESOLVED' where order_id = $1`, [order]);
    await svc.settle(A2, b.id, {});
    expect(await statuses(b.payouts)).toEqual(['PAID', 'PAID', 'PAID']);
    expect(await batchStatus(b.id)).toBe('COMPLETED');

    // Before the files are issued, the disputed store has to be taken out; after, marking as sent names it.
    const c = await batch(2);
    const other = (await pool.query(`select seller_id from public.payouts where id = $1`, [c.payouts[0]])).rows[0].seller_id;
    const issued = await batch(1);
    const files = await svc.file(A2, issued.id);
    const last = (await pool.query(`select seller_id from public.payouts where id = $1`, [issued.payouts[0]])).rows[0].seller_id;
    await pool.query(`insert into public.seller_orders (seller_id, dispute_status) values ($1,'UNDER_REVIEW'), ($2,'OPEN')`, [other, last]);
    await expect(svc.file(A2, c.id)).rejects.toMatchObject({ code: 'BATCH_HAS_EXCLUDED' });
    await expect(svc.markSent(A2, issued.id, { exportId: files.exportId })).rejects.toMatchObject({ code: 'BATCH_STORE_DISPUTE' });
    expect(await statuses([...c.payouts, ...issued.payouts])).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);
  });

  it('two downloads at the same time issue one export and give the same bytes', async () => {
    const b = await batch();
    const [x, y] = await Promise.all([svc.file(A2, b.id), svc.file(A2, b.id)]);
    expect(x.exportId).toBe(y.exportId);
    expect(x.files[0].content).toBe(y.files[0].content);
    const n = (await pool.query(`select count(*)::int as n from public.nx_payout_batch_exports where batch_id = $1`, [b.id])).rows[0].n;
    expect(n).toBe(1);
  });

  it('NACHA file ids handed out at the same time are all different', async () => {
    const bs = await Promise.all(Array.from({ length: 6 }, () => batch(1)));
    const out = await Promise.all(bs.map((b) => svc.file(A2, b.id)));
    const ids = out.map((o) => o.files[0].bankFileId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('marking the same files as sent twice at once starts each payout once', async () => {
    const b = await batch(3);
    const ex = await svc.file(A2, b.id);
    const out = codes(await settle([svc.markSent(A2, b.id, { exportId: ex.exportId }), svc.markSent(A2, b.id, { exportId: ex.exportId })]));
    expect(out.filter((x) => x === 'OK')).toHaveLength(1);
    const attempts = (await pool.query(`select count(*)::int as n from public.payout_attempts where payout_id = any($1::uuid[])`, [b.payouts])).rows[0].n;
    expect(attempts).toBe(3);
    expect((await pool.query(`select status from public.nx_payout_batches where id = $1`, [b.id])).rows[0].status).toBe('SENT');
  });

  it('removing a payout while its file is out is refused, and issued bytes cannot be changed', async () => {
    const b = await batch();
    const ex = await svc.file(A2, b.id);
    await expect(svc.removeItem(A2, b.id, b.payouts[1])).rejects.toMatchObject({ code: 'EXPORT_ACTIVE' });
    await expect(pool.query(`update public.nx_payout_batch_export_files set content_sha256 = 'x' where id = $1`, [ex.files[0].id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`insert into public.nx_payout_batch_exports (batch_id, revision, currency_code, method_code, payout_count, total_amount, settings_sha256, generator_version, created_by)
      values ($1, 9, 'USD', 'BANK_ACCOUNT', 1, 1, 'x', 'x', $2)`, [b.id, A2.id])).rejects.toThrow(/one_live/);
  });
});
