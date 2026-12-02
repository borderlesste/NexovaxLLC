import { Logger } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { DbService } from '../db/db.service';

type StorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/** One upsert per request: a new window starts when the previous one is over. */
const INCREMENT_SQL = `
  insert into public.nx_rate_limits as r (key, throttler, hits, window_ends_at)
  values ($1, $2, 1, now() + $3::int * interval '1 millisecond')
  on conflict (key, throttler) do update
     set hits = case when r.window_ends_at <= now() then 1 else r.hits + 1 end,
         window_ends_at = case when r.window_ends_at <= now() then excluded.window_ends_at else r.window_ends_at end
  returning hits, greatest(0, extract(epoch from (window_ends_at - now())) * 1000)::bigint as ttl_ms`;

const SWEEP_EVERY_MS = 10 * 60_000;

/**
 * Rate-limit counters shared by every API instance (RATE_LIMIT_STORE=postgres), kept in the unlogged
 * table public.nx_rate_limits. Fixed window per client and limit: past the limit, requests are refused
 * until the window ends. If Postgres can't answer, this instance falls back to its own in-memory
 * counters, so a database hiccup never turns into refused requests.
 */
export class PgThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger('RateLimits');
  private readonly local = new ThrottlerStorageService();
  private lastWarn = 0;
  private lastSweep = Date.now();

  constructor(private readonly db: Pick<DbService, 'one' | 'exec'>) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<StorageRecord> {
    let row: { hits: number | string; ttl_ms: number | string } | null;
    try {
      row = await this.db.one<{ hits: number | string; ttl_ms: number | string }>(INCREMENT_SQL, [key, throttlerName, Math.max(1, Math.round(ttl))]);
    } catch (e: any) {
      if (Date.now() - this.lastWarn > 60_000) {
        this.lastWarn = Date.now();
        this.logger.warn(`Shared rate limits unavailable, counting on this instance: ${e?.message ?? e}`);
      }
      return this.local.increment(key, ttl, limit, blockDuration, throttlerName);
    }
    this.sweep();
    const hits = Number(row!.hits);
    const seconds = Math.ceil(Number(row!.ttl_ms) / 1000);
    const blocked = hits > limit;
    return { totalHits: hits, timeToExpire: seconds, isBlocked: blocked, timeToBlockExpire: blocked ? seconds : 0 };
  }

  /** Drops finished windows now and then (any instance may do it; deleting twice is harmless). */
  private sweep() {
    if (Date.now() - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = Date.now();
    this.db.exec(`delete from public.nx_rate_limits where window_ends_at < now() - interval '1 minute'`).catch(() => undefined);
  }
}
