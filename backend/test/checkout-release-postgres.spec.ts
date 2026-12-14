// RACE_TEST_POSTGRES=1 enables this suite (database: see test/support/disposable-postgres.ts).
// It runs PaymentsService.releaseAbandoned's real query against PostgreSQL to check which pending
// attempts a new checkout may cancel: only those that existed before it started, never its own key.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { PaymentsService } from '../src/payments/payments.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('release of abandoned payments in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let payments: PaymentsService;
  const cancelled: string[] = [];

  async function attempt(buyer: string, key: string, minutesAgo: number, provider = 'STRIPE') {
    const session = randomUUID();
    await pool.query(`insert into public.checkout_sessions (id, customer_id, idempotency_key) values ($1,$2,$3)`, [session, buyer, key]);
    await pool.query(
      `insert into public.payments (id, customer_id, checkout_session_id, status, provider_code, environment, created_at)
       values ($1,$2,$3,'REQUIRES_ACTION',$4,'LIVE', now() - make_interval(mins => $5))`,
      [randomUUID(), buyer, session, provider, minutesAgo]);
    return session;
  }

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 4 });
    pool.on('error', () => undefined);
    await pool.query(`
      create table public.checkout_sessions (id uuid primary key, customer_id uuid not null, idempotency_key text not null);
      create table public.payments (id uuid primary key, customer_id uuid not null, checkout_session_id uuid, status text not null,
        provider_code text not null, environment text not null, created_at timestamptz not null default now());
      create table public.payment_provider_intents (payment_id uuid, sanitized_metadata jsonb);
    `);
    const db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
    payments = Object.assign(Object.create(PaymentsService.prototype), { db, logger: { warn: () => undefined } }) as PaymentsService;
    jest.spyOn(payments, 'cancelPending').mockImplementation(async (id: string) => { cancelled.push(id); return { status: 'CANCELLED' } as any; });
  });
  afterAll(async () => {
    try { await pool?.end(); } finally { await pg?.stop(); }
  });

  it('cancels only older attempts with another key, never the twin nor a newer attempt', async () => {
    const buyer = randomUUID(), other = randomUUID();
    const old = await attempt(buyer, 'old-key', 30);
    const started = (await pool.query(`select clock_timestamp() - interval '1 minute' as t`)).rows[0].t;
    const twin = await attempt(buyer, 'same-key', 0);     // created by the twin request after this one started
    const newer = await attempt(buyer, 'newer-key', 0);   // another, newer attempt of the same buyer
    const older2 = await attempt(buyer, 'older-key-2', 30);
    const foreign = await attempt(other, 'old-key', 30);  // another buyer's attempt

    cancelled.length = 0;
    await payments.releaseAbandoned(buyer, { keepIdempotencyKey: 'same-key', createdBefore: started });
    expect(cancelled.sort()).toEqual([old, older2].sort());
    expect(cancelled).not.toContain(twin);
    expect(cancelled).not.toContain(newer);
    expect(cancelled).not.toContain(foreign);

    // Without a scope (cart edits) every pending card/PayPal attempt of the buyer is released, as before.
    cancelled.length = 0;
    await payments.releaseAbandoned(buyer);
    expect(cancelled.sort()).toEqual([old, twin, newer, older2].sort());
  });
});
