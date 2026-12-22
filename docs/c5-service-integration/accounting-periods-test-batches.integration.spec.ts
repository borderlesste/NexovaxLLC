import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { Client } from 'pg';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';
import { config } from '../src/config';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const D = '2026-12-07T15:00:00Z';
const N = '2026-11-20T15:00:00Z';

// Same shape and amounts as the production ledger of November and December 2026, plus TEST deposits and withdrawals.
test('TEST batches without an order stay out of the trial balance (synthetic PostgreSQL, rolled back)', async () => {
  const c = new Client({ host: '/var/run/postgresql', user: 'supabase_admin', database: 'c5_service_test' });
  await c.connect();
  try {
    const who = (await c.query("select current_database() as db, inet_server_addr() as addr, current_setting('listen_addresses') as listen, (select count(*)::int from public.ledger_batches) as batches")).rows[0];
    expect(who).toEqual({ db: 'c5_service_test', addr: null, listen: '', batches: 0 });
    await c.query('BEGIN');
    // Only the columns the report reads are filled in: foreign keys, triggers, NOT NULL and CHECK are lifted until the ROLLBACK.
    await c.query('set local session_replication_role = replica');
    await c.query(`do $$ declare r record; begin
      for r in select conrelid::regclass t, conname from pg_constraint where contype = 'c' and conrelid::regclass::text in ('payments','payouts','seller_payout_accounts','ledger_batches','ledger_entries','public.payments','public.payouts','public.seller_payout_accounts','public.ledger_batches','public.ledger_entries','ledger_accounts','public.ledger_accounts','orders','public.orders')
        loop execute format('alter table %s drop constraint %I', r.t, r.conname); end loop;
      for r in select a.attrelid::regclass t, a.attname from pg_attribute a where a.attnum > 0 and a.attnotnull and not a.attisdropped and a.attname <> 'id'
                  and a.attrelid in ('public.payments'::regclass,'public.payouts'::regclass,'public.seller_payout_accounts'::regclass,'public.ledger_batches'::regclass,'public.ledger_entries'::regclass,'public.orders'::regclass)
        loop execute format('alter table %s alter column %I drop not null', r.t, r.attname); end loop; end $$`);
    await c.query(`insert into public.ledger_account_definitions (code, account_class, normal_side, owner_scope, description)
                   select v.code, v.class, v.side, v.scope, v.code from (values ('BANK_CASH','ASSET','DEBIT','PLATFORM'), ('PROCESSOR_CLEARING','ASSET','DEBIT','PLATFORM'),
                     ('CUSTOMER_FUNDS_HELD','LIABILITY','CREDIT','PLATFORM'), ('SELLER_AVAILABLE','LIABILITY','CREDIT','SELLER'), ('SELLER_RESERVE','LIABILITY','CREDIT','SELLER'),
                     ('PROCESSOR_FEE_EXPENSE','EXPENSE','DEBIT','PLATFORM'), ('SELLER_ADJUSTMENT_EXPENSE','EXPENSE','DEBIT','PLATFORM')) v(code, class, side, scope)
                    where not exists (select 1 from public.ledger_account_definitions d where d.code = v.code)`);
    // Payments: 1 and 3 LIVE (orders 101 and 103), 2 TEST (order 102). Payout accounts: 11 LIVE, 12 TEST.
    await c.query(`insert into public.payments (id, order_id, environment, created_at) values ($1,$2,'LIVE',now()), ($3,$4,'TEST',now()), ($5,$6,'LIVE',now())`, [id(1), id(101), id(2), id(102), id(3), id(103)]);
    await c.query(`insert into public.orders (id, public_number, placed_at) values ($1,101,'2026-11-20T10:00:00Z'), ($2,102,'2026-11-20T12:00:00Z'), ($3,103,'2026-12-07T12:00:00Z')`, [id(101), id(102), id(103)]);
    await c.query(`insert into public.seller_payout_accounts (id, environment) values ($1,'LIVE'), ($2,'TEST')`, [id(11), id(12)]);
    let n = 1000;
    const post = async (type: string, at: string, amount: number, debit: string, credit: string, x: { order?: number; payment?: number; env?: string } = {}) => {
      const b = id(++n);
      await c.query(`insert into public.ledger_batches (id, batch_type, status, currency_code, source_type, idempotency_key, order_id, payment_id, metadata, debit_total, credit_total, entry_count, posted_at)
                     values ($1,$2,'POSTED','USD','C5_TEST',$1::uuid::text,$3,$4,$5::jsonb,$6,$6,2,$7)`,
        [b, type, x.order ? id(x.order) : null, x.payment ? id(x.payment) : null, JSON.stringify(x.env ? { environment: x.env } : {}), amount, at]);
      for (const [i, code, side] of [[1, debit, 'DEBIT'], [2, credit, 'CREDIT']] as const) {
        await c.query(`insert into public.ledger_accounts (id, definition_code, currency_code) select gen_random_uuid(), $1, 'USD' where not exists (select 1 from public.ledger_accounts where definition_code = $1 and currency_code = 'USD')`, [code]);
        await c.query(`insert into public.ledger_entries (id, batch_id, line_number, account_id, currency_code, side, amount, entry_key)
                       select gen_random_uuid(), $1, $2, la.id, 'USD', $4, $5, $6 from public.ledger_accounts la where la.definition_code = $3 and la.currency_code = 'USD' limit 1`, [b, i, code, side, amount, side]);
      }
      return b;
    };
    await post('PAYMENT_CAPTURE', N, 15.21, 'PROCESSOR_CLEARING', 'CUSTOMER_FUNDS_HELD', { order: 101, payment: 1 });
    await post('PAYMENT_CAPTURE', N, 414.52, 'PROCESSOR_CLEARING', 'CUSTOMER_FUNDS_HELD', { order: 102, payment: 2 });
    await post('REFUND', N, 6.49, 'CUSTOMER_FUNDS_HELD', 'BANK_CASH', { order: 101, payment: 1 });
    await post('REFUND', N, 414.52, 'CUSTOMER_FUNDS_HELD', 'BANK_CASH', { order: 102, payment: 2 });
    // The reclassification of December keeps the payment, not the order.
    await post('REFUND_RECLASSIFICATION', D, 6.49, 'BANK_CASH', 'PROCESSOR_CLEARING', { payment: 1 });
    await post('REFUND_RECLASSIFICATION', D, 414.52, 'BANK_CASH', 'PROCESSOR_CLEARING', { payment: 2 });
    await post('PAYMENT_CAPTURE', D, 183.75, 'PROCESSOR_CLEARING', 'CUSTOMER_FUNDS_HELD', { order: 103, payment: 3 });
    await post('PROCESSOR_FEE', D, 6.97, 'PROCESSOR_FEE_EXPENSE', 'PROCESSOR_CLEARING', { order: 103, payment: 3 });
    await post('PROCESSOR_PAYOUT', D, 162.74, 'BANK_CASH', 'PROCESSOR_CLEARING', { env: 'LIVE' });
    await post('PROCESSOR_PAYOUT', D, 77, 'BANK_CASH', 'PROCESSOR_CLEARING', { env: 'TEST' });
    const liveReserve = await post('PAYOUT_RESERVATION', D, 118.08, 'SELLER_AVAILABLE', 'SELLER_RESERVE');
    const testReserve = await post('PAYOUT_RESERVATION', D, 55, 'SELLER_AVAILABLE', 'SELLER_RESERVE');
    await c.query(`insert into public.payouts (id, seller_payout_account_id, reserve_ledger_batch_id) values ($1,$2,$3), ($4,$5,$6)`, [id(21), id(11), liveReserve, id(22), id(12), testReserve]);
    // An adjustment made by the administration has no origin to trace: it always counts.
    await post('SELLER_BALANCE_ADJUSTMENT', D, 3, 'SELLER_ADJUSTMENT_EXPENSE', 'SELLER_AVAILABLE');

    const cfg = { ...DEFAULT_PERIOD_CLOSE, timeZone: 'America/New_York' };
    const db: any = {
      one: async (s: string, p: any[] = []) => (await c.query(s, p)).rows[0] ?? null,
      many: async (s: string, p: any[] = []) => (await c.query(s, p)).rows,
    };
    const svc = new AccountingPeriodsService(db, { get: async () => cfg } as any);
    const row = (r: any, code: string) => { const x = r.rows.find((y: any) => y.code === code); return x && [x.opening, x.debits, x.credits, x.closing]; };
    const env = config.paymentEnvironment;
    try {
      (config as any).paymentEnvironment = 'LIVE';
      const live = await svc.trialBalance('2026-12');
      expect(row(live, 'BANK_CASH')).toEqual(['-6.49', '169.23', '0.00', '162.74']);
      expect(row(live, 'PROCESSOR_CLEARING')).toEqual(['15.21', '183.75', '176.20', '22.76']);
      expect(row(live, 'SELLER_RESERVE')).toEqual(['0.00', '0.00', '118.08', '-118.08']);
      expect(row(live, 'SELLER_ADJUSTMENT_EXPENSE')).toEqual(['0.00', '3.00', '0.00', '3.00']);
      expect(live.currencies.map((x: any) => x.balanced)).toEqual([true]);
      expect(live.sales.currencies).toEqual([{ currency: 'USD', kept: '183.75', keptOrders: 1, cancelled: '0.00', cancelledOrders: 0, cancelledTest: '0.00', testKept: '0.00' }]);
      const november = (await svc.trialBalance('2026-11')).sales;
      expect(november.currencies).toEqual([{ currency: 'USD', kept: '8.72', keptOrders: 1, cancelled: '421.01', cancelledOrders: 2, cancelledTest: '414.52', testKept: '0.00' }]);
      expect(november.orders.map((o: any) => [o.number, o.test, o.collected, o.cancelled, o.kept])).toEqual([['NX-102', true, '414.52', '414.52', '0.00'], ['NX-101', false, '15.21', '6.49', '8.72']]);
      const months = await svc.months();
      expect(months.items.find((m: any) => m.month === '2026-12')).toMatchObject({ batches: 6 });

      cfg.excludeTestOrders = false; // the setting still allows seeing everything
      const all = await svc.trialBalance('2026-12');
      expect(row(all, 'BANK_CASH')).toEqual(['-421.01', '660.75', '0.00', '239.74']);
    } finally {
      (config as any).paymentEnvironment = env;
    }
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    expect((await c.query('select (select count(*)::int from public.ledger_batches) as b, (select count(*)::int from public.payments) as p')).rows[0]).toEqual({ b: 0, p: 0 });
    await c.end();
  }
});
