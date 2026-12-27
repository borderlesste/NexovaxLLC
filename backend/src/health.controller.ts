import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/auth';
import { DbService } from './db/db.service';
import { HealthService } from './health.service';
import { SupabaseAdminService } from './storage/supabase-admin.service';

const TTL_MS = 60_000;

@Controller('health')
export class HealthController {
  private cache?: { at: number; data: any };
  private pending?: Promise<any>;

  constructor(
    private readonly db: DbService,
    private readonly supa: SupabaseAdminService,
    private readonly checks: HealthService,
  ) {}

  @Public()
  @Get()
  async health() {
    const started = Date.now();
    let database = 'down';
    try {
      await this.db.one('select 1 as ok');
      database = 'up';
    } catch {}
    return { status: database === 'up' ? 'ok' : 'degraded', database, storage: this.supa.enabled ? 'configured' : 'not_configured', latencyMs: Date.now() - started };
  }

  /**
   * Public status of the main services ("Estado de la plataforma"): each one is actually checked,
   * cached for a minute so the page can't be used to hammer the providers. No internals are exposed.
   */
  @Public()
  @Get('services')
  async services() {
    if (this.cache && Date.now() - this.cache.at < TTL_MS) return this.cache.data;
    this.pending ??= this.checks.check().then(({ detail: _internal, ...data }) => {
      this.cache = { at: Date.now(), data };
      return data;
    }).finally(() => (this.pending = undefined));
    return this.pending;
  }
}
