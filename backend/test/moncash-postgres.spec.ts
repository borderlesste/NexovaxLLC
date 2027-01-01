// Real PostgreSQL: migration 20261225070000 and what the API keeps of every MonCash payment (questions to MonCash,
// late money, returns). Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI).
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/audit', () => ({ recordAudit: jest.fn(async () => undefined) }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { moncashRefund } from '../src/payments/manual-refund';
import { DEFAULT_MONCASH } from '../src/payments/moncash-settings';
import { MoncashPaymentsService } from '../src/payments/moncash-payments.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_mc${process.pid}`);
const MIGRATION = withRoles(readFileSync(resolve(__dirname, '../../supabase/migrations/20261225070000_nexovax_moncash.sql'), 'utf8'));
const refundFunction = (providers: string) => `create or replace function public.execute_referral_refund(a uuid, b uuid, c uuid, d text, e text, f uuid) returns text language sql as $f$
  select CASE WHEN pr.provider_code IN (${providers}) THEN 'PROCESSOR_CLEARING' END from (select d as provider_code) pr $f$`;

withPostgres('MonCash in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres, pool: Pool, db: DbService, svc: MoncashPaymentsService;
  const ADMIN = randomUUID(), notices: { user: string; type: string; key: string }[] = [];
  const answers = new Map<string, any>();
  const provider: any = {
    enabled: true, configured: true, environment: 'LIVE',
    createPayment: async () => ({ token: 'tok', until: new Date(Date.now() + 600_000) }), payUrl: (t: string) => `https://pay/${t}`,
    paymentOf: async (r: string) => { const a = answers.get(r); if (a instanceof Error) throw a; return a ?? null; },
    transaction: async (id: string) => [...answers.values()].find((a) => a?.transactionId === id) ?? null,
  };
  const one = async (sql: string, a: unknown[] = []) => (await pool.query(sql, a)).rows[0];
  const code = (c: string) => expect.objectContaining({ code: c });

  async function buyer() {
    const id = randomUUID();
    await pool.query(`insert into public.users values ($1, $2)`, [id, `${id}@example.com`]);
    return id;
  }
  async function payment(o: { user?: string; amount?: string; status?: string; minutesAgo?: number } = {}) {
    const user = o.user ?? (await buyer()), id = randomUUID();
    await pool.query(`insert into public.payments (id, customer_id, checkout_session_id, status) values ($1,$2,$3,$4)`, [id, user, randomUUID(), o.status ?? 'REQUIRES_ACTION']);
    const reference = await svc.start(null!, { paymentId: id, amount: o.amount ?? '42.00', currency: 'USD', charge: { amountHtg: 5512, rate: '131.23', rateAt: new Date() }, reference: '000123' });
    if (o.minutesAgo) await pool.query(`update public.nx_moncash_payments set created_at = now() - make_interval(mins => $2), next_check_at = now() where payment_id = $1`, [id, o.minutesAgo]);
    return { id, user, reference };
  }
  const paid = (reference: string, amount = '5512.00') => { const t = { reference, transactionId: `T${reference}`, amount, payer: '50937123456', message: 'successful' }; answers.set(reference, t); return t; };
  const state = (id: string) => one(`select status, next_check_at, last_error, pay_token, transaction_id from public.nx_moncash_payments where payment_id = $1`, [id]);

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 10 });
    pool.on('error', () => undefined);
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    await pool.query(`
      create table public.users (id uuid primary key, email text);
      create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
      create table public.user_profiles (user_id uuid, display_name text);
      create table public.roles (id uuid, code text);
      create table public.user_roles (user_id uuid, role_id uuid, revoked_at timestamptz);
      create table public.orders (id uuid primary key, public_number bigint);
      create table public.payments (id uuid primary key, customer_id uuid, checkout_session_id uuid, order_id uuid, status text, provider_code text default 'MONCASH', environment text default 'LIVE', refunded_amount numeric default 0, created_at timestamptz default now());
      create table public.platform_payment_provider_accounts (provider_code text, environment text, external_account_id text, status text, charges_enabled boolean, payouts_enabled boolean, capabilities jsonb, metadata jsonb, connected_at timestamptz);
      create table public.payment_provider_configurations (provider_code text, environment text, name text, status text, version int, activated_at timestamptz, capture_method text, charge_strategy text, transfer_timing text, public_configuration jsonb, webhook_signature_required boolean, allowed_payment_method_types jsonb);
      create table public.nx_affiliate_payout_profiles (user_id uuid, method text constraint nx_affiliate_payout_profiles_method_check check (method in ('PAYPAL','BANK')), paypal_email text, bank jsonb not null default '{}', constraint chk_nx_affiliate_payout_method check (method = 'PAYPAL' or bank <> '{}'))`);
    await pool.query(refundFunction(`'STRIPE'`));
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const fx: any = { current: async () => ({ base: 'USD', rates: [{ code: 'HTG', rate: '131.23', effectiveRate: '131.23', rateAt: null, provider: 'X' }] }) };
    const settings: any = { get: async (k: string) => (k === 'catalog.listing' ? { sellerStats: { adminListRows: 10 } } : { ...DEFAULT_MONCASH, enabled: true, feePercent: 3 }) };
    svc = new MoncashPaymentsService(db, settings, fx, provider, { notify: async (user: string, n: any) => void notices.push({ user, type: n.eventType, key: n.dedupeKey }) } as any);
    (svc as any).logger = { warn() {} };
    const role = randomUUID();
    await pool.query(`insert into public.users values ($1,'admin@example.com')`, [ADMIN]);
    await pool.query(`insert into public.roles values ($1,'ADMIN')`, [role]);
    await pool.query(`insert into public.user_roles values ($1,$2,null)`, [ADMIN, role]);
  });
  afterAll(async () => { await pool?.end(); await pg?.stop(); });

  it('stops on a refund function it does not know, changes the known one and can run again', async () => {
    // Before the migration MonCash does not exist for anybody.
    await expect(svc.active()).resolves.toBeNull();
    await expect(svc.list({})).rejects.toEqual(code('MIGRATION_REQUIRED'));
    await expect(pool.query(MIGRATION)).rejects.toThrow('FUNCTION_CHANGED');
    await pool.query(refundFunction(`'STRIPE','PAYPAL'`));
    await pool.query(MIGRATION);
    await pool.query(MIGRATION);
    const from = async (p: string) => (await one(`select public.execute_referral_refund(null,null,null,$1,null,null) as a`, [p])).a;
    expect([await from('MONCASH'), await from('PAYPAL'), await from('RD_SANDBOX')]).toEqual(['PROCESSOR_CLEARING', 'PROCESSOR_CLEARING', null]);
    for (const t of ['platform_payment_provider_accounts', 'payment_provider_configurations'])
      expect((await one(`select count(*)::int as n from public.${t} where provider_code = 'MONCASH'`)).n).toBe(2);
    // Without its definition Admin could not save the setting.
    expect(await one(`select is_active from public.system_setting_definitions where key = 'payments.moncash'`)).toEqual({ is_active: true });
    await pool.query(`insert into public.nx_affiliate_payout_profiles (user_id, method, bank) values (gen_random_uuid(), 'NATCASH', '{"account":"x"}')`);
    await expect(pool.query(`insert into public.nx_affiliate_payout_profiles (user_id, method) values (gen_random_uuid(), 'MONCASH')`)).rejects.toThrow('chk_nx_affiliate_payout_method');
    (svc as any).readyAt = 0;
    await expect(svc.active()).resolves.toMatchObject({ environment: 'LIVE', countries: ['HT'] });
  });

  it('keeps what was asked for and gives the address while it is valid', async () => {
    const p = await payment();
    expect(p.reference).toMatch(/^123\d{6}$/);
    await expect(svc.action(p.id)).resolves.toMatchObject({ payUrl: 'https://pay/tok', charge: { currency: 'HTG', amount: 5512 } });
    await pool.query(`update public.nx_moncash_payments set pay_until = now() where payment_id = $1`, [p.id]);
    await expect(svc.action(p.id)).resolves.toMatchObject({ payUrl: null });
  });

  it('asks every minute, then every hour, and stops after a day (a week when MonCash does not answer)', async () => {
    const minutes = async (id: string) => { const s = await state(id); return s.next_check_at && Math.round((s.next_check_at.getTime() - Date.now()) / 60_000); };
    for (const [ago, error, next, status] of [[5, false, 1, 'PENDING'], [90, false, 60, 'PENDING'], [25 * 60, false, null, 'CLOSED'], [25 * 60, true, 60, 'PENDING'], [8 * 24 * 60, true, null, 'PENDING']] as const) {
      const p = await payment({ minutesAgo: ago });
      if (error) answers.set(p.reference, new Error('timeout'));
      const row = (await svc.row(p.id))!;
      if (error) await expect(svc.lookup(row)).rejects.toThrow('timeout'); else await expect(svc.lookup(row)).resolves.toBeNull();
      expect([ago, error, await minutes(p.id), (await state(p.id)).status]).toEqual([ago, error, next, status]);
      expect((await state(p.id)).last_error).toBe(error ? 'timeout' : null);
    }
    // Only a payment that MonCash calls successful counts.
    const odd = await payment();
    paid(odd.reference); answers.get(odd.reference).message = 'pending';
    await expect(svc.lookup((await svc.row(odd.id))!)).resolves.toBeNull();
    expect(await svc.due()).toEqual([]);
    expect(await svc.due(40, true)).toContain(odd.id); // the notice does not wait for the turn
  });

  it('late money is kept to return, told once, and returned once with its reference', async () => {
    const p = await payment({ status: 'EXPIRED' }), t = paid(p.reference);
    await svc.markToReturn((await svc.row(p.id))!, t, 'CLOSED');
    await svc.markToReturn((await svc.row(p.id))!, t, 'CLOSED');
    expect(notices.filter((n) => n.key.endsWith(p.id)).map((n) => [n.user, n.type])).toEqual([[ADMIN, 'MONCASH_TO_RETURN'], [p.user, 'MONCASH_RETURNING']]);
    expect((await svc.status()).toReturn).toBe(1);
    const list = await svc.list({ status: 'TO_RETURN' });
    expect(list).toMatchObject({ total: 1, items: [{ id: p.id, paidHtg: '5512.00', phone: '+509 3712 3456', returnReason: 'CLOSED', rate: '131.23' }] });
    for (const search of [p.reference, '3712 3456', t.transactionId]) expect((await svc.list({ search })).items.map((i: any) => i.id)).toContain(p.id);
    const both = await Promise.allSettled([svc.markReturned(ADMIN, p.id, 'DEV-1'), svc.markReturned(ADMIN, p.id, 'DEV-2')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(svc.markReturned(ADMIN, p.id, 'DEV-3')).rejects.toEqual(code('INVALID_TRANSITION'));
    await expect(svc.markReturned(ADMIN, randomUUID(), 'DEV-3')).rejects.toEqual(expect.objectContaining({ status: 404 }));
    expect(notices.filter((n) => n.type === 'MONCASH_RETURNED')).toHaveLength(1);
  });

  it('a payment marked paid no longer moves, and one transaction pays one purchase only', async () => {
    const p = await payment(), t = paid(p.reference);
    await svc.markPaid((await svc.row(p.id))!, t);
    await svc.markToReturn((await svc.row(p.id))!, t, 'CLOSED');
    expect(await state(p.id)).toMatchObject({ status: 'PAID', next_check_at: null, pay_token: null });
    const other = await payment();
    await expect(svc.markPaid((await svc.row(other.id))!, t)).rejects.toEqual(code('DUPLICATE'));
  });

  it('the return page finds only payments of that buyer', async () => {
    const mine = await payment(), theirs = await payment(), t = paid(theirs.reference);
    expect((await svc.returning(theirs.user, t.transactionId))!.payment_id).toBe(theirs.id);
    expect((await svc.returning(mine.user, t.transactionId))!.payment_id).toBe(mine.id); // somebody else's transaction is ignored
    expect(await svc.returning(await buyer(), t.transactionId)).toBeFalsy();
  });

  it('tells how many gourdes a refund is and where to send them', async () => {
    const p = await payment(), order = randomUUID();
    await svc.markPaid((await svc.row(p.id))!, paid(p.reference));
    await pool.query(`update public.payments set status = 'PAID', order_id = $2 where id = $1`, [p.id, order]);
    await expect(moncashRefund(db, order, ['42.00', '21.00', null])).resolves.toEqual({ phone: '+509 3712 3456', transactionId: `T${p.reference}`, amountsHtg: ['5512.00', '2756.00', null] });
    await pool.query(`update public.payments set status = 'PARTIALLY_REFUNDED', refunded_amount = 21 where id = $1`, [p.id]);
    expect((await moncashRefund(db, order, ['21.00']))!.amountsHtg).toEqual(['2756.00']);
    await expect(moncashRefund(db, randomUUID(), ['1.00'])).resolves.toBeNull();
  });
});
