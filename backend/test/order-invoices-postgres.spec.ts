// Real PostgreSQL: the queries behind the per-order invoice and the affiliate minimum, plus their migration.
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI); it works in its own
// throwaway database (test/support/disposable-postgres.ts). Tables keep only the columns these paths use.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { CommissionInvoicesService } from '../src/admin/commission-invoices.service';
import { OrderInvoicesService } from '../src/admin/order-invoices.service';
import { DbService } from '../src/db/db.service';
import { AffiliatesService } from '../src/promotions/affiliates.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_oi${process.pid}`);
const migration = (name: string) => withRoles(readFileSync(resolve(__dirname, `../../supabase/migrations/${name}.sql`), 'utf8'));
const MIGRATION = '20261224010000_nexovax_order_invoices_affiliate_minimum';

const FIXTURE = `
create schema extensions;
create extension unaccent with schema extensions;
create function public.nx_search_norm(v text) returns text language sql immutable as $$ select lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(v, ''))) $$;
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
create table public.users (id uuid primary key, email text, locale text);
create table public.user_profiles (user_id uuid, first_name text, last_name text, display_name text);
create table public.sellers (id uuid primary key, slug text, public_number bigint, owner_user_id uuid);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.seller_legal_profiles (seller_id uuid, legal_name text);
create table public.payments (order_id uuid, environment text, created_at timestamptz default now());
create table public.orders (id uuid primary key, public_number bigint, customer_id uuid, placed_at timestamptz default now(), paid_at timestamptz, payment_status text);
create table public.seller_orders (id uuid primary key, public_number bigint, order_id uuid, seller_id uuid, currency_code varchar(3) default 'USD', lifecycle_status text default 'OPEN');
create table public.seller_order_financial_snapshots (seller_order_id uuid, product_gross_amount numeric(18,4), discount_total numeric(18,4), product_net_amount numeric(18,4),
  shipping_amount numeric(18,4), tax_amount numeric(18,4), customer_total numeric(18,4), platform_commission_total numeric(18,4), referral_commission_total numeric(18,4), seller_entitlement_estimate numeric(18,4));
create table public.order_items (id uuid primary key, order_id uuid, seller_order_id uuid, quantity numeric, created_at timestamptz default now());
create table public.order_item_snapshots (order_item_id uuid, product_title text, variant_title text, sku text);
create table public.order_item_financial_snapshots (order_item_id uuid, unit_price numeric(18,4), discount_amount numeric(18,4), product_net_amount numeric(18,4), platform_commission_amount numeric(18,4));
create table public.order_applied_rules (seller_order_id uuid, order_item_id uuid, rule_type_code text, rule_snapshot jsonb);
create table public.refunds (public_number bigint, seller_order_id uuid, order_id uuid, status text, completed_at timestamptz, refund_amount numeric(18,4), product_refund_amount numeric(18,4) default 0,
  tax_refund_amount numeric(18,4) default 0, shipping_refund_amount numeric(18,4) default 0, platform_commission_reversal_amount numeric(18,4) default 0, seller_clawback_amount numeric(18,4) default 0, referral_clawback_amount numeric(18,4) default 0);
create table public.nx_affiliate_payout_profiles (user_id uuid, method text, paypal_email text, bank jsonb);
create table public.referral_commissions (id uuid primary key default gen_random_uuid(), referrer_id uuid, status text, available_at timestamptz default now());
create table public.referral_availability_records (id uuid primary key default gen_random_uuid(), referral_commission_id uuid, amount numeric(18,4), status text);
create table public.referral_net_release_evidence (availability_record_id uuid, residual_amount numeric(18,4));
create table public.referral_user_settlement_reservations (id uuid primary key default gen_random_uuid(), referral_commission_id uuid, amount numeric(18,4));
create table public.referral_user_settlement_results (reservation_id uuid, result text);
create table public.ledger_accounts (id uuid primary key default gen_random_uuid(), owner_user_id uuid, definition_code text, balance numeric(18,4));
create function public.ledger_account_posted_balance(a uuid) returns numeric language sql stable as $$ select balance from public.ledger_accounts where id = a $$;
create function public.settle_referral_user_manually(c uuid, adm uuid, amt numeric, k text, ref text, at timestamptz, corr uuid) returns void language plpgsql as $$
declare r uuid;
begin
  insert into public.referral_user_settlement_reservations (referral_commission_id, amount) values (c, amt) returning id into r;
  insert into public.referral_user_settlement_results values (r, 'SETTLED');
end $$;
`;

withPostgres('order invoices and affiliate minimum in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  let invoices: OrderInvoicesService;
  let monthly: CommissionInvoicesService;
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const [seller, other, buyer] = [randomUUID(), randomUUID(), randomUUID()];
  const settings: any = {
    get: async (k: string) => (k === 'finance.affiliate_payouts' ? { minimumAmount: 25 } : k === 'company.info' ? { legalName: 'NEXOVAX LLC', address: 'Harrisburg, PA' }
      : k === 'catalog.listing' ? { sellerStats: { adminListRows: 5 } } : k === 'finance.period_close' ? { timeZone: 'America/New_York' } : false),
  };

  /** One paid sale of 100.00 (110.00 − 10.00 coupon) with 18 % commission and 5.00 for an affiliate. */
  async function sale(n: number, o: { status?: string; paid?: boolean; paidAt?: string; store?: string } = {}) {
    const [order, so, item] = [randomUUID(), randomUUID(), randomUUID()];
    await pool.query(`insert into public.orders (id, public_number, customer_id, paid_at, payment_status) values ($1,$2,$3,$4,$5)`, [order, 1000 + n, buyer, o.paid === false ? null : new Date(o.paidAt ?? Date.now()), o.status ?? 'PAID']);
    await pool.query(`insert into public.seller_orders (id, public_number, order_id, seller_id) values ($1,$2,$3,$4)`, [so, n, order, o.store ?? seller]);
    await pool.query(`insert into public.seller_order_financial_snapshots values ($1, 110, 10, 100, 6.99, 6, 112.99, 18, 5, 82)`, [so]);
    await pool.query(`insert into public.order_items (id, order_id, seller_order_id, quantity) values ($1,$2,$3,2)`, [item, order, so]);
    await pool.query(`insert into public.order_item_snapshots values ($1, 'Blusa', 'M', 'B-1')`, [item]);
    await pool.query(`insert into public.order_item_financial_snapshots values ($1, 55, 10, 100, 18)`, [item]);
    await pool.query(`insert into public.order_applied_rules values ($1,$2,'PLATFORM_COMMISSION',$3), ($1,$2,'COST_ALLOCATION','{}')`, [so, item, JSON.stringify({ calculation: { type: 'PERCENTAGE', percentage_rate: '0.1800' } })]);
    return { order, so };
  }

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 5 });
    pool.on('error', () => undefined);
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    await pool.query(FIXTURE);
    await pool.query(migration('20261210110000_nexovax_commission_invoices'));
    await pool.query(`insert into public.users values ($1, 'ana@example.com', 'es')`, [buyer]);
    await pool.query(`insert into public.user_profiles values ($1, 'Ana', 'Pérez', null)`, [buyer]);
    await pool.query(`insert into public.sellers values ($1, 'tienda', 7, null), ($2, 'otra', 8, null)`, [seller, other]);
    await pool.query(`insert into public.seller_store_profiles values ($1, 'Mi Tienda')`, [seller]);
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const mail: any = { enabled: true, orderInvoiceSent: async () => 'SENT' };
    monthly = new CommissionInvoicesService(db, settings, mail);
    invoices = new OrderInvoicesService(db, settings, mail, monthly);
  });

  afterAll(async () => {
    try {
      for (const r of ['nexovax_api_runtime', 'authenticated', 'anon']) await pool?.query(withRoles(`drop owned by ${r}; drop role ${r}`)).catch(() => undefined);
      await pool?.end();
    } finally {
      await pg?.stop();
    }
  });

  it('works before the migration, which can then run twice', async () => {
    const { so } = await sale(1);
    await expect(invoices.get(so)).resolves.toMatchObject({ number: 'V-1', sentAt: null });
    await expect(invoices.sendToSeller(ADMIN, so)).rejects.toMatchObject({ code: 'MIGRATION_REQUIRED' });
    await pool.query(migration(MIGRATION));
    await pool.query(migration(MIGRATION));
    expect((await pool.query(`select count(*)::int as n from public.system_setting_definitions where key = 'finance.affiliate_payouts'`)).rows[0].n).toBe(1);
    const rls = await pool.query(`select relrowsecurity as on from pg_class where oid = 'public.nx_order_invoice_shares'::regclass`);
    expect(rls.rows[0].on).toBe(true);
  });

  it('adds up: sale − commission − affiliate, and again after a partial refund', async () => {
    const { so, order } = await sale(2);
    const before = await invoices.get(so);
    expect(before).toMatchObject({ order: 'NX-1002', buyer: 'Ana Pérez', billTo: { store: 'Mi Tienda' }, issuer: { legalName: 'NEXOVAX LLC' }, monthlyInvoice: null, refunds: [] });
    expect(before.items).toEqual([{ title: 'Blusa', variant: 'M', sku: 'B-1', quantity: 2, unitPrice: '55.00', discount: '10.00', net: '100.00', commissionRate: 18, commission: '18.00' }]);
    expect(before.totals.earnings).toBe('77.00');
    // Half of the products back: 50 = 41 from the store (2.50 of them from the affiliate) + 9 of commission. A pending refund does not count.
    await pool.query(`insert into public.refunds (public_number, seller_order_id, order_id, status, completed_at, refund_amount, product_refund_amount, platform_commission_reversal_amount, seller_clawback_amount, referral_clawback_amount)
      values (5, $1, $2, 'COMPLETED', now(), 53, 50, 9, 41, 2.5), (6, $1, $2, 'PENDING', null, 10, 10, 1.8, 8.2, 0)`, [so, order]);
    const after = await invoices.get(so);
    expect(after.refunds).toEqual([expect.objectContaining({ number: 'NX-REE-5', amount: '53.00', commission: '9.00', store: '38.50' })]);
    expect(after.final).toEqual({ refunded: '53.00', commissionReturned: '9.00', storeReturned: '38.50', commission: '9.00', earnings: '38.50' });
  });

  it('quotes the valid monthly invoice that already bills the commission', async () => {
    const { so } = await sale(3);
    const line = (ref: string) => JSON.stringify([{ kind: 'COMMISSION', ref, description: 'x', at: '2026-12-01', amount: '18.00' }]);
    const add = (number: string, status: string, ref: string, month: string) =>
      pool.query(`insert into public.nx_commission_invoices (number, seller_id, period_month, currency_code, subtotal, tax_rate, tax_amount, total, lines, issuer, bill_to, period_starts_at, period_ends_at, status)
        values ($1,$2,$5,'USD',18,0,0,18,$4::jsonb,'{}','{}',now(),now(),$3)`, [number, seller, status, line(ref), month]);
    await add('NXC-2026-000001', 'VOID', '#V-3', '2026-11-01');
    await add('NXC-2026-000002', 'ISSUED', '#V-33', '2026-10-01');
    expect((await invoices.get(so)).monthlyInvoice).toBeNull();
    await add('NXC-2026-000003', 'ISSUED', '#V-3', '2026-11-01');
    expect((await invoices.get(so)).monthlyInvoice).toMatchObject({ number: 'NXC-2026-000003' });
  });

  it('a store sees only its own invoices, and only once sent; an unpaid order has none', async () => {
    const { so } = await sale(4);
    await expect(invoices.forSeller(seller, so)).rejects.toMatchObject({ status: 404 });
    await expect(invoices.sendToSeller(ADMIN, so)).resolves.toMatchObject({ shared: true, emailed: true });
    await expect(invoices.sendToSeller(ADMIN, so)).resolves.toMatchObject({ shared: true });
    await expect(invoices.forSeller(seller, so)).resolves.toMatchObject({ number: 'V-4' });
    await expect(invoices.forSeller(other, so)).rejects.toMatchObject({ status: 404 });
    expect((await invoices.sharedWith(seller)).map((x: any) => [x.number, x.order, Number(x.total)])).toEqual([['V-4', 'NX-1004', 112.99]]);
    expect(await invoices.sharedWith(other)).toEqual([]);
    expect((await pool.query(`select times_sent, emailed_at is not null as mailed from public.nx_order_invoice_shares where seller_order_id = $1`, [so])).rows[0]).toEqual({ times_sent: 2, mailed: true });
    const unpaid = await sale(5, { paid: false, status: 'PENDING' });
    await expect(invoices.get(unpaid.so)).rejects.toMatchObject({ code: 'ORDER_NOT_PAID' });
  });

  describe('Facturación (the admin search)', () => {
    const cafe = randomUUID();
    const numbers = (r: { items: any[] }) => r.items.map((i) => i.number);

    beforeAll(async () => {
      await pool.query(`insert into public.sellers values ($1, 'cafe', 9, null)`, [cafe]);
      await pool.query(`insert into public.seller_store_profiles values ($1, 'Café 100%_Dulce')`, [cafe]);
      // 23:30 of June 30 and 00:30 of July 1 in New York: both are July 1 in UTC.
      await sale(700, { store: cafe, paidAt: '2026-07-01T03:30:00Z' });
      await sale(701, { store: cafe, paidAt: '2026-07-01T04:30:00Z' });
      await sale(70, { store: cafe, paidAt: '2026-05-10T12:00:00Z' });
      for (let n = 7001; n <= 7006; n++) await sale(n, { store: cafe, paidAt: '2026-04-01T12:00:00Z' });
      await sale(7099, { store: cafe, paid: false, status: 'PENDING' });
    });

    it('finds order invoices by store, without minding accents, case or LIKE wildcards', async () => {
      const r = await invoices.search({ q: 'CAFE 100%_' });
      expect(r).toMatchObject({ total: 9, page: 1, pageSize: 5, timeZone: 'America/New_York' });
      expect(numbers(r)).toEqual(['V-701', 'V-700', 'V-70', 'V-7006', 'V-7005']);
      expect(r.items[0]).toMatchObject({ store: 'Café 100%_Dulce', order: 'NX-1701', total: '112.99', commission: '18.00', refunded: '0.00', cancelled: false, test: false, sentAt: null });
      expect((await invoices.search({ q: 'cafe 1000' })).total).toBe(0);
      expect((await invoices.search({ q: '%' })).total).toBe(9); // a literal «%»: only the store that has one
    });

    it('finds them by the number of the invoice or of the order, the exact one first', async () => {
      expect(numbers(await invoices.search({ q: 'V-70' }))[0]).toBe('V-70');
      expect(numbers(await invoices.search({ q: '#v-701' }))).toEqual(['V-701']);
      expect(numbers(await invoices.search({ q: 'NX-1701' }))).toEqual(['V-701']);
      expect(numbers(await invoices.search({ q: 'RD-1701' }))).toEqual(['V-701']);
      expect(numbers(await invoices.search({ q: '7099' }))).toEqual([]); // not paid: there is no invoice
    });

    it('cuts the days at midnight of the accounting time zone, both included', async () => {
      expect(numbers(await invoices.search({ q: 'cafe', from: '2026-06-30', to: '2026-06-30' }))).toEqual(['V-700']);
      expect(numbers(await invoices.search({ q: 'cafe', from: '2026-07-01' }))).toEqual(['V-701']);
      expect(numbers(await invoices.search({ q: 'cafe', from: '2026-05-01', to: '2026-07-01' }))).toEqual(['V-701', 'V-700', 'V-70']);
      expect((await invoices.search({ q: 'cafe', from: '2026-02-31', to: 'x' })).total).toBe(9); // not real days: ignored
    });

    it('a page past the end is the last one', async () => {
      const r = await invoices.search({ q: 'cafe', page: '9' });
      expect([r.page, numbers(r)]).toEqual([2, ['V-7004', 'V-7003', 'V-7002', 'V-7001']]);
    });

    it('takes the refunds off the commission and says when it was sent to the store', async () => {
      const r = await invoices.search({ q: 'V-2' });
      expect(r.items[0]).toMatchObject({ number: 'V-2', refunded: '53.00', commission: '9.00' });
      expect((await invoices.search({ q: 'V-4' })).items[0].sentAt).toBeInstanceOf(Date);
    });

    it('finds commission invoices of any month by store, billed name, number and issue date', async () => {
      const add = (number: string, store: string, month: string, issued: string, status = 'ISSUED') =>
        pool.query(`insert into public.nx_commission_invoices (number, seller_id, period_month, currency_code, subtotal, tax_rate, tax_amount, total, lines, issuer, bill_to, period_starts_at, period_ends_at, issued_at, status)
          values ($1,$2,$3,'USD',18,0,0,18,'[]','{}','{"name":"Dulces Peña LLC"}',now(),now(),$4,$5)`, [number, store, month, issued, status]);
      await add('NXC-2026-000051', cafe, '2026-05-01', '2026-06-05T15:00:00Z');
      await add('NXC-2026-000052', cafe, '2026-06-01', '2026-07-05T15:00:00Z', 'VOID');
      await add('NXC-2026-000053', cafe, '2026-06-01', '2026-07-06T15:00:00Z');
      const all = await monthly.search({ q: 'café' });
      expect(all).toMatchObject({ total: 3, page: 1, pageSize: 5 });
      expect(all.items.map((i: any) => [i.number, i.month, i.status])).toEqual([['NXC-2026-000053', '2026-06', 'ISSUED'], ['NXC-2026-000052', '2026-06', 'VOID'], ['NXC-2026-000051', '2026-05', 'ISSUED']]);
      expect((await monthly.search({ q: 'pena' })).total).toBe(3);
      expect(numbers(await monthly.search({ q: 'nxc-2026-000052' }))).toEqual(['NXC-2026-000052']);
      expect(numbers(await monthly.search({ q: 'cafe', from: '2026-07-06' }))).toEqual(['NXC-2026-000053']);
      expect((await monthly.search({ q: 'nadie' })).items).toEqual([]);
    });
  });

  it('two admins paying at once settle an affiliate once, and never below the minimum', async () => {
    const affiliates = new AffiliatesService(db, { notify: async () => undefined } as any, settings);
    const earning = async (user: string, amount: number) => {
      const c = (await pool.query(`insert into public.referral_commissions (referrer_id, status) values ($1,'AVAILABLE') returning id`, [user])).rows[0].id;
      await pool.query(`insert into public.referral_availability_records (referral_commission_id, amount, status) values ($1,$2,'RELEASED')`, [c, amount]);
    };
    const settled = async () => Number((await pool.query(`select coalesce(sum(amount),0) as s from public.referral_user_settlement_reservations`)).rows[0].s);
    const [low, ok] = [randomUUID(), randomUUID()];
    await earning(low, 24.99);
    await earning(ok, 15);
    await earning(ok, 10);
    await pool.query(`insert into public.users values ($1, 'low@example.com', 'es'), ($2, 'ok@example.com', 'es')`, [low, ok]);
    await pool.query(`insert into public.ledger_accounts (owner_user_id, definition_code, balance) values ($1,'REFERRAL_AVAILABLE',24.99), ($2,'REFERRAL_AVAILABLE',25)`, [low, ok]);
    expect((await affiliates.payables()).map((a: any) => [a.email, a.minimum, a.belowMinimum]).sort()).toEqual([['low@example.com', '25.00', true], ['ok@example.com', '25.00', false]]);
    await expect(affiliates.pay(ADMIN, low, 'PAY-1')).rejects.toMatchObject({ code: 'AFFILIATE_BELOW_MINIMUM' });
    expect(await settled()).toBe(0);
    const rs = await Promise.allSettled([affiliates.pay(ADMIN, ok, 'PAY-2'), affiliates.pay(ADMIN, ok, 'PAY-3')]);
    expect(rs.map((r) => (r.status === 'fulfilled' ? r.value.paid : (r.reason as any).code)).sort()).toEqual(['25.00', 'NOTHING_TO_PAY']);
    expect(await settled()).toBe(25);
  });
});
