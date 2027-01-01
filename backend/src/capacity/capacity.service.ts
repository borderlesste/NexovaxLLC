import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { hostname } from 'node:os';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import type { Locale } from '../mail/mail.templates';
import { ShippoService } from '../shipping/shippo.service';
import { HealthService, ServiceState, SLOW_MS, timed } from '../health.service';
import { config } from '../config';
import { CapacitySettings } from './capacity-settings';
import { DEFAULT_PERIOD_CLOSE } from '../admin/period-close-settings';
import { type Cause, causeRecord, explain, findCause, mailGroup, type MailGroup, type PeakFacts } from './capacity-causes';
import { type Explained, failingNotice, failureReason, increaseNotice, LAST_MAIL_NOTE, LocalizedNotice, pick, quotaNotice, recoveredNotice, restartNotice, WeeklyData, weeklySummary } from './capacity-notices';
import { CapacityState, JUDGED_BY_PEAK, nextState, percentOf, ResourceCode, RESOURCES, resourceState, ServiceCode, startReason, StoredState, Subject, weeklyDue } from './capacity-state';
import { TrafficCounter } from './capacity-traffic';
import { ServerMeter } from './server-meter';
import { photoCache } from '../media/photo-cache';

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
/** A task that takes this long can be what filled the server. */
const LONG_TASK_SECONDS = 20;
/** Around a peak: what was going on from 20 minutes before until the sample that holds it. */
const AROUND = { before: 20, after: 6 };
/** Groups of 5 minutes with visits counted (a day) before saying what is usual. */
const USUAL_SLOTS = 288;

/** Which switch decides whether each kind of alert is e-mailed. */
const MAIL_SWITCH = { failure: 'emailAlerts', recovered: 'emailRecovered', increase: 'emailIncrease' } as const;

type ServiceCheck = { code: ServiceCode; state: CapacityState; reason?: string; names?: string[] };
type Database = { databaseBytes: number; connections: number; maxConnections: number; fileBytes: number; files: number };
type Measurement = { at: number; database: Database | null; emails: { day: number; month: number } | null; services: ServiceCheck[] };
type Resource = { code: ResourceCode; used: number | null; limit: number | null };
/** `instance`: the server that had it; null = it is the value of now of this one. */
type Peak = { used: number; at: string; instance: string | null };
type Seen = { subject: Subject; state: CapacityState; percent: number | null; resource?: Resource; service?: ServiceCheck };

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
  /** Who asks this server for things (main.ts puts it in front of every request). */
  readonly traffic = new TrafficCounter();
  private longTask: { name: string; seconds: number } | null = null;
  /** Highest memory since this process started. */
  private ownPeakMb = 0;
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
    this.ownPeakMb = Math.max(this.ownPeakMb, m.usedMb);
    photoCache.limit(s.photoCacheMb);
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
      await this.saveReasons();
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
   * What was going on, next to each sample of the memory: with this a peak can be explained afterwards, also after a
   * crash. Totals only: no addresses, no pages, nobody's data.
   */
  private async saveReasons() {
    const t = this.traffic.take();
    const task = this.longTask;
    this.longTask = null;
    await this.save('TRAFFIC', t.requests, null);
    if (t.robots) await this.save('TRAFFIC_ROBOTS', t.robots, null);
    if (t.robot) await this.save(`ROBOT:${t.robot}`, t.robotRequests, null);
    if (t.refused) await this.save('TRAFFIC_REFUSED', t.refused, null);
    if (t.visitors) await this.save('VISITORS', t.visitors, null);
    if (task) await this.save(`TASK:${task.name}`.slice(0, 40), task.seconds, null);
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

  /** `metric`: a resource, or one of the reasons (`saveReasons`). */
  private save(metric: string, used: number, max: number | null, instance = this.instance) {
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
    let why: Cause | null = null;
    if (reason === 'RESTART') {
      const m = await this.db.one<{ used: number; max_value: number | null; at: Date }>(
        `select used, max_value, sampled_at as at from public.nx_capacity_samples where metric = 'MEMORY' and instance = $1 and sampled_at < now() - interval '15 seconds' order by sampled_at desc limit 1`,
        [this.instance],
      );
      memoryPercent = m ? percentOf(Number(m.used), Number(m.max_value)) : null;
      // With free memory it was not the memory that stopped it: nothing to explain.
      if (m && (memoryPercent ?? 0) >= s.increasePercent)
        why = await this.cause(s, { code: 'MEMORY', used: Number(m.used), limit: Number(m.max_value) }, { used: Number(m.used), at: new Date(m.at).toISOString(), instance: this.instance });
    }
    const e = await this.db.one<{ id: string }>(
      `insert into public.nx_capacity_events (kind, subject, detail) values ('START', 'MEMORY', $1::jsonb) returning id::text as id`,
      [JSON.stringify({ reason, instance: this.instance, version, ...(memoryPercent === null ? {} : { percent: Math.round(memoryPercent) }), ...(why ? { cause: causeRecord(why) } : {}) })],
    );
    if (reason !== 'RESTART') return;
    const times = await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_capacity_events where kind = 'START' and detail ->> 'reason' = 'RESTART' and occurred_at > now() - interval '24 hours'`);
    await this.alert(s, restartNotice(memoryPercent, why && this.explained(s, 'MEMORY', why, undefined, true)), `restart:${e!.id}`, 'failure', Number(times?.n ?? 1));
  }

  // ---- scheduled tasks -------------------------------------------------------------------------------------------

  /** Called after each scheduled task (jobs.service.ts): keeps the longest one and the ones that fail again and again. Never throws. */
  async jobDone(job: string, error?: unknown, ms = 0) {
    try {
      const now = Date.now();
      if (ms >= LONG_TASK_SECONDS * 1000 && ms / 1000 > (this.longTask?.seconds ?? 0)) this.longTask = { name: job, seconds: Math.round(ms / 1000) };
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

  private async peaks(days: number): Promise<Map<string, Peak>> {
    const rows = await this.db.many<{ metric: string; used: number; at: Date; instance: string }>(
      `select distinct on (metric) metric, used, sampled_at as at, instance from public.nx_capacity_samples
        where metric = any($1) and sampled_at > now() - make_interval(days => $2::int) order by metric, used desc, sampled_at desc`,
      [JUDGED_BY_PEAK as unknown as string[], days],
    );
    return new Map(rows.map((r) => [r.metric, { used: Number(r.used), at: new Date(r.at).toISOString(), instance: r.instance }]));
  }

  // ---- why -------------------------------------------------------------------------------------------------------

  /** Why a resource got to its highest value (capacity-causes.ts). Null when it could not be looked up: then nothing is said. */
  private async cause(s: CapacitySettings, r: Resource, peak: Peak | null): Promise<Cause | null> {
    try {
      if (r.code === 'EMAILS_DAY' || r.code === 'EMAILS_MONTH') return await this.mailsCause(r.code, peak);
      if (r.code === 'DB_SIZE' || r.code === 'STORAGE') return await this.growthCause(r);
      if (!peak) return null;
      return findCause(r.code, { ...(await this.around(s, peak.at)), run: r.code === 'DB_CONNECTIONS' ? null : await this.run(s, peak) }, s.causes);
    } catch (e: any) {
      this.logger.warn(`capacity cause of ${r.code}: ${e?.message ?? e}`);
      return null;
    }
  }

  /** The busiest 5 minutes around a moment, compared with the usual ones, and the longest task. */
  private async around(s: CapacitySettings, at: string): Promise<Pick<PeakFacts, 'traffic' | 'task'>> {
    const rows = await this.db.many<{ slot: number; metric: string; used: number }>(
      `select floor(extract(epoch from sampled_at) / 300)::int as slot, metric, sum(used)::float8 as used from public.nx_capacity_samples
        where sampled_at between $1::timestamptz - make_interval(mins => $2::int) and $1::timestamptz + make_interval(mins => $3::int)
          and (metric in ('TRAFFIC', 'TRAFFIC_ROBOTS', 'TRAFFIC_REFUSED', 'VISITORS') or metric like 'ROBOT:%' or metric like 'TASK:%')
        group by 1, 2 order by 3 desc`,
      [at, AROUND.before, AROUND.after],
    );
    const task = rows.find((x) => x.metric.startsWith('TASK:'));
    const busiest = rows.find((x) => x.metric === 'TRAFFIC');
    if (!busiest) return { traffic: null, task: task ? { name: task.metric.slice(5), seconds: Number(task.used) } : null };
    const usual = await this.db.one<{ n: number; slots: number }>(
      `select percentile_cont(0.5) within group (order by n) as n, count(*)::int as slots
         from (select sum(used)::float8 as n from public.nx_capacity_samples
                where metric = 'TRAFFIC' and sampled_at > now() - make_interval(days => $2::int)
                  and sampled_at not between $1::timestamptz - interval '30 minutes' and $1::timestamptz + interval '30 minutes'
                group by floor(extract(epoch from sampled_at) / 300)) x`,
      [at, s.peakDays],
    );
    const inSlot = (metric: string) => Number(rows.find((x) => x.slot === busiest.slot && x.metric === metric)?.used ?? 0);
    const requests = Number(busiest.used);
    return {
      traffic: {
        perMinute: requests / 5,
        usual: Number(usual?.slots ?? 0) >= USUAL_SLOTS ? Number(usual!.n) / 5 : null,
        robotPercent: requests ? (inSlot('TRAFFIC_ROBOTS') / requests) * 100 : 0,
        robot: rows.find((x) => x.slot === busiest.slot && x.metric.startsWith('ROBOT:'))?.metric.slice(6) ?? null,
        refused: Number(rows.find((x) => x.metric === 'TRAFFIC_REFUSED')?.used ?? 0),
        visitors: inSlot('VISITORS'),
      },
      task: task ? { name: task.metric.slice(5), seconds: Number(task.used) } : null,
    };
  }

  /** The life of the server that had the peak, from its start until then. */
  private async run(s: CapacitySettings, peak: Peak): Promise<PeakFacts['run']> {
    const r = await this.db.one<{ minutes: number | null; start_mb: number | null; before_mb: number | null; cpu: number | null }>(
      `with p as (select $2::timestamptz as at),
            b as (select coalesce((select max(e.occurred_at) from public.nx_capacity_events e, p where e.kind = 'START' and e.detail ->> 'reason' <> 'OUTAGE' and e.detail ->> 'instance' = $1 and e.occurred_at <= p.at),
                                  (select min(x.sampled_at) from public.nx_capacity_samples x where x.metric = 'MEMORY' and x.instance = $1)) as at),
            x as (select s.metric, s.sampled_at, s.used, s.max_value from public.nx_capacity_samples s, b, p
                   where s.instance = $1 and s.metric in ('MEMORY', 'CPU') and s.sampled_at between b.at and p.at)
       select (extract(epoch from p.at - b.at) / 60)::float8 as minutes,
              (select min(used) from x where metric = 'MEMORY' and sampled_at <= b.at + interval '30 minutes') as start_mb,
              (select max(used) from x where metric = 'MEMORY' and sampled_at between p.at - interval '90 minutes' and p.at - interval '30 minutes') as before_mb,
              (select (100 * avg(used / coalesce(nullif(max_value, 0), $3::float8)))::float8 from x where metric = 'CPU') as cpu
         from p, b`,
      [peak.instance ?? this.instance, peak.at, s.limits.serverCpu],
    );
    if (!r || r.minutes === null) return null;
    const n = (v: number | null) => (v === null ? null : Number(v));
    return { minutes: Number(r.minutes), startMb: n(r.start_mb), beforeMb: n(r.before_mb), peakMb: peak.used, cpuPercent: n(r.cpu) };
  }

  /** What kind of e-mails spent the day or the month (both counted in UTC, as the plan does). */
  private async mailsCause(code: 'EMAILS_DAY' | 'EMAILS_MONTH', peak: Peak | null): Promise<Cause | null> {
    const unit = code === 'EMAILS_DAY' ? 'day' : 'month';
    const rows = await this.db.many<{ template: string; n: number }>(
      `select template_code as template, count(*)::int as n from public.email_deliveries
        where status = 'SENT' and sent_at >= date_trunc($1, $2::timestamptz at time zone 'utc') at time zone 'utc'
          and sent_at < (date_trunc($1, $2::timestamptz at time zone 'utc') + ('1 ' || $1)::interval) at time zone 'utc' group by 1`,
      [unit, code === 'EMAILS_DAY' && peak ? peak.at : new Date().toISOString()],
    );
    const groups = new Map<MailGroup, number>();
    for (const r of rows) groups.set(mailGroup(r.template), (groups.get(mailGroup(r.template)) ?? 0) + Number(r.n));
    const [top] = [...groups].sort((a, b) => b[1] - a[1]);
    return top ? { code: 'MAILS', group: top[0], count: top[1], total: [...groups.values()].reduce((a, b) => a + b, 0) } : null;
  }

  private async growthCause(r: Resource): Promise<Cause | null> {
    const old = await this.db.one<{ used: number; days: number }>(
      `select used, round(extract(epoch from now() - sampled_at) / 86400)::int as days from public.nx_capacity_samples
        where metric = $1 and sampled_at between now() - interval '30 days' and now() - interval '1 day' order by sampled_at limit 1`,
      [r.code],
    );
    return { code: 'GROWTH', fromGb: old && Number(old.used) < r.used! ? Number(old.used) : null, toGb: r.used!, days: Number(old?.days ?? 0) };
  }

  /** The cause in words, with what to do about it now. */
  private explained(s: CapacitySettings, subject: ResourceCode, c: Cause, peakAt?: string, crashed = false): Explained {
    const limit = this.meter.memory().limitMb ?? s.limits.serverMemoryMb;
    const percent = percentOf(this.ownPeakMb, limit) ?? 0;
    const before = !!peakAt && new Date(peakAt).getTime() < this.startedAt && percent < s.watchPercent;
    return explain(subject, c, this.plan(s), {
      arenas: !!process.env.MALLOC_ARENA_MAX,
      crashed,
      over: !!peakAt && Date.now() - new Date(peakAt).getTime() > HOUR_MS,
      since: before ? { minutes: (Date.now() - this.startedAt) / 60_000, percent } : null,
    });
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
        resource: r,
      })),
      ...m.services.map((x) => ({ subject: x.code, state: x.state, percent: null, service: x })),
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
      await this.changed(s, x, from, row.state, prev ? (now - prev.since.getTime()) / 60_000 : 0, quota, peaks);
    }
    await this.weekly(s, m, seen, now, peaks);
    return changes.length ? `Capacity: ${changes.join(', ')}` : null;
  }

  private async states(): Promise<Map<string, StoredState>> {
    const rows = await this.db.many<{ subject: string; state: CapacityState; since: Date; pending: CapacityState | null; pending_count: number }>(
      `select subject, state, since, pending, pending_count from public.nx_capacity_states`,
    );
    return new Map(rows.map((r) => [r.subject, { state: r.state, since: new Date(r.since), pending: r.pending, pendingCount: Number(r.pending_count) }]));
  }

  /** `lasted`: minutes it was in the state it leaves. `quota`: the day's e-mails have just been warned about. */
  private async changed(s: CapacitySettings, { subject, percent, resource, service }: Seen, from: CapacityState, to: CapacityState, lasted: number, quota: boolean, peaks: Map<string, Peak>) {
    const p = percent === null ? null : Math.round(percent);
    const peak = resource ? this.highest(resource, peaks) : null;
    const why = resource && ['WATCH', 'INCREASE', 'FAILING'].includes(to) ? await this.cause(s, resource, peak) : null;
    const x = why && this.explained(s, resource!.code, why, peak?.at);
    const e = await this.db.one<{ id: string }>(
      `insert into public.nx_capacity_events (kind, subject, from_state, to_state, detail) values ('STATE', $1, $2, $3, $4::jsonb) returning id::text as id`,
      [subject, from, to, JSON.stringify({ ...(p === null ? {} : { percent: p }), ...(why ? { cause: causeRecord(why) } : {}) })],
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
    const notice = kind === 'failure' ? failingNotice(subject, x?.why ?? failureReason(service?.reason, service?.names))
      : kind === 'recovered' ? recoveredNotice(subject, lasted, to, p, this.plan(s), x) : increaseNotice(subject, p ?? s.increasePercent, this.plan(s), x);
    await this.alert(s, notice, `${subject}:${to}:${e!.id}`, kind, Number(times?.n ?? 1));
  }

  /** Warns, once a day and at once, that the day's e-mails are running out: afterwards no e-mail could say it. */
  private async quota(s: CapacitySettings, m: Measurement, now: number): Promise<boolean> {
    const limit = s.limits.emailsPerDay;
    const percent = m.emails ? percentOf(m.emails.day, limit) : null;
    if (percent === null || percent < s.increasePercent) return false;
    const day = new Date(now).toISOString().slice(0, 10); // the plan counts days in UTC
    if (percent < 100 && this.quotaDay !== day) {
      const why = await this.cause(s, { code: 'EMAILS_DAY', used: m.emails!.day, limit }, null);
      await this.alert(s, quotaNotice(m.emails!.day, limit, this.plan(s), why && this.explained(s, 'EMAILS_DAY', why)), `quota:${day}`, 'increase');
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
    const localized = Object.fromEntries(Object.entries(n).map(([l, x]) => [l, { title: x.title, body: [x.body, x.why, x.todo].filter(Boolean).join(' ') }])) as Record<keyof LocalizedNotice, { title: string; body: string }>;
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
  private async weekly(s: CapacitySettings, m: Measurement, seen: Seen[], now: number, peaks: Map<string, Peak>) {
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
    const attention: WeeklyData['attention'] = [];
    for (const x of seen) {
      const state = states.get(x.subject)?.state ?? x.state;
      if (!['FAILING', 'INCREASE', 'WATCH'].includes(state)) continue;
      const peak = x.resource ? this.highest(x.resource, peaks) : null;
      const why = x.resource && state === 'INCREASE' ? await this.cause(s, x.resource, peak) : null;
      attention.push({ subject: x.subject, percent: x.percent, state, service: !x.resource, explained: why && this.explained(s, x.resource!.code, why, peak?.at) });
    }
    const data: WeeklyData = {
      from: new Date(now - WEEK_DAYS * 24 * HOUR_MS), to: new Date(now), timeZone, increasePercent: s.increasePercent, ...this.plan(s),
      attention,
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

  /** Highest value of the last days. The one of now can be it: it is not saved until the next sample. */
  private highest(r: Resource, peaks: Map<string, Peak>): Peak | null {
    if (!JUDGED_BY_PEAK.includes(r.code) || r.used === null) return null;
    const past = peaks.get(r.code);
    return past && past.used > r.used ? past : { used: r.used, at: new Date().toISOString(), instance: null };
  }

  async report(force = false, locale: Locale = 'es') {
    const m = !force && this.last && Date.now() - this.last.at < FRESH_MS ? this.last : await this.measure();
    const s = await this.settings.get('platform.capacity');
    const ready = await this.ready();
    const [peaks, states, events, usage] = ready
      ? await Promise.all([this.peaks(s.peakDays), this.states(), this.events(), this.usage(s.peakDays)])
      : [new Map<string, Peak>(), new Map<string, StoredState>(), [], null];
    const resources: (Resource & { state: CapacityState; percent: number | null; peak: { used: number; at: string; percent: number | null } | null; cause: { code: string; text: string; todo: string; more: boolean } | null })[] = [];
    for (const r of this.resources(m, s)) {
      const peak = this.highest(r, peaks);
      const state = resourceState(r.code, r.used, r.limit, peak?.used ?? null, s);
      const why = ready && ['FAILING', 'INCREASE', 'WATCH'].includes(state) ? await this.cause(s, r, peak) : null;
      const x = why && this.explained(s, r.code, why, peak?.at);
      resources.push({
        code: r.code, state, used: r.used, limit: r.limit, percent: r.used === null ? null : percentOf(r.used, r.limit),
        peak: peak ? { used: peak.used, at: peak.at, percent: percentOf(peak.used, r.limit) } : null,
        // `more`: a bigger plan is the answer; otherwise paying more does not fix it.
        cause: why && x ? { code: why.code, text: pick(x.why, locale), todo: pick(x.todo, locale), more: x.more } : null,
      });
    }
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
    return this.db.many<{ id: string; at: Date; kind: string; subject: string; from: string | null; to: string | null; reason: string | null; percent: number | null; minutes: number | null; cause: { code: string; name?: string } | null }>(
      `select id::text as id, occurred_at as at, case when detail ->> 'reason' = 'OUTAGE' then 'OUTAGE' else kind end as kind, subject, from_state as "from", to_state as "to",
              detail ->> 'reason' as reason, (detail ->> 'percent')::int as percent, (detail ->> 'minutes')::int as minutes, detail -> 'cause' as cause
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
  private growth(s: CapacitySettings, resources: { code: ResourceCode; state: CapacityState; limit: number | null; percent: number | null; peak: { percent: number | null } | null; cause: { more: boolean } | null }[], usage: { cpu_day: number | null; servers: number } | null) {
    const of = (c: ResourceCode) => resources.find((r) => r.code === c)!;
    const cpuDay = usage?.cpu_day == null ? null : percentOf(Number(usage.cpu_day), of('CPU').limit);
    const secondServer = cpuDay !== null && cpuDay >= s.growth.secondServerCpuPercent;
    const cache = (usage?.servers ?? 1) >= 2 && (of('DB_CONNECTIONS').peak?.percent ?? 0) >= s.growth.cacheDatabasePercent;
    return { memory: of('MEMORY').state === 'INCREASE' && of('MEMORY').cause?.more !== false, secondServer, cache, cpuDayPercent: cpuDay, ...s.growth };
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
