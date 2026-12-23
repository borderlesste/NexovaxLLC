// Shared by the PostgreSQL suites of the monthly close: a throwaway database with the ledger tables and the close.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { AccountingPeriodsService } from '../../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE } from '../../src/admin/period-close-settings';
import { DbService } from '../../src/db/db.service';
import { startDisposablePostgres } from './disposable-postgres';

const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
export const migration = (name: string) => read(`../../../supabase/migrations/${name}.sql`);

export async function startLedgerClose() {
  const pg = await startDisposablePostgres();
  const pool = new Pool({ ...pg.connection, max: 6 });
  pool.on('error', () => undefined);
  await pool.query(read('../fixtures/ledger-close-postgres.sql'));
  // Without its grants: roles belong to the whole server, which other suites share.
  await pool.query(migration('20261210090000_nexovax_accounting_periods').replace(/^(grant|revoke) .*;$/gm, ''));
  // The guards of a closed month, as in production. The migration wants to see the entry guard of the base schema first.
  await pool.query(`create function public.enforce_ledger_entry_draft_batch() returns trigger language plpgsql as $$ declare v_batch_ids uuid[]; begin return new; end $$`);
  await pool.query(migration('20261222010000_nexovax_accounting_period_guards'));
  const db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
  const rules = { ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 5, requireSequential: false };
  const service = new AccountingPeriodsService(db, { get: async () => rules } as any);
  const admin: any = { id: randomUUID(), roles: ['ADMIN'] };

  return {
    pool, service, admin, rules,
    /** A balanced batch of `amount`, posted at `at` (or left as a draft). */
    async batch(at: string, amount: number, status = 'POSTED') {
      const id = randomUUID();
      await pool.query(`insert into public.ledger_batches (id, status, posted_at, debit_total) values ($1,'DRAFT',$2,$3)`, [id, at, amount]);
      await pool.query(
        `insert into public.ledger_entries (batch_id, account_id, side, amount)
         select $1, id, case definition_code when 'BANK_CASH' then 'DEBIT' else 'CREDIT' end, $2::numeric from public.ledger_accounts`, [id, amount]);
      if (status !== 'DRAFT') await pool.query(`update public.ledger_batches set status = $2 where id = $1`, [id, status]);
      return id;
    },
    audit: (mode: 'ok' | 'fail' | 'wait') => pool.query('update public.test_audit_mode set mode = $1', [mode]),
    audited: async () => (await pool.query('select actor, action, entity_ref, meta from public.test_audit')).rows,
    period: async (month: string) => (await pool.query(`select * from public.nx_accounting_periods where period_month = ($1 || '-01')::date`, [month])).rows[0] ?? null,
    /** Resolves once some connection of this database is waiting for an advisory lock. */
    async someoneWaits() {
      for (let i = 0; i < 200; i++) {
        const r = await pool.query(`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
        if (r.rows[0].n > 0) return;
        await new Promise((ok) => setTimeout(ok, 25));
      }
      throw new Error('nobody is waiting for the lock');
    },
    async reset() {
      await pool.query('delete from public.nx_accounting_periods');
      await pool.query('delete from public.ledger_batches');
      await pool.query('delete from public.test_audit');
      await pool.query(`update public.test_audit_mode set mode = 'ok'`);
    },
    async stop() { try { await pool.end(); } finally { await pg.stop(); } },
  };
}
export type LedgerClose = Awaited<ReturnType<typeof startLedgerClose>>;
