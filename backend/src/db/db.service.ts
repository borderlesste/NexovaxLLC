import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../config';
import { translateDbError } from '../common/errors';

// Keep NUMERIC as string (exact money), BIGINT as string; parse INT8 counts explicitly.
types.setTypeParser(1700, (v) => v); // numeric
types.setTypeParser(20, (v) => v); // int8

/**
 * TLS for the database connection. The server certificate is always verified
 * against a pinned CA (Supabase Root 2021 CA by default, or `DATABASE_CA_FILE`).
 * Only local, non-production development may opt out with DATABASE_SSL_INSECURE=true.
 */
function databaseSsl(url: string | undefined): PoolConfigSsl {
  const host = (() => {
    try {
      return new URL(url ?? '').hostname;
    } catch {
      return '';
    }
  })();
  if (['localhost', '127.0.0.1', '::1'].includes(host) && process.env.DATABASE_SSL !== 'require') return false;
  const prod = process.env.NODE_ENV === 'production';
  if (process.env.DATABASE_SSL_INSECURE === 'true') {
    if (prod) throw new Error('DATABASE_SSL_INSECURE is not allowed in production');
    return { rejectUnauthorized: false };
  }
  const caFile = process.env.DATABASE_CA_FILE?.trim() || resolve(__dirname, '../../certs/supabase-root-2021.crt');
  if (!existsSync(caFile)) throw new Error(`Database CA certificate not found: ${caFile}`);
  return { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true };
}
type PoolConfigSsl = false | { ca?: string; rejectUnauthorized: boolean };

export type Queryable = Pick<PoolClient, 'query'>;

@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);
  readonly pool: Pool;

  constructor() {
    this.pool = new Pool({
      // TLS (with certificate verification) is configured below; a `sslmode` URL parameter would override it in node-pg.
      connectionString: config.databaseUrl?.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, ''),
      max: Number(process.env.DB_POOL_MAX ?? 8),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ssl: databaseSsl(config.databaseUrl),
    });
    this.pool.on('error', (err) => this.logger.error(`pg pool error: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  async many<T extends QueryResultRow = any>(sql: string, params: unknown[] = [], client?: Queryable): Promise<T[]> {
    try {
      const res = await (client ?? this.pool).query<T>(sql, params as any[]);
      return res.rows;
    } catch (e) {
      throw translateDbError(e);
    }
  }

  async one<T extends QueryResultRow = any>(sql: string, params: unknown[] = [], client?: Queryable): Promise<T | null> {
    const rows = await this.many<T>(sql, params, client);
    return rows[0] ?? null;
  }

  async exec(sql: string, params: unknown[] = [], client?: Queryable): Promise<number> {
    try {
      const res = await (client ?? this.pool).query(sql, params as any[]);
      return res.rowCount ?? 0;
    } catch (e) {
      throw translateDbError(e);
    }
  }

  /**
   * Runs `fn` inside a savepoint of the open transaction `c`. A failure rolls back only
   * the savepoint (the transaction stays usable) and returns `undefined`.
   */
  async optional<T>(c: PoolClient, fn: () => Promise<T>): Promise<T | undefined> {
    const name = `sp_${Math.random().toString(36).slice(2, 10)}`;
    await c.query(`savepoint ${name}`);
    try {
      const out = await fn();
      await c.query(`release savepoint ${name}`);
      return out;
    } catch (e: any) {
      await c.query(`rollback to savepoint ${name}`);
      this.logger.warn(`optional step skipped: ${e?.message ?? e}`);
      return undefined;
    }
  }

  /**
   * Durable single-flight claim for a non-idempotent external call (e.g. buying a label). Returns the token of
   * this claim, or null when another request holds a fresh one. Renewing and releasing need the token: whoever
   * lost a stale claim to somebody else can't touch the new owner's.
   */
  async claim(key: string, staleMinutes = 15): Promise<string | null> {
    const r = await this.one<{ token: string }>(
      `insert into public.nx_purchase_claims (claim_key) values ($1)
       on conflict (claim_key) do update set claimed_at = now()
        where nx_purchase_claims.claimed_at < now() - make_interval(mins => $2::int)
       returning claimed_at::text as token`,
      [key, staleMinutes],
    );
    return r?.token ?? null;
  }

  /** Keeps a claim fresh during long work. Returns its new token, or null when it is no longer ours. */
  async renewClaim(key: string, token: string): Promise<string | null> {
    const r = await this.one<{ token: string }>(
      `update public.nx_purchase_claims set claimed_at = clock_timestamp() where claim_key = $1 and claimed_at = $2::timestamptz returning claimed_at::text as token`,
      [key, token],
    );
    return r?.token ?? null;
  }

  async releaseClaim(key: string, token: string) {
    await this.exec(`delete from public.nx_purchase_claims where claim_key = $1 and claimed_at = $2::timestamptz`, [key, token]).catch(() => undefined);
  }

  /** Runs `fn` inside a single transaction; rolls back on any error. */
  async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw translateDbError(e);
    } finally {
      client.release();
    }
  }
}
