// Synthetic-only: requires network=none; never mount production credentials.
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/config', () => ({ config: { supabaseUrl: 'https://example.invalid', databaseUrl: 'postgresql://supabase_admin@localhost/c5_tx_test_20261222?host=%2Fvar%2Frun%2Fpostgresql' } }));
import { DbService } from '../src/db/db.service';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AdminAccountingController } from '../src/admin/accounting-periods.controller';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from '../src/auth/auth';
// Test-only identities; JOSE, guard DB and audit are mocked. No JWT, MFA or AppModule.
test('HTTP close, GET and reopen with AuthGuard and synthetic DB', async () => {
    const db = new DbService();
    let app: any;
    let safe = false;
    try {
        const id = await db.one<any>("select current_database() as db, current_user as usr, inet_server_addr() as addr, current_setting('listen_addresses') as listen, current_setting('cron.launch_active_jobs') as cron");
        expect(id).toEqual({ db: 'c5_tx_test_20261222', usr: 'supabase_admin', addr: null, listen: '', cron: 'off' });
        const counts = await db.one<any>("select (select count(*)::int from public.ledger_batches) as batches, (select count(*)::int from public.ledger_entries) as entries, (select count(*)::int from public.nx_accounting_periods where period_month='2025-09-01') as target");
        expect(counts).toEqual({ batches: 0, entries: 0, target: 0 });
        expect((await db.one<any>("select count(*)::int as n from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()")).n).toBe(0);
        safe = true;
        const cfg = { ...DEFAULT_PERIOD_CLOSE, timeZone: 'America/New_York', closeAfterDays: 0, requireSequential: false, excludeTestOrders: false };
        const svc = new AccountingPeriodsService(db, { get: async () => cfg } as any);
        jest.spyOn(svc as any, 'audit').mockResolvedValue(undefined);
        const module = await Test.createTestingModule({ controllers: [AdminAccountingController], providers: [{ provide: AccountingPeriodsService, useValue: svc }, { provide: DbService, useValue: {} }, { provide: APP_GUARD, useClass: AuthGuard }] }).compile();
        app = module.createNestApplication();
        app.use((req: any, _res: any, next: any) => { const role = req.headers['x-test-role']; if (role) req.user = { id: '00000000-0000-4000-8000-000000000001', status: 'ACTIVE', roles: [role], sellers: [] }; next(); });
        app.useGlobalPipes(new ValidationPipe({ transform: true }));
        await app.init();
        const closePath = '/admin/accounting/periods/2025-09/close';
        await request(app.getHttpServer()).post(closePath).send({ note: 'http synthetic' }).expect(401);
        await request(app.getHttpServer()).post(closePath).set('x-test-role', 'CUSTOMER').send({ note: 'http synthetic' }).expect(403);
        expect((await db.one<any>("select count(*)::int as n from public.nx_accounting_periods where period_month='2025-09-01'")).n).toBe(0);
        const closed = (await request(app.getHttpServer()).post(closePath).set('x-test-role', 'ADMIN').send({ note: 'http synthetic' }).expect(201)).body;
        expect(closed.status).toBe('CLOSED');
        const path = '/admin/accounting/periods/2025-09';
        const comparable = await request(app.getHttpServer()).get(path).set('x-test-role', 'ADMIN').query({ comparisonContract: '1' }).expect(200);
        expect(comparable.body).toMatchObject({ status: 'CLOSED', comparisonAvailable: true, differences: [] });
        await request(app.getHttpServer()).get(path).set('x-test-role', 'ADMIN').expect(200);
        const changed = await db.tx(async c => c.query("update public.nx_accounting_periods set snapshot = snapshot - 'comparisonCriteria' where period_month = '2025-09-01' and close_note = 'http synthetic' and status = 'CLOSED'"));
        expect(changed.rowCount).toBe(1);
        await request(app.getHttpServer()).get(path).set('x-test-role', 'ADMIN').expect(409);
        const legacy = await request(app.getHttpServer()).get(path).set('x-test-role', 'ADMIN').query({ comparisonContract: '1' }).expect(200);
        expect(legacy.body).toMatchObject({ status: 'CLOSED', comparisonAvailable: false, differences: [] });
        const reopenPath = path + '/reopen';
        await request(app.getHttpServer()).post(reopenPath).send({ note: 'http reopen synthetic' }).expect(401);
        await request(app.getHttpServer()).post(reopenPath).set('x-test-role', 'CUSTOMER').send({ note: 'http reopen synthetic' }).expect(403);
        expect((await db.one<any>("select status from public.nx_accounting_periods where period_month='2025-09-01' and close_note='http synthetic'")).status).toBe('CLOSED');
        const reopened = (await request(app.getHttpServer()).post(reopenPath).set('x-test-role', 'ADMIN').send({ note: 'http reopen synthetic' }).expect(201)).body;
        expect(reopened.status).toBe('REOPENED');
        expect(await db.one<any>("select status, close_note, reopen_note from public.nx_accounting_periods where period_month='2025-09-01'")).toMatchObject({ status: 'REOPENED', close_note: 'http synthetic', reopen_note: 'http reopen synthetic' });
        const afterReopen = (await request(app.getHttpServer()).get(path).set('x-test-role', 'ADMIN').expect(200)).body;
        expect(afterReopen.status).toBe('REOPENED');

    } finally { try { if (app) await app.close(); } finally { try { if (safe) await db.tx(async c => c.query("delete from public.nx_accounting_periods where period_month = '2025-09-01' and close_note = 'http synthetic'")); } finally { await db.onModuleDestroy(); } } }
}, 120000);