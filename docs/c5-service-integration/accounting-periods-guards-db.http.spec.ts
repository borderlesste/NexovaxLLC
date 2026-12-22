// Synthetic-only: run with guards-service.sh (network=none, disposable clone with migration 20261222010000 applied).
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/config', () => ({ config: { supabaseUrl: 'https://example.invalid', databaseUrl: `postgresql://supabase_admin@localhost/${process.env.C5_DB}?host=%2Fvar%2Frun%2Fpostgresql` } }));
import { APP_GUARD } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AdminAccountingController } from '../src/admin/accounting-periods.controller';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';
import { AuthGuard } from '../src/auth/auth';
import { DbService } from '../src/db/db.service';

const HEAD_BACKEND = process.env.C5_BACKEND === 'head';
const db = new DbService();
let app: any;
let month: string;

const post = (n: number, c?: any) => db.exec(`select public.post_ledger_batch(md5('s' || $1::text)::uuid)`, [n], c);
const http = (method: 'get' | 'post', path = '', body?: object) =>
  request(app.getHttpServer())[method](`/admin/accounting/periods/${month}${path}`).query(method === 'get' ? { comparisonContract: '1' } : {}).set('x-test-role', 'ADMIN').send(body);
const debits = (tb: any) => tb.rows.find((r: any) => r.code === 'C5D')?.debits;

beforeAll(async () => {
  const id = await db.one<any>(`select current_database() as db, inet_server_addr() as addr, current_setting('listen_addresses') as listen, (select count(*)::int from public.ledger_batches) as batches,
    to_regprocedure('public.nx_guard_payment_classification()') is not null as migrated, to_char(now() at time zone 'America/New_York', 'YYYY-MM') as month`);
  expect(id).toMatchObject({ db: expect.stringMatching(/^c5_service_check_/), addr: null, listen: '', batches: 0, migrated: true });
  month = id.month;
  await db.exec(`insert into public.currencies(code, name, decimal_places, is_active) values ('XTS', 'C5 test', 2, true)`);
  await db.exec(`insert into public.ledger_account_definitions(code, account_class, normal_side, owner_scope, description) values ('C5D','ASSET','DEBIT','PLATFORM','C5'), ('C5C','LIABILITY','CREDIT','PLATFORM','C5')`);
  await db.exec(`insert into public.ledger_accounts(id, definition_code, currency_code) values (md5('d')::uuid,'C5D','XTS'), (md5('c')::uuid,'C5C','XTS')`);
  await db.exec(`insert into public.ledger_batches(id, batch_type, currency_code, source_type, idempotency_key) select md5('s'||n)::uuid,'C5_TEST','XTS','C5_TEST','s'||n from generate_series(1,3) n`);
  await db.exec(`insert into public.ledger_entries(batch_id, line_number, account_id, currency_code, side, amount, entry_key)
    select md5('s'||n)::uuid, l, md5(a)::uuid, 'XTS', s, 10, n||a from generate_series(1,3) n, (values (1,'d','DEBIT'),(2,'c','CREDIT')) x(l,a,s)`);

  const cfg = { ...DEFAULT_PERIOD_CLOSE, timeZone: 'America/New_York', closeAfterDays: 0 };
  const svc = new AccountingPeriodsService(db, { get: async () => cfg } as any);
  jest.spyOn(svc as any, 'audit').mockResolvedValue(undefined);
  // Only the "month has ended" check of the service moves; PostgreSQL keeps the real time.
  const future = Date.now() + 40 * 86_400_000;
  const checks = (svc as any).checks.bind(svc);
  jest.spyOn(svc as any, 'checks').mockImplementation(async (...a: any[]) => {
    const r = await checks(...a);
    return { ...r, ended: r.closableFrom.getTime() <= future };
  });
  const module = await Test.createTestingModule({ controllers: [AdminAccountingController], providers: [{ provide: AccountingPeriodsService, useValue: svc }, { provide: DbService, useValue: {} }, { provide: APP_GUARD, useClass: AuthGuard }] }).compile();
  app = module.createNestApplication();
  app.use((req: any, _res: any, next: any) => { req.user = { id: '00000000-0000-4000-8000-000000000001', status: 'ACTIVE', roles: [req.headers['x-test-role']], sellers: [] }; next(); });
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
  await app.init();
}, 60_000);
afterAll(async () => { await app?.close(); await db.onModuleDestroy(); });

test(`${HEAD_BACKEND ? 'HEAD' : 'local'} backend on the migrated database`, async () => {
  await post(1);
  const closed = await http('post', '/close', {}).expect(201);
  expect(closed.body.status).toBe('CLOSED');
  expect(debits(closed.body)).toBe('10.00');

  // Closed month: the API gets a 409 with the domain code, and the balance does not move.
  await expect(post(2)).rejects.toMatchObject({ status: 409, response: { code: 'ACCOUNTING_PERIOD_CLOSED' } });
  const read = await http('get').expect(200);
  expect(read.body).toMatchObject({ status: 'CLOSED', differences: [] });
  if (HEAD_BACKEND) expect(read.body).not.toHaveProperty('comparisonAvailable');
  else expect(read.body.comparisonAvailable).toBe(true);

  await http('post', '/reopen', { note: 'reapertura sintetica' }).expect(201);
  await post(2);

  // A close requested while a batch is being posted waits for it and includes it in the snapshot.
  let committed = false;
  let release!: () => void;
  let posted!: () => void;
  const isPosted = new Promise<void>((r) => (posted = r));
  const hold = new Promise<void>((r) => (release = r));
  const posting = db.tx(async (c: any) => { await post(3, c); posted(); await hold; }).then(() => { committed = true; });
  await isPosted;
  let closedBeforeCommit = false;
  const closing = http('post', '/close', {}).then((r: any) => { closedBeforeCommit = !committed; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waiting = await db.one<any>(`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
  expect(waiting.n).toBe(1);
  release();
  await posting;
  const second = await closing;
  expect(closedBeforeCommit).toBe(false);
  expect(second.status).toBe(201);
  const snapshot = (await db.one<any>(`select snapshot from public.nx_accounting_periods where period_month = ($1 || '-01')::date`, [month]))!.snapshot;
  expect(debits(snapshot)).toBe('30.00');
  expect((await http('get').expect(200)).body.differences).toEqual([]);
}, 60_000);
