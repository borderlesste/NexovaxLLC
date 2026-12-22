// Synthetic-only: requires network=none; never mount production credentials.
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/config', () => ({ config: { databaseUrl: 'postgresql://supabase_admin@localhost/c5_tx_test_20261222?host=%2Fvar%2Frun%2Fpostgresql' } }));
import { DbService } from '../src/db/db.service';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';
test('real DbService transactions on isolated synthetic schema only', async () => {
    const db = new DbService();
    try {
    const id = await db.one<any>("select current_database() as db, current_user as usr, inet_server_addr() as addr, current_setting('listen_addresses') as listen, current_setting('cron.launch_active_jobs') as cron");
    expect(id).toEqual({ db: 'c5_tx_test_20261222', usr: 'supabase_admin', addr: null, listen: '', cron: 'off' });
    const counts = await db.one<any>('select (select count(*)::int from public.nx_accounting_periods) as periods, (select count(*)::int from public.ledger_batches) as batches, (select count(*)::int from public.ledger_entries) as entries');
    expect(counts).toEqual({ periods: 0, batches: 0, entries: 0 });
    const cfg = { ...DEFAULT_PERIOD_CLOSE, timeZone: 'America/New_York', closeAfterDays: 0, requireSequential: false, excludeTestOrders: false };
    const svc = new AccountingPeriodsService(db, { get: async () => cfg } as any);
    jest.spyOn(svc as any, 'audit').mockResolvedValue(undefined);
    const admin = { id: '00000000-0000-4000-8000-000000000001' } as any;
    const closed = await svc.close(admin, '2026-11', 'synthetic close');
    expect(closed.status).toBe('CLOSED');
    const saved = await db.one<any>("select status, close_note from public.nx_accounting_periods where period_month = '2026-11-01'");
    expect(saved).toEqual({ status: 'CLOSED', close_note: 'synthetic close' });
    await expect(svc.close(admin, '2026-11', 'duplicate close')).rejects.toThrow();
    let touched = false;
    await expect(db.tx(async (c) => { const r = await c.query("update public.nx_accounting_periods set close_note = 'rollback changed' where period_month = '2026-11-01'"); touched = r.rowCount === 1; throw new Error('probe-rollback'); })).rejects.toThrow('probe-rollback');
    expect(touched).toBe(true);
    const afterRollback = await db.one<any>("select status, close_note from public.nx_accounting_periods where period_month = '2026-11-01'");
    expect(afterRollback).toEqual(saved);
    await svc.reopen(admin, '2026-11', 'synthetic reopen');
    const reopened = await db.one<any>("select status, reopen_note from public.nx_accounting_periods where period_month = '2026-11-01'");
    expect(reopened).toEqual({ status: 'REOPENED', reopen_note: 'synthetic reopen' });
    } finally { await db.onModuleDestroy(); }

}, 120000);