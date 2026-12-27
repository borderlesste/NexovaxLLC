import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { hostname } from 'node:os';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { ShippoService } from '../shipping/shippo.service';
import { HealthService, ServiceState, SLOW_MS, timed } from '../health.service';
import { config } from '../config';
import { CapacitySettings } from './capacity-settings';
import { DEFAULT_PERIOD_CLOSE } from '../admin/period-close-settings';
import { failingNotice, increaseNotice, LAST_MAIL_NOTE, LocalizedNotice, quotaNotice, recoveredNotice, restartNotice, WeeklyData, weeklySummary } from './capacity-notices';
import { CapacityState, JUDGED_BY_PEAK, nextState, percentOf, ResourceCode, RESOURCES, resourceState, ServiceCode, startReason, StoredState, Subject, weeklyDue } from './capacity-state';
import { ServerMeter } from './server-meter';

const TICK_MS = 15_000;
const SAMPLE_MS = 5 * 60_000;
const START_DELAY_MS = 20_000;
/** A page opened between two checks shows the last one; older than this, it is measured again. */
const FRESH_MS = 6 * 60_000;
/** The checks run every 5 minutes: with none in this time, the scheduled tasks are stopped. */
const STALLED_MINUTES = 20;
const HOUR_MS = 3_600_000;
const MB = 1024 * 1024;
const GB = 1024 * MB;
/** A website that answers this slowly is not down, but buyers notice. */
const SLOW_WEB_MS = 8000;
/** A failed run of a task is retried on its next turn: only repeated failures count. */
const JOB_FAILURES = 2;
/** A sign of life once a minute (every fourth tick, which can come a little early). */
const BEAT_MS = 55_000;
const WEEK_DAYS = 7;

/** Which switch decides whether each kind of alert is e-mailed. */
const MAIL_SWITCH = { failure: 'emailAlerts', recovered: 'emailRecovered', increase: 'emailIncrease' } as const;

type ServiceCheck = { code: ServiceCode; state: CapacityState; reason?: string; names?: string[] };
type Database = { databaseBytes: number; connections: number; maxConnections: number; fileBytes: number; files: number };
type Measurement = { at: number; database: Database | null; emails: { day: number; month: number } | null; services: ServiceCheck[] };
type Resource = { code: ResourceCode; used: number | null; limit: number | null };
type Seen = { subject: Subject; state: CapacityState; percent: number | null };

/**
 * Admin → Capacidad: what fails, what is healthy and what needs more resources.
 *
 * The server's memory and processor are read by each running API every 15 seconds; the scheduled task `checkCapacity`
 * measures the database, the e-mails and the services every 5 minutes, records changes of state and warns the
 * administrators. It only advises: it never changes a plan nor buys anything.
 */
@Injectable()
export class CapacityService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CapacityService.name);
  private readonly meter = new ServerMeter();
  private readonly instance = hostname().slice(0, 120);
  private readonly startedAt = Date.now();
  private timer?: NodeJS.Timeout;
  /** Processor time at each of the last ticks (one minute). */
  private ticks: { at: number; seconds: number }[] = [];
  private window = { at: Date.now(), seconds: 0, peakMb: 0 };
  private savedPeakMb = 0;
  private last?: Measurement;
  private measuring?: Promise<Measurement>;
  private installed = false;
  private hourlyAt = 0;
  private failedWrites = 0;
  private beatAt = 0;
  private beating = false;
  private readonly cleanJobs = new Map<string, number>();
  /** Already done by this process: the e-mails themselves go out once, whoever sends them. */
  private quotaDay = '';
  private weekDate = '';

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly health: HealthService,
    private readonly shippo: ShippoService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const m = this.meter.memory();
    const c = this.meter.cpu();
    this.logger.log(`capacity: memory ${Math.round(m.usedMb)} of ${m.limitMb === null ? '?' : Math.round(m.limitMb)} MB (${m.source}), processor ${c.cores ?? '?'} cores (${c.source})`);
    this.ticks = [{ at: Date.now(), seconds: c.seconds }];
    this.window = { at: Date.now(), seconds: c.seconds, peakMb: m.usedMb };
    if (process.env.DISABLE_JOBS === 'true') return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.logger.warn(`capacity: ${e?.message ?? e}`)), TICK_MS);
    this.timer.unref();
    if (process.env.NODE_ENV === 'production')
      setTimeout(() => void this.recordStart().catch((e) => this.logger.warn(`capacity start: ${e?.message ?? e}`)), START_DELAY_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** The tables exist (migration 20261227210000). Until then the page shows the values of the moment only. */
  private async ready(): Promise<boolean> {
    if (this.installed) return true;
    const r = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_capacity_samples') is not null and to_regclass('public.nx_capacity_jobs') is not null as ok`).catch(() => null);
    this.installed = !!r?.ok;
    return this.installed;
  }

  // ---- the server's own memory and processor ---------------------------------------------------------------------

  async tick(now = Date.now()) {
    const s = await this.settings.get('platform.capacity');
    const m = this.meter.memory();
    const c = this.meter.cpu();
    this.ticks = [...this.ticks.slice(-4), { at: now, seconds: c.seconds }];
    this.window.peakMb = Math.max(this.window.peakMb, m.usedMb);
    if (!s.enabled) return;
    await this.beat(s, now);
    const limit = m.limitMb ?? s.limits.serverMemoryMb;
    const due = now - this.window.at >= SAMPLE_MS;
    // Close to the limit the server can be stopped at any moment: the new peak is written at once, not with the next sample.
    const urgent = (percentOf(this.window.peakMb, limit) ?? 0) >= s.increasePercent && this.window.peakMb > this.savedPeakMb * 1.02;
    if (!due && !urgent) return;
    if (!(await this.ready())) return;
    const peakMb = this.window.peakMb;
    const cores = c.cores ?? s.limits.serverCpu;
    const busy = Math.max(0, c.seconds - this.window.seconds) / Math.max(1, (now - this.window.at) / 1000);
    try {
      await this.save('MEMORY', peakMb, limit);
      this.savedPeakMb = peakMb;
      if (due) {
        await this.save('CPU', busy, cores);
        this.window = { at: now, seconds: c.seconds, peakMb: m.usedMb };
        this.savedPeakMb = 0;
      }
      this.failedWrites = 0;
    } catch (e: any) {
      // Without the database there is no bell and no history: Sentry is the only one that can tell.
      if (++this.failedWrites === 4) Sentry.captureMessage('Capacity: the database is not answering', { level: 'error', fingerprint: ['capacity', 'DATABASE'] });
      throw e;
    }
  }

  /**
   * Sign of life: one row that every running API touches once a minute. Whoever finds it old records an outage: until
   * then no server was running, or none reached the database. A new version leaves no gap, because its server starts
   * before the previous one stops. Times with the measuring switched off do not count.
   */
  private async beat(s: CapacitySettings, now: number) {
    if (now - this.beatAt < BEAT_MS || !(await this.ready())) return;
    this.beatAt = now;
    try {
      if (!this.beating) await this.db.exec(`insert into public.nx_capacity_states (subject, state) values ('ALIVE', 'OK') on conflict (subject) do nothing`);
      this.beating = true;
      await this.db.exec(
        `with p as (select updated_at from public.nx_capacity_states where subject = 'ALIVE' for update),
              u as (update public.nx_capacity_states x set updated_at = clock_timestamp() from p where x.subject = 'ALIVE' returning p.updated_at as a, x.updated_at as b)
         insert into public.nx_capacity_events (occurred_at, kind, subject, detail)
         select a, 'START', 'MEMORY', jsonb_build_object('reason', 'OUTAGE', 'minutes', round(extract(epoch from b - a) / 60)::int) from u
          where b - a >= make_interval(mins => $1::int)
            and not exists (select 1 from public.system_setting_values v where v.setting_key = 'platform.capacity' and v.value ->> 'enabled' = 'false'
                               and v.activated_at < u.b and coalesce(v.superseded_at, 'infinity') > u.a)`,
        [s.outageMinutes],
      );
    } catch (e: any) {
      this.beatAt = 0; // again on the next tick
      this.logger.warn(`capacity sign of life: ${e?.message ?? e}`);
    }
  }

  private save(metric: ResourceCode, used: number, max: number | null, instance = this.instance) {
    return this.db.exec(`insert into public.nx_capacity_samples (metric, instance, used, max_value) values ($1, $2, $3, $4) on conflict do nothing`, [metric, instance, used, max && max > 0 ? max : null]);
  }

  /** Processor in use during the last minute, in cores. */
  private cpuNow(): number | null {
    const c = this.meter.cpu();
    const first = this.ticks[0];
    const seconds = first ? (Date.now() - first.at) / 1000 : 0;
    return seconds >= 1 ? Math.max(0, c.seconds - first.seconds) / seconds : null;
  }

  /** Notes that the API started and why; tells the administrators when it was not a new version but a crash. */
  async recordStart() {
    if (!(await this.ready())) return;
    const s = await this.settings.get('platform.capacity');
    if (!s.enabled) return;
    const version = process.env.RENDER_GIT_COMMIT?.slice(0, 40) || null;
    const prev = await this.db.one<{ instance: string | null; version: string | null }>(
      `select detail ->> 'instance' as instance, detail ->> 'version' as version from public.nx_capacity_events
        where kind = 'START' and detail ->> 'reason' <> 'OUTAGE' order by (detail ->> 'instance' = $1) desc nulls last, id desc limit 1`,
      [this.instance],
    );
    const reason = startReason(prev, { instance: this.instance, version });
    let memoryPercent: number | null = null;
    if (reason === 'RESTART') {
      const m = await this.db.one<{ used: number; max_value: number | null }>(
        `select used, max_value from public.nx_capacity_samples where metric = 'MEMORY' and instance = $1 and sampled_at < now() - interval '15 seconds' order by sampled_at desc limit 1`,
        [this.instance],
      );
      memoryPercent = m ? percentOf(Number(m.used), Number(m.max_value)) : null;
    }
    const e = await this.db.one<{ id: string }>(
      `insert into public.nx_capacity_events (kind, subject, detail) values ('START', 'MEMORY', $1::jsonb) returning id::text as id`,
      [JSON.stringify({ reason, instance: this.instance, version, ...(memoryPercent === null ? {} : { percent: Math.round(memoryPercent) }) })],
    );
    if (reason !== 'RESTART') return;
    const times = await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_capacity_events where kind = 'START' and detail ->> 'reason' = 'RESTART' and occurred_at > now() - interval '24 hours'`);
    await this.alert(s, restartNotice(memoryPercent), `restart:${e!.id}`, 'failure', Number(times?.n ?? 1));
  }

  // ---- scheduled tasks -------------------------------------------------------------------------------------------

  /** Called after each scheduled task (jobs.service.ts): keeps the ones that fail again and again. Never throws. */
  async jobDone(job: string, error?: unknown) {
    try {
      const now = Date.now();
      if (error === undefined && now - (this.cleanJobs.get(job) ?? 0) < 30 * 60_000) return;
      if (!(await this.ready())) return;
      if (error === undefined) {
        await this.db.exec(`update public.nx_capacity_jobs set failures = 0 where job = $1 and failures > 0`, [job]);
        this.cleanJobs.set(job, now);
        return;
      }
      this.cleanJobs.delete(job);
      await this.db.exec(
        `insert into public.nx_capacity_jobs (job, failures, last_failed_at, last_error) values ($1, 1, now(), $2)
         on conflict (job) do update set failures = nx_capacity_jobs.failures + 1, last_failed_at = now(), last_error = excluded.last_error`,
        [job, String((error as any)?.message ?? error).slice(0, 300)],
      );
    } catch (e: any) {
      this.logger.warn(`capacity job ${job}: ${e?.message ?? e}`);
    }
  }

  // ---- measuring -------------------------------------------------------------------------------------------------

  private measure(): Promise<Measurement> {
    this.measuring ??= this.measureNow().then((m) => (this.last = m)).finally(() => (this.measuring = undefined));
    return this.measuring;
  }

  private async measureNow(): Promise<Measurement> {
    // One after another: this must not take the connections that buyers are using.
    const database = await this.database();
    const emails = await this.emails();
    const services = await this.services();
    return { at: Date.now(), database, emails, services };
  }

  private async database(): Promise<Database | null> {
    if (!(await this.ready())) return null;
    const r = await this.db.one<{ r: Database }>(`select public.nx_capacity_database() as r`).catch((e) => {
      this.logger.warn(`capacity database: ${e?.message ?? e}`);
      return null;
    });
    return r?.r ?? null;
  }

  private async emails() {
    const r = await this.db.one<{ day: number; month: number }>(
      `select count(*) filter (where sent_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc')::int as day, count(*)::int as month
         from public.email_deliveries where status = 'SENT' and sent_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`,
    ).catch(() => null);
    return r ? { day: Number(r.day), month: Number(r.month) } : null;
  }

  private async services(): Promise<ServiceCheck[]> {
    const [h, web, email, shipping, jobs] = await Promise.all([this.health.check(), this.web(), this.email(), this.shipping(), this.jobs()]);
    const as = (s: ServiceState | undefined): CapacityState => (s === 'DOWN' ? 'FAILING' : s === 'DEGRADED' ? 'WATCH' : 'OK');
    const status = (code: string) => as(h.services.find((x) => x.code === code)?.status);
    const down = h.detail.processors.filter((p) => !p.ok).map((p) => p.name);
    const db = h.detail.database;
    return [
      web,
      !h.detail.processors.length ? { code: 'PAYMENTS', state: 'OFF' }
        : { code: 'PAYMENTS', state: status('PAYMENTS'), ...(down.length ? { reason: 'NO_ANSWER', names: down } : h.detail.failedWebhooks ? { reason: 'WEBHOOKS' } : {}) },
      { code: 'DATABASE', state: !db.ok ? 'FAILING' : db.ms > SLOW_MS ? 'WATCH' : 'OK', ...(!db.ok ? { reason: 'NO_ANSWER' } : db.ms > SLOW_MS ? { reason: 'SLOW' } : {}) },
      email,
      { code: 'MESSAGING', state: status('MESSAGING') === 'FAILING' ? 'FAILING' : 'OK', ...(status('MESSAGING') === 'FAILING' ? { reason: 'NO_ANSWER' } : {}) },
      shipping,
      jobs,
    ];
  }

  /** Opens the shop's home page, as a buyer would. */
  private async web(): Promise<ServiceCheck> {
    const t0 = Date.now();
    try {
      const res = await fetch(`${config.webUrl}/`, { headers: { 'User-Agent': 'NexovaX-Capacity/1.0' }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      await res.body?.cancel().catch(() => undefined);
      if (res.status >= 500) return { code: 'WEB', state: 'FAILING', reason: 'ERROR' };
      return Date.now() - t0 > SLOW_WEB_MS ? { code: 'WEB', state: 'WATCH', reason: 'SLOW' } : { code: 'WEB', state: 'OK' };
    } catch {
      return { code: 'WEB', state: 'FAILING', reason: 'NO_ANSWER' };
    }
  }

  /** Outcome of the latest e-mails: a single refused address is normal, several in a row are not. */
  private async email(): Promise<ServiceCheck> {
    if (!config.resendApiKey) return { code: 'EMAIL', state: 'OFF' };
    const r = await this.db.one<{ failed: number; total: number; latest_failed: number; latest: number }>(
      `with d as (select status, row_number() over (order by updated_at desc) as n from public.email_deliveries where status in ('SENT', 'FAILED') and updated_at > now() - interval '24 hours')
       select count(*) filter (where status = 'FAILED')::int as failed, count(*)::int as total,
              count(*) filter (where status = 'FAILED' and n <= 3)::int as latest_failed, count(*) filter (where n <= 3)::int as latest from d`,
    ).catch(() => null);
    if (!r) return { code: 'EMAIL', state: 'UNKNOWN' };
    if (r.latest === 3 && r.latest_failed === 3) return { code: 'EMAIL', state: 'FAILING', reason: 'REFUSED' };
    return r.failed >= 2 && r.failed * 5 >= r.total ? { code: 'EMAIL', state: 'WATCH', reason: 'REFUSED' } : { code: 'EMAIL', state: 'OK' };
  }

  private async shipping(): Promise<ServiceCheck> {
    if (!this.shippo.enabled || !(await this.settings.get('shipping.shippo_enabled'))) return { code: 'SHIPPING', state: 'OFF' };
    const r = await timed(() => this.shippo.ping(), 10_000);
    return r.ok ? { code: 'SHIPPING', state: 'OK' } : { code: 'SHIPPING', state: 'FAILING', reason: 'NO_ANSWER', names: ['Shippo'] };
  }

  private async jobs(): Promise<ServiceCheck> {
    if (process.env.DISABLE_JOBS === 'true') return { code: 'JOBS', state: 'OFF' };
    if (!(await this.ready())) return { code: 'JOBS', state: 'UNKNOWN' };
    try {
      const { enabled } = await this.settings.get('platform.capacity');
      if (enabled && Date.now() - this.startedAt > STALLED_MINUTES * 60_000) {
        const r = await this.db.one<{ ok: boolean }>(`select exists (select 1 from public.nx_capacity_samples where metric = 'DB_CONNECTIONS' and sampled_at > now() - make_interval(mins => $1::int)) as ok`, [STALLED_MINUTES]);
        if (!r?.ok) return { code: 'JOBS', state: 'FAILING', reason: 'STALLED' };
      }
      const failing = await this.db.many<{ job: string }>(`select job from public.nx_capacity_jobs where failures >= $1 order by last_failed_at desc limit 10`, [JOB_FAILURES]);
      return failing.length ? { code: 'JOBS', state: 'WATCH', reason: 'TASKS', names: failing.map((f) => f.job) } : { code: 'JOBS', state: 'OK' };
    } catch {
      return { code: 'JOBS', state: 'UNKNOWN' };
    }
  }

  /** Current value and limit of each resource. 0 in the settings = the plan has no limit. */
  private resources(m: Measurement, s: CapacitySettings): Resource[] {
    const mem = this.meter.memory();
    const cores = this.meter.cpu().cores ?? s.limits.serverCpu;
    const d = m.database;
    const L = s.limits;
    return [
      { code: 'MEMORY', used: mem.usedMb, limit: mem.limitMb ?? L.serverMemoryMb },
      { code: 'CPU', used: this.cpuNow(), limit: cores },
      { code: 'DB_CONNECTIONS', used: d ? d.connections : null, limit: d ? d.maxConnections : null },
      { code: 'EMAILS_DAY', used: m.emails?.day ?? null, limit: L.emailsPerDay || null },
      { code: 'EMAILS_MONTH', used: m.emails?.month ?? null, limit: L.emailsPerMonth || null },
      { code: 'DB_SIZE', used: d ? d.databaseBytes / GB : null, limit: L.databaseGb || null },
      { code: 'STORAGE', used: d ? d.fileBytes / GB : null, limit: L.storageGb || null },
    ];
  }

  /** What the advice needs to say what the next plan costs. */
  private plan(s: CapacitySettings) {
    return { next: s.next, serverMb: this.meter.memory().limitMb ?? s.limits.serverMemoryMb };
  }

  private async peaks(days: number): Promise<Map<string, { used: number; at: string }>> {
    const rows = await this.db.many<{ metric: string; used: number; at: Date }>(
      `select distinct on (metric) metric, used, sampled_at as at from public.nx_capacity_samples
        where metric = any($1) and sampled_at > now() - make_interval(days => $2::int) order by metric, used desc, sampled_at desc`,
      [JUDGED_BY_PEAK as unknown as string[], days],
    );
    return new Map(rows.map((r) => [r.metric, { used: Number(r.used), at: new Date(r.at).toISOString() }]));
  }

  // ---- every 5 minutes -------------------------------------------------------------------------------------------

  /** Measures, records what changed and warns the administrators. Returns a line for the log, or null. */
  async check(now = Date.now()): Promise<string | null> {
    const s = await this.settings.get('platform.capacity');
    if (!s.enabled || !(await this.ready())) return null;
    const m = await this.measure();
    const resources = this.resources(m, s);
    const hourly = now - this.hourlyAt >= HOUR_MS - 60_000;
    for (const r of resources) {
      if (r.used === null || r.code === 'MEMORY' || r.code === 'CPU') continue; // each API saves its own
      if (r.code === 'DB_CONNECTIONS' || hourly) await this.save(r.code, r.used, r.limit, '');
    }
    if (hourly) {
      this.hourlyAt = now;
      await this.db.exec(`delete from public.nx_capacity_samples where sampled_at < now() - make_interval(days => $1::int)`, [s.historyDays]);
      await this.db.exec(`delete from public.nx_capacity_events where occurred_at < now() - make_interval(days => $1::int)`, [s.historyDays]);
    }
    const peaks = await this.peaks(s.peakDays);
    const seen: Seen[] = [
      ...resources.map((r) => ({
        subject: r.code,
        state: resourceState(r.code, r.used, r.limit, peaks.get(r.code)?.used ?? null, s),
        percent: r.used === null ? null : percentOf(Math.max(r.used, peaks.get(r.code)?.used ?? 0), r.limit),
      })),
      ...m.services.map((x) => ({ subject: x.code, state: x.state, percent: null })),
    ];
    const quota = await this.quota(s, m, now);
    const stored = await this.states();
    const changes: string[] = [];
    for (const x of seen) {
      const prev = stored.get(x.subject) ?? null;
      const { row, from } = nextState(prev, x.state, s.confirmations, new Date(now));
      if (prev && prev.state === row.state && prev.pending === row.pending && prev.pendingCount === row.pendingCount) continue;
      await this.db.exec(
        `insert into public.nx_capacity_states (subject, state, since, pending, pending_count) values ($1, $2, $3, $4, $5)
         on conflict (subject) do update set state = excluded.state, since = excluded.since, pending = excluded.pending, pending_count = excluded.pending_count, updated_at = now()`,
        [x.subject, row.state, row.since, row.pending, row.pendingCount],
      );
      if (from === undefined) continue;
      changes.push(`${x.subject} ${from} > ${row.state}`);
      await this.changed(s, x, from, row.state, prev ? (now - prev.since.getTime()) / 60_000 : 0, quota);
    }
    await this.weekly(s, m, seen, now);
    return changes.length ? `Capacity: ${changes.join(', ')}` : null;
  }

  private async states(): Promise<Map<string, StoredState>> {
    const rows = await this.db.many<{ subject: string; state: CapacityState; since: Date; pending: CapacityState | null; pending_count: number }>(
      `select subject, state, since, pending, pending_count from public.nx_capacity_states`,
    );
    return new Map(rows.map((r) => [r.subject, { state: r.state, since: new Date(r.since), pending: r.pending, pendingCount: Number(r.pending_count) }]));
  }

  /** `lasted`: minutes it was in the state it leaves. `quota`: the day's e-mails have just been warned about. */
  private async changed(s: CapacitySettings, { subject, percent }: Seen, from: CapacityState, to: CapacityState, lasted: number, quota: boolean) {
    const p = percent === null ? null : Math.round(percent);
    const e = await this.db.one<{ id: string }>(
      `insert into public.nx_capacity_events (kind, subject, from_state, to_state, detail) values ('STATE', $1, $2, $3, $4::jsonb) returning id::text as id`,
      [subject, from, to, JSON.stringify(p === null ? {} : { percent: p })],
    );
    if (to === 'FAILING') Sentry.captureMessage(`Capacity: ${subject} is failing`, { level: 'error', fingerprint: ['capacity', subject] });
    // It no longer fails but still needs an increase: the e-mail of the recovery says both; without that one, the one of the increase goes out.
    const kind = to === 'FAILING' ? 'failure' : from === 'FAILING' && !(to === 'INCREASE' && s.emailIncrease && !s.emailRecovered) ? 'recovered' : to === 'INCREASE' ? 'increase' : null;
    if (!kind || (kind === 'increase' && subject === 'EMAILS_DAY' && quota)) return;
    // A failure and its end are the same matter: the e-mails of both count together, the ones that are switched on.
    const times = await this.db.one<{ n: number }>(
      `select count(*)::int as n from public.nx_capacity_events where kind = 'STATE' and subject = $1 and occurred_at > now() - interval '24 hours'
          and ((to_state = 'INCREASE' and $2::boolean) or (to_state = 'FAILING' and $3::boolean) or (from_state = 'FAILING' and $4::boolean))`,
      [subject, kind === 'increase', kind !== 'increase' && s.emailAlerts, kind !== 'increase' && s.emailRecovered],
    );
    const notice = kind === 'failure' ? failingNotice(subject) : kind === 'recovered' ? recoveredNotice(subject, lasted, to, p, this.plan(s)) : increaseNotice(subject, p ?? s.increasePercent, this.plan(s));
    await this.alert(s, notice, `${subject}:${to}:${e!.id}`, kind, Number(times?.n ?? 1));
  }

  /** Warns, once a day and at once, that the day's e-mails are running out: afterwards no e-mail could say it. */
  private async quota(s: CapacitySettings, m: Measurement, now: number): Promise<boolean> {
    const limit = s.limits.emailsPerDay;
    const percent = m.emails ? percentOf(m.emails.day, limit) : null;
    if (percent === null || percent < s.increasePercent) return false;
    const day = new Date(now).toISOString().slice(0, 10); // the plan counts days in UTC
    if (percent < 100 && this.quotaDay !== day) {
      await this.alert(s, quotaNotice(m.emails!.day, limit, this.plan(s)), `quota:${day}`, 'increase');
      this.quotaDay = day;
    }
    return true;
  }

  private admins() {
    return this.db.many<{ id: string }>(
      `select distinct u.id from public.users u join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())
         join public.roles r on r.id = ur.role_id where r.code in ('ADMIN','SUPER_ADMIN') and u.status = 'ACTIVE'`,
    );
  }

  /** Bell and e-mail, by their switches, to every administrator in their language. After `repeatEmails` e-mails in a day, only the bell. */
  private async alert(s: CapacitySettings, n: LocalizedNotice, key: string, kind: keyof typeof MAIL_SWITCH, times = 1) {
    const byMail = s[MAIL_SWITCH[kind]] && times <= s.repeatEmails;
    if (!s.bellAlerts && !byMail) return;
    const localized = Object.fromEntries(Object.entries(n).map(([l, x]) => [l, { title: x.title, body: x.todo ? `${x.body} ${x.todo}` : x.body }])) as Record<keyof LocalizedNotice, { title: string; body: string }>;
    const note = kind !== 'increase' && times === s.repeatEmails ? LAST_MAIL_NOTE : undefined;
    for (const a of await this.admins()) {
      if (s.bellAlerts)
        await this.notifications.notify(a.id, {
          category: 'ACCOUNT', eventType: 'PLATFORM_CAPACITY', title: localized.es.title, body: localized.es.body, localized, url: '/admin/capacidad', dedupeKey: `capacity:${key}`,
        });
      if (byMail) await this.mail.capacityAdmin(a.id, n, `capacity:${key}:${a.id}`, note).catch((e) => this.logger.warn(`capacity e-mail: ${e?.message ?? e}`));
    }
  }

  // ---- once a week -----------------------------------------------------------------------------------------------

  /** One e-mail with what is to be watched and the failures, restarts and outages of the week. It goes out even when all is well: not getting it is a sign too. */
  private async weekly(s: CapacitySettings, m: Measurement, seen: Seen[], now: number) {
    if (!s.emailWeekly) return;
    const timeZone = (await this.settings.get('finance.period_close'))?.timeZone ?? DEFAULT_PERIOD_CLOSE.timeZone;
    const date = weeklyDue(new Date(now), s, timeZone);
    if (!date || this.weekDate === date) return;
    if (s.limits.emailsPerDay && (m.emails?.day ?? 0) >= s.limits.emailsPerDay) return; // no e-mails left today: it waits
    const states = await this.states();
    const [failures, restarts, outages] = await Promise.all([
      this.db.many<{ subject: Subject; at: Date; until: Date | null }>(
        `select e.subject, e.occurred_at as at,
                (select min(x.occurred_at) from public.nx_capacity_events x where x.kind = 'STATE' and x.subject = e.subject and x.from_state = 'FAILING' and x.id > e.id) as until
           from public.nx_capacity_events e where e.kind = 'STATE' and e.to_state = 'FAILING' and e.occurred_at > now() - make_interval(days => $1::int) order by e.id desc`,
        [WEEK_DAYS],
      ),
      this.db.many<{ at: Date; percent: number | null }>(
        `select occurred_at as at, (detail ->> 'percent')::int as percent from public.nx_capacity_events
          where kind = 'START' and detail ->> 'reason' = 'RESTART' and occurred_at > now() - make_interval(days => $1::int) order by id desc`,
        [WEEK_DAYS],
      ),
      this.outages(WEEK_DAYS),
    ]);
    const data: WeeklyData = {
      from: new Date(now - WEEK_DAYS * 24 * HOUR_MS), to: new Date(now), timeZone, increasePercent: s.increasePercent, ...this.plan(s),
      attention: seen.map((x) => ({ ...x, state: states.get(x.subject)?.state ?? x.state, service: !(RESOURCES as readonly string[]).includes(x.subject) }))
        .filter((x) => ['FAILING', 'INCREASE', 'WATCH'].includes(x.state)),
      failures: failures.map((f) => {
        // Switched off while failing: there is no event, only the date of its state.
        const st = states.get(f.subject);
        const until = f.until ?? (st && st.state !== 'FAILING' ? st.since : null);
        return { subject: f.subject, at: new Date(f.at), minutes: until ? (new Date(until).getTime() - new Date(f.at).getTime()) / 60_000 : null };
      }),
      restarts: restarts.map((r) => ({ at: new Date(r.at), percent: r.percent })),
      outages,
    };
    for (const a of await this.admins()) await this.mail.capacityWeekly(a.id, (l) => weeklySummary(data, l), `capacity:week:${date}:${a.id}`).catch((e) => this.logger.warn(`capacity weekly e-mail: ${e?.message ?? e}`));
    this.weekDate = date;
  }

  /** Recorded by `beat`. By their end: one that was still open when a summary went out belongs to the next. */
  private async outages(days: number): Promise<{ at: Date; minutes: number }[]> {
    const rows = await this.db.many<{ at: Date; minutes: number }>(
      `select occurred_at as at, (detail ->> 'minutes')::int as minutes from public.nx_capacity_events
        where kind = 'START' and detail ->> 'reason' = 'OUTAGE' and occurred_at + make_interval(mins => (detail ->> 'minutes')::int) > now() - make_interval(days => $1::int)
        order by occurred_at desc`,
      [days],
    );
    return rows.map((r) => ({ at: new Date(r.at), minutes: Number(r.minutes) }));
  }

  // ---- the page --------------------------------------------------------------------------------------------------

  async report(force = false) {
    const m = !force && this.last && Date.now() - this.last.at < FRESH_MS ? this.last : await this.measure();
    const s = await this.settings.get('platform.capacity');
    const ready = await this.ready();
    const [peaks, states, events, usage] = ready
      ? await Promise.all([this.peaks(s.peakDays), this.states(), this.events(), this.usage(s.peakDays)])
      : [new Map<string, { used: number; at: string }>(), new Map<string, StoredState>(), [], null];
    const resources = this.resources(m, s).map((r) => {
      const past = peaks.get(r.code) ?? null;
      // The value of now can be the highest one: it is not saved until the next sample.
      const peak = !JUDGED_BY_PEAK.includes(r.code) || r.used === null ? null : past && past.used > r.used ? past : { used: r.used, at: new Date().toISOString() };
      const state = resourceState(r.code, r.used, r.limit, peak?.used ?? null, s);
      return {
        code: r.code, state, used: r.used, limit: r.limit, percent: r.used === null ? null : percentOf(r.used, r.limit),
        peak: peak ? { ...peak, percent: percentOf(peak.used, r.limit) } : null,
      };
    });
    const services = m.services.map((x) => {
      const st = states.get(x.code);
      return { ...x, since: st && st.state === x.state && x.state !== 'OK' ? st.since.toISOString() : null };
    });
    const all = [...resources, ...services].map((x) => x.state);
    const count = (st: CapacityState) => all.filter((x) => x === st).length;
    return {
      checkedAt: new Date(m.at).toISOString(),
      ready, enabled: s.enabled,
      counts: { failing: count('FAILING'), increase: count('INCREASE'), watch: count('WATCH'), ok: count('OK') },
      resources, services, events,
      restarts: usage?.restarts ?? 0,
      lastRestart: usage?.last_restart ?? null,
      growth: this.growth(s, resources, usage),
      next: s.next,
      thresholds: { watchPercent: s.watchPercent, increasePercent: s.increasePercent, peakDays: s.peakDays },
    };
  }

  /** Latest changes, starts of the server and outages, the newest first. */
  private events() {
    return this.db.many<{ id: string; at: Date; kind: string; subject: string; from: string | null; to: string | null; reason: string | null; percent: number | null; minutes: number | null }>(
      `select id::text as id, occurred_at as at, case when detail ->> 'reason' = 'OUTAGE' then 'OUTAGE' else kind end as kind, subject, from_state as "from", to_state as "to",
              detail ->> 'reason' as reason, (detail ->> 'percent')::int as percent, (detail ->> 'minutes')::int as minutes
         from public.nx_capacity_events order by occurred_at desc, id desc limit 30`,
    );
  }

  private usage(days: number) {
    return this.db.one<{ restarts: number; last_restart: { at: string; percent: number | null } | null; cpu_day: number | null; servers: number }>(
      `with r as (select occurred_at, (detail ->> 'percent')::int as percent from public.nx_capacity_events
                   where kind = 'START' and detail ->> 'reason' = 'RESTART' and occurred_at > now() - make_interval(days => $1::int))
       select (select count(*)::int from r) as restarts,
              (select jsonb_build_object('at', occurred_at, 'percent', percent) from r order by occurred_at desc limit 1) as last_restart,
              (select avg(used)::float8 from public.nx_capacity_samples where metric = 'CPU' and sampled_at > now() - interval '24 hours') as cpu_day,
              (select count(distinct instance)::int from public.nx_capacity_samples where metric = 'MEMORY' and sampled_at > now() - interval '11 minutes') as servers`,
      [days],
    );
  }

  /** What to buy first, and only when the figures ask for it. */
  private growth(s: CapacitySettings, resources: { code: ResourceCode; state: CapacityState; limit: number | null; percent: number | null; peak: { percent: number | null } | null }[], usage: { cpu_day: number | null; servers: number } | null) {
    const of = (c: ResourceCode) => resources.find((r) => r.code === c)!;
    const cpuDay = usage?.cpu_day == null ? null : percentOf(Number(usage.cpu_day), of('CPU').limit);
    const secondServer = cpuDay !== null && cpuDay >= s.growth.secondServerCpuPercent;
    const cache = (usage?.servers ?? 1) >= 2 && (of('DB_CONNECTIONS').peak?.percent ?? 0) >= s.growth.cacheDatabasePercent;
    return { memory: of('MEMORY').state === 'INCREASE', secondServer, cache, cpuDayPercent: cpuDay, ...s.growth };
  }

  /** Number for the menu: what fails or needs an increase, as last recorded. Reads one small table. */
  async attention() {
    if (!(await this.ready())) return { count: 0 };
    const r = await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_capacity_states where state in ('FAILING', 'INCREASE')`);
    return { count: Number(r?.n ?? 0) };
  }

  /** Highest value of each interval in the last `days`, and the restarts of the server. */
  async history(metric: ResourceCode, days: number) {
    if (!(await this.ready())) return { metric, days, points: [], restarts: [] };
    const seconds = days <= 1 ? 900 : days <= 7 ? 3600 : 4 * 3600;
    const [points, restarts] = await Promise.all([
      this.db.many<{ at: Date; used: number }>(
        `select to_timestamp(floor(extract(epoch from sampled_at) / $3::int) * $3::int) as at, max(used) as used from public.nx_capacity_samples
          where metric = $1 and sampled_at > now() - make_interval(days => $2::int) group by 1 order by 1`,
        [metric, days, seconds],
      ),
      this.db.many<{ at: Date }>(
        `select occurred_at as at from public.nx_capacity_events where kind = 'START' and detail ->> 'reason' = 'RESTART' and occurred_at > now() - make_interval(days => $1::int) order by 1`,
        [days],
      ),
    ]);
    return { metric, days, points: points.map((p) => ({ at: p.at, used: Number(p.used) })), restarts: restarts.map((r) => r.at) };
  }
}

export const isResource = (v: unknown): v is ResourceCode => (RESOURCES as readonly string[]).includes(String(v));
