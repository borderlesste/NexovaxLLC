// Real PostgreSQL: the lists of the administrator (pages, tabs against their counters, searches and the sales of each
// store). Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI); it works in its own
// throwaway database (test/support/disposable-postgres.ts). Tables keep only the columns these paths use.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminService } from '../src/admin/admin.service';
import { RecruitmentService } from '../src/admin/recruitment.service';
import { DbService } from '../src/db/db.service';
import { ChatModerationService } from '../src/messaging/chat-moderation.service';
import { OrdersService } from '../src/orders/orders.service';
import { MoncashPaymentsService } from '../src/payments/moncash-payments.service';
import { ReturnsService } from '../src/returns/returns.service';
import { SupportService } from '../src/support/support.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;

const FIXTURE = `
create table public.users (id uuid primary key, email text, status text default 'ACTIVE', created_at timestamptz default '2026-01-01', last_login_at timestamptz);
create table public.user_profiles (user_id uuid, first_name text, last_name text, display_name text);
create table public.roles (id uuid primary key, code text);
create table public.user_roles (user_id uuid, role_id uuid, revoked_at timestamptz);
create table public.sellers (id uuid primary key, slug text, public_number bigint, owner_user_id uuid, status text default 'ACTIVE', verification_status text, created_at timestamptz default '2026-01-01');
create table public.seller_store_profiles (seller_id uuid, display_name text, support_email text, logo_asset_id uuid);
create table public.seller_payout_accounts (seller_id uuid, status text);
create table public.business_rule_groups (id uuid, rule_type_code text, scope_type_code text, scope_seller_id uuid);
create table public.business_rule_versions (id uuid, rule_group_id uuid, status text, effective_from timestamptz, effective_to timestamptz);
create table public.commission_rule_definitions (rule_version_id uuid, percentage_rate numeric);
create table public.categories (id uuid primary key, parent_id uuid, name text);
create table public.products (id uuid primary key, slug text, title text, status text default 'ACTIVE', category_id uuid, seller_id uuid, updated_at timestamptz default '2026-01-01');
create table public.product_variants (id uuid, product_id uuid, sku text, is_default boolean);
create table public.variant_price_versions (variant_id uuid, amount numeric, status text, currency_code text);
create table public.inventory_items (variant_id uuid, on_hand int);
create table public.product_media (product_id uuid, asset_id uuid, media_role text default 'GALLERY', created_at timestamptz default now(), is_primary boolean, sort_order int);
create table public.product_moderation_reviews (product_id uuid, status text, submitted_at timestamptz, reviewed_at timestamptz);
create table public.nx_featured_products (product_id uuid);
create table public.orders (id uuid primary key, public_number bigint, customer_id uuid, placed_at timestamptz default '2026-01-01', payment_status text default 'PAID', lifecycle_status text default 'PROCESSING',
  fulfillment_status text default 'UNFULFILLED', currency_code text default 'USD');
create table public.payments (id uuid default gen_random_uuid(), order_id uuid, customer_id uuid, environment text, created_at timestamptz default now());
create table public.seller_orders (id uuid primary key, public_number bigint, order_id uuid, seller_id uuid, currency_code text default 'USD', lifecycle_status text default 'PROCESSING', fulfillment_status text default 'UNFULFILLED');
create table public.seller_order_financial_snapshots (seller_order_id uuid, product_net_amount numeric(18,4) default 0, shipping_amount numeric(18,4) default 0, tax_amount numeric(18,4) default 0, customer_total numeric(18,4),
  platform_commission_total numeric(18,4) default 0, referral_commission_total numeric(18,4) default 0, seller_entitlement_estimate numeric(18,4) default 0);
create table public.order_items (id uuid default gen_random_uuid(), seller_order_id uuid, product_id uuid, quantity numeric, created_at timestamptz default now());
create table public.order_item_snapshots (order_item_id uuid, product_title text);
create table public.nx_order_cancellations (seller_order_id uuid, status text);
create table public.refunds (seller_order_id uuid, order_id uuid, return_request_id uuid, status text, refund_amount numeric(18,4), product_refund_amount numeric(18,4) default 0, tax_refund_amount numeric(18,4) default 0,
  shipping_refund_amount numeric(18,4) default 0, platform_commission_reversal_amount numeric(18,4) default 0, seller_clawback_amount numeric(18,4) default 0, referral_clawback_amount numeric(18,4) default 0);
create table public.return_requests (id uuid primary key default gen_random_uuid(), public_number bigint, order_id uuid, seller_id uuid, customer_id uuid, status text, currency_code text default 'USD', requested_at timestamptz default '2026-01-01', updated_at timestamptz);
create table public.return_items (return_request_id uuid, order_item_id uuid, requested_quantity bigint);
create table public.support_ticket_categories (id uuid primary key, code text, name text);
create table public.support_priorities (code text, rank int);
create table public.support_tickets (id uuid primary key default gen_random_uuid(), public_number bigint, status text, subject text, priority_code text default 'NORMAL', category_id uuid, requester_user_id uuid, current_assignee_user_id uuid,
  reported_platform text, created_at timestamptz default '2026-01-01', updated_at timestamptz default '2026-01-01');
create table public.conversations (id uuid primary key, subject text, seller_id uuid, requester_user_id uuid);
create table public.conversation_messages (id uuid primary key, conversation_id uuid, body_text text, sent_at timestamptz, sender_user_id uuid);
create table public.nx_message_reports (id uuid default gen_random_uuid(), message_id uuid, reason text, status text default 'OPEN', resolved_at timestamptz, created_at timestamptz default '2026-01-01');
create table public.nx_message_moderation (message_id uuid, hidden boolean);
create table public.nx_chat_blocks (seller_id uuid);
create table public.nx_messaging_restrictions (lifted_at timestamptz, ends_at timestamptz);
create table public.nx_moncash_payments (payment_id uuid primary key, environment text, reference text, base_amount numeric, base_currency text, amount_htg numeric, paid_htg numeric, rate numeric, status text, transaction_id text,
  payer_phone text, paid_at timestamptz, last_check_at timestamptz, last_error text, return_reason text, returned_reference text, returned_at timestamptz, created_at timestamptz default '2026-01-01');
create table public.nx_recruitment_prospects (id uuid primary key default gen_random_uuid(), name text, email text, phone text, handle text, locale text, channel_id text, sells text, notes text, status text default 'CONTACTED', seller_id uuid,
  next_step text, next_step_at date, created_at timestamptz default now(), updated_at timestamptz default '2026-01-01');
`;

withPostgres('lists of the administrator in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const [seller, other, buyer] = [randomUUID(), randomUUID(), randomUUID()];
  const settings: any = {
    currency: async () => 'USD',
    get: async (k: string) => (k === 'catalog.listing' ? { sellerStats: { adminListRows: 5 } } : k === 'recruitment.kit' ? { activeMinProducts: 5, followUpDays: 3 } : false),
  };
  let admin: AdminService;
  let orders: OrdersService;

  const order = async (n: number, o: { payment?: string; lifecycle?: string; fulfillment?: string; cancel?: string; total?: number; refunded?: number; store?: string } = {}) => {
    const [id, so] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.orders (id, public_number, customer_id, payment_status, lifecycle_status) values ($1,$2,$3,$4,$5)`,
      [id, n, buyer, o.payment ?? 'PAID', o.payment === 'PENDING' ? 'PENDING_PAYMENT' : o.lifecycle === 'CANCELLED' ? 'CANCELLED' : 'PROCESSING']);
    await pool.query(`insert into public.seller_orders (id, public_number, order_id, seller_id, lifecycle_status, fulfillment_status) values ($1,$2,$3,$4,$5,$6)`, [so, n, id, o.store ?? seller, o.lifecycle ?? 'PROCESSING', o.fulfillment ?? 'UNFULFILLED']);
    await pool.query(`insert into public.seller_order_financial_snapshots (seller_order_id, customer_total) values ($1,$2)`, [so, o.total ?? 10]);
    if (o.cancel) await pool.query(`insert into public.nx_order_cancellations values ($1,$2)`, [so, o.cancel]);
    if (o.refunded) await pool.query(`insert into public.refunds (seller_order_id, order_id, status, refund_amount) values ($1,$2,'COMPLETED',$3)`, [so, id, o.refunded]);
    return { id, so };
  };

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool(pg.connection);
    await pool.query(FIXTURE);
    db = Object.assign(Object.create(DbService.prototype), { pool });
    admin = Object.assign(Object.create(AdminService.prototype), { db, settings });
    orders = new OrdersService(db, null!, null!, null!, null!, settings);
    await pool.query(`insert into public.users (id, email) values ($1,'ana@example.com'), ($2,'dueno@example.com')`, [buyer, ADMIN.id]);
    await pool.query(`insert into public.user_profiles values ($1,'Ana','Paz','Ana 100% Paz')`, [buyer]);
    await pool.query(`insert into public.sellers (id, slug, public_number, owner_user_id) values ($1,'lakay',1,$3), ($2,'dulce',2,$3)`, [seller, other, ADMIN.id]);
    await pool.query(`insert into public.seller_store_profiles (seller_id, display_name) values ($1,'Lakay Mode'), ($2,'Café Dulce')`, [seller, other]);
  });
  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('each order is in one tab only, the one its label says, and the tabs match their counters', async () => {
    await order(1001, { total: 100, refunded: 30 });
    await order(1002, { payment: 'PENDING', total: 999 });
    await order(1003, { payment: 'PENDING', lifecycle: 'CANCELLED', total: 999 });
    await order(1004, { fulfillment: 'FULFILLED', total: 20 });
    await order(1005, { fulfillment: 'SHIPPED', cancel: 'REQUESTED', total: 5 });
    await order(1006, { cancel: 'APPROVED', total: 5 });
    await order(1007, { fulfillment: 'DELIVERED', total: 1 });
    await order(1008, { lifecycle: 'CANCELLED', total: 999 });
    await order(1009, { lifecycle: 'CLOSED', total: 2 });
    await order(1010, { fulfillment: 'SHIPPED', total: 3 });
    const tab = async (status: string) => (await orders.list({ kind: 'admin' }, { status })).items.map((o: any) => `${o.orderNumber} ${o.status}`).sort();
    expect(await tab('PENDING_PAYMENT')).toEqual(['NX-1002 PENDING_PAYMENT']);
    expect(await tab('PAID')).toEqual(['NX-1001 PAID']);
    expect(await tab('TO_PREPARE')).toEqual(['NX-1001 PAID']);
    expect(await tab('PREPARING')).toEqual(['NX-1004 PREPARING']);
    expect(await tab('SHIPPED')).toEqual(['NX-1010 SHIPPED']);
    expect(await tab('DELIVERED')).toEqual(['NX-1007 DELIVERED']);
    expect(await tab('CANCEL_REQUESTED')).toEqual(['NX-1005 CANCEL_REQUESTED']);
    expect(await tab('CANCELLING')).toEqual(['NX-1006 CANCELLING']);
    expect(await tab('CANCELLED')).toEqual(['NX-1003 CANCELLED', 'NX-1008 CANCELLED']);
    const counts = { total: 10, pending_payment: 1, to_prepare: 1, preparing: 1, cancel_requested: 1, cancelling: 1, shipped: 1, delivered: 1, cancelled: 2 };
    expect(await orders.statusCounts({ kind: 'admin' })).toEqual(counts);
    expect(await orders.statusCounts({ kind: 'seller', sellerId: seller } as any)).toEqual(counts);
    expect(await orders.statusCounts({ kind: 'seller', sellerId: other } as any)).toMatchObject({ total: 0, to_prepare: 0 });
  });

  it('finds an order by its number as people see it, and a page past the end serves the last one', async () => {
    for (const search of ['NX-1004', '#nx-1004', '#1004', 'RD-1004', ' 1004 '])
      expect((await orders.list({ kind: 'admin' }, { search })).items.map((o: any) => o.orderNumber)).toEqual(['NX-1004']);
    expect((await orders.list({ kind: 'admin' }, { search: '100%' })).total).toBe(10);
    expect((await orders.list({ kind: 'admin' }, { search: '_' })).total).toBe(0);
    const last = await orders.list({ kind: 'admin' }, { page: 9 });
    expect(last).toMatchObject({ page: 2, pageSize: 5, total: 10 });
    expect(last.items).toHaveLength(5);
    // Buyers and stores keep their 20 per page.
    expect(await orders.list({ kind: 'customer', userId: buyer } as any, {})).toMatchObject({ page: 1, pageSize: 20, total: 10 });
  });

  it('the sales of a store are its paid orders, net of refunds', async () => {
    const list = await admin.sellersList(ADMIN, {});
    // 100 − 30 + 20 + 5 + 5 + 1 + 2 + 3: nothing unpaid nor cancelled.
    expect(Object.fromEntries(list.items.map((s: any) => [s.name, Number(s.sales)]))).toEqual({ 'Lakay Mode': 106, 'Café Dulce': 0 });
    expect(list).toMatchObject({ page: 1, pageSize: 5, total: 2 });
    expect((await admin.sellersList(ADMIN, { search: 'lakay', page: 4 })).items).toHaveLength(1);
    expect((await admin.sellersList(ADMIN, { search: '%' })).total).toBe(0);
  });

  it('users and products: same page size, every level of the category, nothing repeated between pages', async () => {
    const [root, mid, leaf] = [randomUUID(), randomUUID(), randomUUID()];
    await pool.query(`insert into public.categories values ($1,null,'Moda'), ($2,$1,'Mujer'), ($3,$2,'Blusas')`, [root, mid, leaf]);
    // All saved in the same instant: only the id breaks the tie.
    for (let i = 0; i < 11; i++) await pool.query(`insert into public.products (id, slug, title, category_id, seller_id) values ($1,$2,$3,$4,$5)`, [randomUUID(), `p${i}`, `Blusa ${i}`, leaf, seller]);
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(...(await admin.products({ categoryId: root, page })).items.map((p: any) => p.id));
    expect(new Set(pages).size).toBe(11);
    expect(await admin.products({ categoryId: root, page: 9 })).toMatchObject({ page: 3, pageSize: 5, total: 11 });
    expect((await admin.products({ search: 'Blusa 1' })).total).toBe(2);
    expect((await admin.products({ search: 'Blusa_' })).total).toBe(0);
    // The export asks for bigger pages.
    expect(await admin.products({ categoryId: root, pageSize: 100 })).toMatchObject({ page: 1, pageSize: 100, total: 11, items: { length: 11 } });
    expect((await admin.products({ pageSize: 9999 })).pageSize).toBe(100);
    expect(await admin.users({ search: 'ana@' })).toMatchObject({ page: 1, pageSize: 5, total: 1 });
    expect((await admin.users({ search: '100%' })).items.map((u: any) => u.email)).toEqual(['ana@example.com']);
  });

  it('returns: each tab lists the stages its counter adds up', async () => {
    const o = await order(2000, { fulfillment: 'DELIVERED', store: other });
    const stages = ['REQUESTED', 'UNDER_REVIEW', 'AWAITING_SHIPMENT', 'IN_TRANSIT', 'RECEIVED', 'INSPECTING', 'REFUND_PENDING', 'CLOSED'];
    for (const [i, s] of stages.entries()) await pool.query(`insert into public.return_requests (public_number, order_id, seller_id, customer_id, status) values ($1,$2,$3,$4,$5)`, [i + 1, o.id, other, buyer, s]);
    const returns: ReturnsService = Object.assign(Object.create(ReturnsService.prototype), { db, settings });
    for (const scope of [{ as: 'staff' }, { as: 'seller', sellerId: other }] as any[]) {
      const { counts } = await returns.list(ADMIN, scope, {});
      const total = async (status: string) => (await returns.list(ADMIN, scope, { status })).total;
      expect(counts).toEqual({ to_review: 2, in_transit: 2, to_inspect: 2, refund_pending: 1, closed: 1 });
      expect([await total('REQUESTED'), await total('IN_TRANSIT'), await total('RECEIVED'), await total('REFUND_PENDING'), await total('CLOSED')]).toEqual([2, 2, 2, 1, 1]);
    }
    expect(await returns.list(ADMIN, { as: 'staff' } as any, { page: 8 })).toMatchObject({ page: 2, pageSize: 5, total: 8 });
    // The buyer filters by the exact state.
    expect((await returns.list({ id: buyer } as any, { as: 'customer' } as any, { status: 'REQUESTED' })).total).toBe(1);
  });

  it('reports: «mine» and «unassigned» list the open ones they count', async () => {
    const cat = randomUUID();
    await pool.query(`insert into public.support_ticket_categories values ($1,'PAY','Pagos')`, [cat]);
    const ticket = (n: number, status: string, mine = false) =>
      pool.query(`insert into public.support_tickets (public_number, status, subject, category_id, requester_user_id, current_assignee_user_id) values ($1,$2,$3,$4,$5,$6)`, [n, status, `Asunto ${n}`, cat, buyer, mine ? ADMIN.id : null]);
    await ticket(1, 'OPEN', true); await ticket(2, 'RESOLVED', true); await ticket(3, 'OPEN'); await ticket(4, 'CLOSED'); await ticket(5, 'IN_PROGRESS'); await ticket(6, 'OPEN');
    const support = new SupportService(db, null!, null!, null!, settings);
    const list = (q: any) => support.adminList({ viewerId: ADMIN.id, ...q });
    const { counts } = await list({});
    expect(counts).toMatchObject({ total: 6, mine: 1, unassigned: 3 });
    expect((await list({ assignee: 'me' })).total).toBe(1);
    expect((await list({ assignee: 'none' })).total).toBe(3);
    expect((await list({ assignee: 'me', status: 'DONE' })).items.map((t: any) => t.code)).toEqual(['REP-2']);
    expect((await list({ search: 'NX-REP-3' })).items.map((t: any) => t.code)).toEqual(['REP-3']);
    expect(await list({ page: 7 })).toMatchObject({ page: 2, pageSize: 5, total: 6 });
  });

  it('chat reports, MonCash payments and prospects: page size of the setting and the last page when one is left empty', async () => {
    const talk = randomUUID();
    await pool.query(`insert into public.conversations values ($1,'Talla',$2,$3)`, [talk, seller, buyer]);
    for (let i = 0; i < 6; i++) {
      const id = randomUUID();
      await pool.query(`insert into public.conversation_messages values ($1,$2,$3,now(),$4)`, [id, talk, `Mensaje ${i}`, buyer]);
      await pool.query(`insert into public.nx_message_reports (message_id, reason) values ($1,'SPAM')`, [id]);
      await pool.query(`insert into public.payments (id, customer_id) values ($1,$2)`, [id, buyer]);
      await pool.query(`insert into public.nx_moncash_payments (payment_id, reference, base_amount, base_currency, rate, status) values ($1,$2,10,'USD',130,'PAID')`, [id, `55500${i}`]);
      await pool.query(`insert into public.nx_recruitment_prospects (name) values ($1)`, [`Tienda ${i}`]);
    }
    const chat = new ChatModerationService(db, settings, null!);
    const moncash = new MoncashPaymentsService(db, settings, null!, null!, null!);
    jest.spyOn(moncash, 'requireReady').mockResolvedValue(undefined as any);
    const recruitment: any = new RecruitmentService(db, settings);
    recruitment.linkProspects = async () => undefined;
    for (const list of [(page: number) => chat.queue({ page }), (page: number) => moncash.list({ page }), (page: number) => recruitment.prospects({ page })]) {
      const [first, past] = [await list(1), await list(9)];
      expect([first.items.length, first.page, first.pageSize, first.total]).toEqual([5, 1, 5, 6]);
      expect([past.items.length, past.page, past.pageSize, past.total]).toEqual([1, 2, 5, 6]);
    }
    expect((await chat.queue({ search: 'Mensaje 3' })).total).toBe(1);
    expect(await chat.queue({ search: 'nada' })).toMatchObject({ page: 1, total: 0, items: [] });
  });
});
