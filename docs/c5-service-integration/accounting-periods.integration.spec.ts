import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { Client } from 'pg';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';

test('offline service with PostgreSQL, rolled back', async () => {
    const c = new Client({ host: '/var/run/postgresql', user: 'supabase_admin', database: 'c5_service_test' });
    await c.connect();
    try {
        const identity = (await c.query("select current_database() as db, current_user as usr, inet_server_addr() as addr, current_setting('listen_addresses') as listen, current_setting('cron.launch_active_jobs') as cron")).rows[0];
        expect(identity).toEqual({ db: 'c5_service_test', usr: 'supabase_admin', addr: null, listen: '', cron: 'off' });
        const counts = (await c.query('select (select count(*)::int from public.nx_accounting_periods) as periods, (select count(*)::int from public.ledger_batches) as batches, (select count(*)::int from public.ledger_entries) as entries')).rows[0];
        expect(counts).toEqual({ periods: 0, batches: 0, entries: 0 });
        await c.query('BEGIN');
        const cfg = { ...DEFAULT_PERIOD_CLOSE, timeZone: 'America/New_York', closeAfterDays: 0, requireSequential: false, excludeTestOrders: false };
        const one = async (s: string, p: any[] = []) => (await c.query(s, p)).rows[0] ?? null;
        const many = async (s: string, p: any[] = []) => (await c.query(s, p)).rows;
        const exec = async (s: string, p: any[] = []) => (await c.query(s, p)).rowCount;
        const db: any = { one, many, exec, tx: async (f: any) => f(c) };
        const svc = new AccountingPeriodsService(db, { get: async () => cfg } as any);
        jest.spyOn(svc as any, 'audit').mockResolvedValue(undefined);
        const result = await svc.close({ id: '00000000-0000-4000-8000-000000000001' } as any, '2026-11');
        const saved = (await c.query("select * from public.nx_accounting_periods where period_month = '2026-11-01'")).rows[0];
        expect(saved.snapshot.comparisonCriteria).toEqual({ version: 1, excludeTestOrdersEffective: false });
        expect(result.comparisonAvailable).toBe(true);
        expect(result.differences).toEqual([]);
        expect(saved.starts_at.toISOString()).toBe('2026-11-01T04:00:00.000Z');
        expect(saved.ends_at.toISOString()).toBe('2026-12-01T05:00:00.000Z');
        cfg.excludeTestOrders = true;
        await c.query("update public.nx_accounting_periods set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where period_month = '2026-11-01'");
        const changed = await svc.trialBalance('2026-11');
        expect(changed.from.toISOString()).toBe('2026-11-01T05:00:00.000Z');
        expect(changed.to.toISOString()).toBe('2026-12-01T06:00:00.000Z');
        expect(changed.comparisonAvailable).toBe(true);
        await c.query("update public.nx_accounting_periods set snapshot = snapshot - 'comparisonCriteria' where period_month = '2026-11-01'");
        const legacy = await svc.trialBalance('2026-11');
        expect(legacy.comparisonAvailable).toBe(false);
        expect(legacy.differences).toEqual([]);
        cfg.excludeTestOrders = false;
        await c.query("insert into public.currencies(code, name, decimal_places, is_active) values ('XTS', 'C5 test', 2, true)");
        await c.query("insert into public.ledger_account_definitions(code, account_class, normal_side, owner_scope, description) values ('C5D','ASSET','DEBIT','PLATFORM','C5 debit'), ('C5C','LIABILITY','CREDIT','PLATFORM','C5 credit')");
        await c.query("insert into public.ledger_accounts(id, definition_code, currency_code) values ('00000000-0000-4000-8000-000000000011','C5D','XTS'), ('00000000-0000-4000-8000-000000000012','C5C','XTS')");
        await c.query("insert into public.ledger_batches(id, batch_type, currency_code, source_type, idempotency_key) values ('00000000-0000-4000-8000-000000000021','C5_TEST','XTS','C5_TEST','c5-service-test')");
        await c.query("insert into public.ledger_entries(batch_id, line_number, account_id, currency_code, side, amount, entry_key) values ('00000000-0000-4000-8000-000000000021',1,'00000000-0000-4000-8000-000000000011','XTS','DEBIT',12.34,'c5-d'), ('00000000-0000-4000-8000-000000000021',2,'00000000-0000-4000-8000-000000000012','XTS','CREDIT',12.34,'c5-c')");
        await c.query("select public.post_ledger_batch('00000000-0000-4000-8000-000000000021')");
        const month = (await c.query("select to_char(current_timestamp at time zone 'America/New_York', 'YYYY-MM') as month")).rows[0].month;
        const open = await svc.trialBalance(month);
        expect(open.status).toBe('OPEN');
        expect(open.rows.find((r: any) => r.code === 'C5D')).toMatchObject({ currency: 'XTS', opening: '0.00', debits: '12.34', credits: '0.00', closing: '12.34' });
        expect(open.rows.find((r: any) => r.code === 'C5C')).toMatchObject({ currency: 'XTS', opening: '0.00', debits: '0.00', credits: '12.34', closing: '-12.34' });
        expect(open.currencies.find((r: any) => r.currency === 'XTS')?.balanced).toBe(true);
        // Synthetic snapshot and bounds test readback, not a real close with movements.
        const closedSnapshot = { rows: open.rows, comparisonCriteria: { version: 1, excludeTestOrdersEffective: false } };
        await c.query("update public.nx_accounting_periods set starts_at = $1, ends_at = $2, snapshot = $3::jsonb where period_month = '2026-11-01'", [open.from, open.to, JSON.stringify(closedSnapshot)]);
        const populatedClosed = await svc.trialBalance('2026-11');
        expect(populatedClosed.comparisonAvailable).toBe(true);
        expect(populatedClosed.from.toISOString()).toBe(open.from.toISOString());
        expect(populatedClosed.to.toISOString()).toBe(open.to.toISOString());
        expect(populatedClosed.differences).toEqual([]);
        const amendedSnapshot = { ...closedSnapshot, rows: open.rows.map((r: any) => r.code === 'C5D' ? { ...r, debits: '0.00' } : r) };
        await c.query("update public.nx_accounting_periods set snapshot = $1::jsonb where period_month = '2026-11-01'", [JSON.stringify(amendedSnapshot)]);
        const mismatch = await svc.trialBalance('2026-11');
        expect(mismatch.differences).toEqual([{ code: 'C5D', currency: 'XTS', snapshot: '12.34', live: '12.34' }]);
    // Advance only the service clock, not the database or the posted batch.
    const futureNow = Date.now() + 40 * 86_400_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(futureNow);
    let actualClose: any;
    try { actualClose = await svc.close({ id: '00000000-0000-4000-8000-000000000001' } as any, month); } finally { clock.mockRestore(); }
            expect(actualClose.status).toBe('CLOSED');
        expect(actualClose.rows.find((r: any) => r.code === 'C5D')).toMatchObject({ currency: 'XTS', opening: '0.00', debits: '12.34', credits: '0.00', closing: '12.34' });
        expect(actualClose.currencies.find((r: any) => r.currency === 'XTS').balanced).toBe(true);
    const actualReadback = await svc.trialBalance(month);
        expect(actualReadback.comparisonAvailable).toBe(true);
        expect(actualReadback.differences).toEqual([]);
        expect(actualReadback.rows.find((r: any) => r.code === 'C5D')).toMatchObject({ currency: 'XTS', opening: '0.00', debits: '12.34', credits: '0.00', closing: '12.34' });
        // Corrupt only the synthetic snapshot inside the rolled-back transaction.
        const actualSnapshot = (await c.query('select snapshot from public.nx_accounting_periods where period_month = $1::date', [month + '-01'])).rows[0].snapshot;
        expect(actualSnapshot.rows.length).toBeGreaterThan(0);
        for (const field of ['closing', 'debits', 'credits']) {
            const corrupt = { ...actualSnapshot, rows: actualSnapshot.rows.map((r: any, i: number) => i === 0 ? { ...r, [field]: 'not-money' } : r) };
            await c.query('update public.nx_accounting_periods set snapshot = $1::jsonb where period_month = $2::date', [JSON.stringify(corrupt), month + '-01']);
            const read = await svc.trialBalance(month);
            expect(read.comparisonAvailable).toBe(false);
            expect(read.differences).toEqual([]);
        }
    } finally { try { await c.query('ROLLBACK'); } finally { await c.end(); } }

})