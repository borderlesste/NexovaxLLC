// Real PostgreSQL: Admin → Capacidad with its migration (samples, states, history, notices, restarts).
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI); it works in its own
// throwaway database (test/support/disposable-postgres.ts). Services and notices are in-memory doubles.
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('@sentry/nestjs', () => ({ captureMessage: jest.fn() }));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as Sentry from '@sentry/nestjs';
import { Pool } from 'pg';
import { config } from '../src/config';
import { CapacityService } from '../src/capacity/capacity.service';
import { CapacitySettings, DEFAULT_CAPACITY } from '../src/capacity/capacity-settings';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const ROLES = ['anon', 'authenticated', 'nexovax_api_runtime'];
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_cap${process.pid}`);
const MIGRATION = withRoles(readFileSync(resolve(__dirname, '../../supabase/migrations/20261227210000_nexovax_capacity.sql'), 'utf8'));
const FIXTURE = `
create schema storage;
create table storage.objects (id serial, metadata jsonb);
insert into storage.objects (metadata) values ('{"size": 1073741824}'), ('{"size": 1024}'), (null), ('{"size": "x"}');
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
create table public.system_setting_values (setting_key text, value jsonb, activated_at timestamptz, superseded_at timestamptz);
create table public.email_deliveries (template_code text not null default 'ORDER_CONFIRMED', status text, sent_at timestamptz, updated_at timestamptz default now());
create table public.users (id uuid primary key, locale text, status text);
create table public.roles (id int primary key, code text);
create table public.user_roles (user_id uuid, role_id int, revoked_at timestamptz, expires_at timestamptz);
insert into public.roles values (1, 'ADMIN'), (2, 'SUPPORT');
insert into public.users values ('00000000-0000-4000-8000-000000000001', 'es', 'ACTIVE'), ('00000000-0000-4000-8000-000000000002', 'es', 'ACTIVE');
insert into public.user_roles values ('00000000-0000-4000-8000-000000000001', 1), ('00000000-0000-4000-8000-000000000002', 2);
`;

withPostgres('Admin → Capacidad (PostgreSQL)', () => {
  let server: DisposablePostgres;
  let owner: Pool;
  let api: Pool;
  let s: CapacitySettings;
  let memory: { usedMb: number; limitMb: number | null; source: 'container' };
  let cpuSeconds: number;
  let stripeUp: boolean;
  const notified: any[] = [];
  const mailed: any[] = [];
  const weekly: any[] = [];
  const realFetch = global.fetch;
  const saved = { resend: config.resendApiKey };

  const db = () => ({
    many: async (sql: string, p: unknown[] = []) => (await api.query(sql, p as any[])).rows,
    one: async (sql: string, p: unknown[] = []) => (await api.query(sql, p as any[])).rows[0] ?? null,
    exec: async (sql: string, p: unknown[] = []) => (await api.query(sql, p as any[])).rowCount ?? 0,
  });
  const create = (instance = 'machine-a') => {
    const health: any = {
      check: async () => ({
        status: 'OPERATIONAL', checkedAt: '', detail: { database: { ok: true, ms: 2 }, processors: [{ name: 'Stripe', ok: stripeUp }], failedWebhooks: 0 },
        services: [{ code: 'WEB', status: 'OPERATIONAL' }, { code: 'PAYMENTS', status: stripeUp ? 'OPERATIONAL' : 'DOWN' }, { code: 'MESSAGING', status: 'OPERATIONAL' }, { code: 'CATALOG', status: 'OPERATIONAL' }],
      }),
    };
    const settings: any = { get: async (k: string) => (k === 'platform.capacity' ? s : true) };
    const c = new CapacityService(db() as any, settings, health, { enabled: false } as any, { notify: async (id: string, n: any) => void notified.push({ id, ...n }) } as any,
      {
        capacityAdmin: async (id: string, n: any, key: string, note?: any) => void mailed.push({ id, ...n.es, key, note: note?.[0] }),
        capacityWeekly: async (id: string, summary: any, key: string) => void weekly.push({ id, key, ...summary('es') }),
      } as any);
    Object.assign(c as any, { instance, meter: { memory: () => memory, cpu: () => ({ seconds: cpuSeconds, cores: 0.5, source: 'container' }) } });
    return c;
  };
  const q = async (sql: string, p: any[] = []) => (await owner.query(sql, p)).rows;
  const bells = () => notified.map((n) => n.title);
  const mails = () => mailed.map((n) => n.title);
  /** The hour and the day of now, in the panel's time zone: the moment of the weekly summary. */
  const weeklyNow = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', hour: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { emailWeekly: true, weeklyDay: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1, weeklyHour: Number(p.hour) };
  };

  beforeAll(async () => {
    server = await startDisposablePostgres();
    owner = new Pool({ ...server.connection, max: 2 });
    // In production the API signs in with a role that skips row security (the tables have no policies for anybody else).
    for (const r of ROLES) await owner.query(withRoles(`create role ${r}${r === 'nexovax_api_runtime' ? ' bypassrls' : ''}`));
    await owner.query(FIXTURE);
    await owner.query(MIGRATION);
    await owner.query(MIGRATION); // running it twice changes nothing
    await owner.query(withRoles(`grant usage on schema public to nexovax_api_runtime; grant select on public.system_setting_values, public.email_deliveries, public.users, public.roles, public.user_roles to nexovax_api_runtime;`));
    api = new Pool({ ...server.connection, max: 4, options: withRoles('-c role=nexovax_api_runtime') });
    global.fetch = jest.fn(async () => new Response('ok', { status: 200 })) as any;
  }, 60_000);

  afterAll(async () => {
    global.fetch = realFetch;
    (config as any).resendApiKey = saved.resend;
    await api?.end();
    if (owner) {
      for (const r of ROLES) await owner.query(withRoles(`drop owned by ${r}`)).catch(() => undefined);
      for (const r of ROLES) await owner.query(withRoles(`drop role if exists ${r}`)).catch(() => undefined);
      await owner.end();
    }
    await server?.stop();
  }, 60_000);

  beforeEach(async () => {
    await owner.query('truncate public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events, public.nx_capacity_jobs, public.email_deliveries, public.system_setting_values');
    s = { ...structuredClone(DEFAULT_CAPACITY), emailWeekly: false }; // its own tests switch it on
    memory = { usedMb: 254, limitMb: 512, source: 'container' };
    cpuSeconds = 0;
    stripeUp = true;
    notified.length = mailed.length = weekly.length = 0;
    (config as any).resendApiKey = 're_x';
    (Sentry.captureMessage as jest.Mock).mockClear();
  });

  it('a browser role can neither read the tables nor call the function', async () => {
    for (const role of ['anon', 'authenticated']) {
      const c = await owner.connect();
      try {
        await c.query(withRoles(`set role ${role}`));
        await expect(c.query('select * from public.nx_capacity_events')).rejects.toThrow(/permission denied/);
        await expect(c.query('select public.nx_capacity_database()')).rejects.toThrow(/permission denied/);
      } finally {
        await c.query('reset role');
        c.release();
      }
    }
  });

  it('shows every resource and service, with the real size of files and database', async () => {
    await q(`insert into public.email_deliveries (status, sent_at) select 'SENT', now() from generate_series(1, 8)`);
    const r = await create().report();
    const by = Object.fromEntries([...r.resources, ...r.services].map((x: any) => [x.code, x]));
    expect(by.MEMORY).toMatchObject({ state: 'OK', used: 254, limit: 512 });
    expect(by.EMAILS_DAY).toMatchObject({ state: 'OK', used: 8, limit: 100, percent: 8 });
    expect(by.STORAGE.used).toBeCloseTo(1, 3);
    expect(by.DB_SIZE.used).toBeGreaterThan(0);
    expect(by.DB_CONNECTIONS.used).toBeGreaterThan(0);
    expect(by.SHIPPING.state).toBe('OFF');
    expect(by.JOBS.state).toBe('OK');
    expect(r.counts).toMatchObject({ failing: 0, increase: 0 });
    expect(r.ready).toBe(true);
  });

  it('a memory peak is written at once and warns after two checks, only once', async () => {
    const c = create();
    memory.usedMb = 500;
    await c.tick();
    memory.usedMb = 250; // it went down again: the peak still counts
    expect((await q(`select used, max_value from public.nx_capacity_samples where metric = 'MEMORY'`))[0]).toEqual({ used: 500, max_value: 512 });
    expect(await c.check()).toBeNull();
    expect(bells()).toEqual([]);
    expect(await c.check()).toBe('Capacity: MEMORY OK > INCREASE');
    await c.check();
    expect(bells()).toEqual(['Al límite: Memoria del servidor']); // nothing shows that it is real use: a bigger server is not the first thing to do
    expect(notified[0]).toMatchObject({ id: '00000000-0000-4000-8000-000000000001', url: '/admin/capacidad', category: 'ACCOUNT' });
    expect(notified[0].body).toBe('Llegó al 98 % de su límite. No fueron las visitas ni un ataque: en ese momento había 0 peticiones por minuto, sin nada raro. Los datos no muestran el motivo. Esperar a ver si se repite. Solo si la tienda va lenta o falla: pasar el servidor de 512 MB a 2 GB en Render. Cuesta US$\u00a025.00 al mes.');
    expect(mailed).toEqual([expect.objectContaining({ title: 'Al límite: Memoria del servidor', body: 'Llegó al 98 % de su límite.', why: expect.stringContaining('no muestran el motivo'), todo: expect.stringContaining('Cuesta US$') })]);
    expect(await c.attention()).toEqual({ count: 1 });
    const r = await c.report();
    expect(r.resources[0]).toMatchObject({ code: 'MEMORY', state: 'INCREASE', used: 250 });
    expect(r.resources[0].peak!.used).toBe(500);
    expect(r.resources[0].cause).toMatchObject({ code: 'UNKNOWN', more: false });
    expect(r.growth.memory).toBe(false);
    expect(r.events[0].cause).toEqual({ code: 'UNKNOWN' });
    // A bigger server: the same peak is now a quarter of the limit.
    memory.limitMb = 2048;
    await c.check();
    expect(await c.check()).toBe('Capacity: MEMORY INCREASE > OK');
    expect(bells()).toHaveLength(1);
  });

  it('a service that stops: bell, e-mail and Sentry; and the same when it is back', async () => {
    const c = create();
    await c.check();
    stripeUp = false;
    await c.check();
    expect(notified).toEqual([]);
    await c.check();
    expect(bells()).toEqual(['Fallando: Pagos']);
    expect(mailed).toHaveLength(1);
    expect(Sentry.captureMessage).toHaveBeenCalledWith('Capacity: PAYMENTS is failing', expect.anything());
    const r = await c.report();
    expect(r.services.find((x) => x.code === 'PAYMENTS')).toMatchObject({ state: 'FAILING', reason: 'NO_ANSWER', names: ['Stripe'] });
    expect(r.services.find((x) => x.code === 'PAYMENTS')!.since).toBeTruthy();
    stripeUp = true;
    await owner.query(`update public.nx_capacity_states set since = now() - interval '95 minutes' where subject = 'PAYMENTS'`);
    await c.check();
    await c.check();
    expect(bells()).toEqual(['Fallando: Pagos', 'Ya funciona: Pagos']);
    expect(mails()).toEqual(['Fallando: Pagos', 'Ya funciona: Pagos']);
    expect(mailed[1].body).toContain('Duró 1 h 35 min.');
    expect((await c.report()).events.map((e: any) => [e.subject, e.from, e.to])).toEqual([['PAYMENTS', 'FAILING', 'OK'], ['PAYMENTS', 'OK', 'FAILING']]);
  });

  it('the switches are respected: no bell, no e-mail, or nothing measured at all', async () => {
    s.bellAlerts = false;
    stripeUp = false;
    let c = create();
    await c.check();
    await c.check();
    expect(notified).toEqual([]);
    expect(mailed).toHaveLength(1);
    s.enabled = false;
    await owner.query('truncate public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events');
    c = create();
    memory.usedMb = 511;
    await c.tick();
    expect(await c.check()).toBeNull();
    expect((await q('select count(*)::int as n from public.nx_capacity_samples'))[0].n).toBe(0);
  });

  it('each e-mail has its own switch, and the bell does not depend on them', async () => {
    Object.assign(s, { emailIncrease: false, emailRecovered: false });
    const c = create();
    memory.usedMb = 500;
    await c.tick();
    stripeUp = false;
    await c.check();
    await c.check();
    stripeUp = true;
    await c.check();
    await c.check();
    expect(bells().sort()).toEqual(['Al límite: Memoria del servidor', 'Fallando: Pagos', 'Ya funciona: Pagos']);
    expect(mails()).toEqual(['Fallando: Pagos']);
  });

  it('something that comes and goes: failures and recoveries together never pass the limit of e-mails; the bell goes on', async () => {
    s.confirmations = 1;
    const c = create();
    for (let i = 0; i < 4; i++) {
      stripeUp = false;
      await c.check();
      stripeUp = true;
      await c.check();
    }
    expect(bells()).toHaveLength(8);
    expect(mails()).toEqual(['Fallando: Pagos', 'Ya funciona: Pagos', 'Fallando: Pagos']); // repeatEmails = 3
    expect(mailed.map((x) => !!x.note)).toEqual([false, false, true]);
    expect(mailed[2].note).toContain('último correo sobre esto');
  });

  it('only the e-mails that are switched on count for that limit', async () => {
    Object.assign(s, { confirmations: 1, repeatEmails: 2, emailRecovered: false });
    const c = create();
    for (let i = 0; i < 3; i++) {
      stripeUp = false;
      await c.check();
      stripeUp = true;
      await c.check();
    }
    expect(mails()).toEqual(['Fallando: Pagos', 'Fallando: Pagos']);
    expect(mailed.map((x) => !!x.note)).toEqual([false, true]);
  });

  it('the day after the e-mails ran out: it works again, and the e-mail says that an increase is still needed', async () => {
    const run = async () => {
      const c = create();
      await q(`insert into public.nx_capacity_samples (metric, used, max_value, sampled_at) values ('EMAILS_DAY', 100, 100, now() - interval '3 hours')`);
      await q(`insert into public.nx_capacity_states (subject, state, since) values ('EMAILS_DAY', 'FAILING', now() - interval '3 hours')`);
      await c.check();
      expect(await c.check()).toBe('Capacity: EMAILS_DAY FAILING > INCREASE');
      return c;
    };
    const c = await run();
    expect(mailed).toEqual([expect.objectContaining({ title: 'Ya funciona: Correos por día', body: 'El fallo terminó. Duró 3 h. Pero llegó al 100 % de su límite y puede volver a pasar.', todo: expect.stringContaining('en Resend. Cuesta US$') })]);
    expect((await c.report()).resources.find((x) => x.code === 'EMAILS_DAY')!.state).toBe('INCREASE'); // the page says the same
    // Without the e-mail of the recoveries, the one of the increase goes out.
    await owner.query('truncate public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events');
    mailed.length = 0;
    s.emailRecovered = false;
    await run();
    expect(mails()).toEqual(['Necesita aumento: Correos por día']);
  });

  it('warns once a day, and at once, before the e-mails of the day run out', async () => {
    const c = create();
    await q(`insert into public.email_deliveries (status, sent_at) select 'SENT', now() from generate_series(1, 86)`);
    for (let i = 0; i < 4; i++) await c.check();
    expect(mails()).toEqual(['Quedan pocos correos por hoy']);
    expect(mailed[0].body).toContain('86 de los 100');
    expect(mailed[0].todo).toContain('Resend');
    expect(bells()).toEqual(['Quedan pocos correos por hoy']);
    expect((await c.report()).resources.find((x) => x.code === 'EMAILS_DAY')!.state).toBe('INCREASE');
    // At the limit no e-mail can go out any more: that is a failure, told in the bell too.
    await q(`insert into public.email_deliveries (status, sent_at) select 'SENT', now() from generate_series(1, 14)`);
    await c.check();
    await c.check();
    expect(bells()).toEqual(['Quedan pocos correos por hoy', 'Fallando: Correos por día']);
  });

  it('the weekly summary: one e-mail with what to watch, failures, restarts and outages', async () => {
    Object.assign(s, weeklyNow());
    memory.usedMb = 380; // 74 %
    await q(`insert into public.nx_capacity_states (subject, state) values ('MEMORY', 'WATCH')`);
    await q(`insert into public.nx_capacity_events (kind, subject, from_state, to_state, occurred_at) values
      ('STATE', 'WEB', 'OK', 'FAILING', now() - interval '9 days'), ('STATE', 'WEB', 'FAILING', 'OK', now() - interval '9 days'),
      ('STATE', 'PAYMENTS', 'OK', 'FAILING', now() - interval '50 hours'), ('STATE', 'PAYMENTS', 'FAILING', 'OK', now() - interval '49 hours')`);
    await q(`insert into public.nx_capacity_events (kind, subject, detail, occurred_at) values ('START', 'MEMORY', '{"reason": "RESTART", "percent": 97}', now() - interval '30 hours'), ('START', 'MEMORY', '{"reason": "DEPLOY"}', now() - interval '20 hours')`);
    // The server gave no sign of life for 40 minutes, 10 hours ago, and for 20 more than a week ago.
    await q(`insert into public.nx_capacity_events (kind, subject, detail, occurred_at) values ('START', 'MEMORY', '{"reason": "OUTAGE", "minutes": 40}', now() - interval '10 hours'), ('START', 'MEMORY', '{"reason": "OUTAGE", "minutes": 20}', now() - interval '8 days')`);
    const c = create();
    await c.check();
    await c.check();
    expect(weekly).toHaveLength(1);
    const w = weekly[0];
    expect(w.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(w.key).toMatch(/^capacity:week:\d{4}-\d{2}-\d{2}:00000000-/);
    expect(w.title).toBe('Resumen semanal: 1 por vigilar, 3 fallos o cortes');
    expect(w.sections.map((x: any) => x.heading)).toEqual(['Para vigilar', 'Fallos de la semana', 'El servidor se reinició solo', 'Cortes']);
    expect(w.sections[0].rows).toEqual([['Memoria del servidor', '74 %']]);
    expect(w.sections[1].rows).toEqual([[expect.stringMatching(/^Pagos · /), '1 h']]);
    expect(w.sections[2].rows).toEqual([[expect.any(String), 'Memoria al 97 %']]);
    expect(w.sections[3].rows).toEqual([[expect.any(String), 'Hasta 40 min']]);
    expect(mailed).toEqual([]);
    // The page's history shows the same outage among the other events, by date.
    const events: any[] = (await c.report()).events;
    expect(events.filter((e) => e.kind === 'OUTAGE').map((e) => [e.minutes, e.percent])).toEqual([[40, null], [20, null]]);
    expect(events.map((e) => +new Date(e.at))).toEqual(events.map((e) => +new Date(e.at)).sort((a, b) => b - a));
  });

  describe('outages', () => {
    const outages = () => q(`select (detail ->> 'minutes')::int as minutes from public.nx_capacity_events where detail ->> 'reason' = 'OUTAGE' order by id`);
    const silent = (minutes: number) => q(`update public.nx_capacity_states set updated_at = now() - make_interval(secs => $1) where subject = 'ALIVE'`, [minutes * 60]);
    const MIN = 60_000;

    it('a short one is recorded once, whoever comes back first', async () => {
      const t0 = Date.now();
      const c = create();
      await c.tick(t0);
      expect(await outages()).toEqual([]);
      await silent(5);
      await Promise.all([c.tick(t0 + 5 * MIN), create('machine-b').tick(t0 + 5 * MIN), create('machine-c').tick(t0 + 5 * MIN)]);
      expect(await outages()).toEqual([{ minutes: 5 }]);
      expect((await c.report()).events[0]).toMatchObject({ kind: 'OUTAGE', minutes: 5 });
      expect((await c.report()).counts).toMatchObject({ failing: 0, increase: 0 }); // the row of the sign of life is not a resource
      // The start that follows is still a crash of the same machine, not a new one.
      await q(`insert into public.nx_capacity_events (kind, subject, detail, occurred_at) values ('START', 'MEMORY', '{"reason": "DEPLOY", "instance": "machine-a", "version": "v1"}', now() - interval '2 hours')`);
      await create().recordStart();
      expect(bells()).toEqual(['El servidor se reinició solo']);
    });

    it('a new version is not an outage: its server starts before the other one stops', async () => {
      const t0 = Date.now();
      const old = create('machine-a');
      await old.tick(t0);
      await silent(1);
      await old.tick(t0 + MIN);
      const next = create('machine-b'); // both run for a while
      await next.tick(t0 + MIN + 15_000);
      await silent(1); // the old one is gone
      await next.tick(t0 + 2 * MIN + 15_000);
      await silent(2.5); // even with a slow change
      await create('machine-c').tick(t0 + 5 * MIN);
      expect(await outages()).toEqual([]);
    });

    it('from the minutes of the settings on; with the measuring switched off it does not count', async () => {
      const t0 = Date.now();
      const c = create();
      s.outageMinutes = 10;
      await c.tick(t0);
      await silent(9);
      await c.tick(t0 + 9 * MIN);
      expect(await outages()).toEqual([]);
      await silent(60);
      await q(`insert into public.system_setting_values values ('platform.capacity', '{"enabled": false}', now() - interval '61 minutes', now() - interval '1 minute'), ('platform.capacity', '{"enabled": true}', now() - interval '1 minute', null)`);
      await c.tick(t0 + 69 * MIN);
      expect(await outages()).toEqual([]);
      await owner.query('truncate public.system_setting_values');
      await silent(11);
      await c.tick(t0 + 80 * MIN);
      expect(await outages()).toEqual([{ minutes: 11 }]);
    });

    it('a sign of life that could not be written is tried again on the next tick', async () => {
      const c = create();
      const t0 = Date.now();
      await c.tick(t0);
      await silent(4);
      const real = (c as any).db;
      (c as any).db = { ...real, exec: async () => { throw new Error('no connection'); } };
      await c.tick(t0 + MIN);
      (c as any).db = real;
      await c.tick(t0 + MIN + 15_000);
      expect(await outages()).toEqual([{ minutes: 4 }]);
    });
  });

  it('the weekly summary also goes out when all is well, waits without e-mails left and can be switched off', async () => {
    Object.assign(s, weeklyNow());
    await q(`insert into public.email_deliveries (status, sent_at) select 'SENT', now() from generate_series(1, 100)`);
    const c = create();
    await c.check();
    expect(weekly).toEqual([]);
    await owner.query('truncate public.email_deliveries, public.nx_capacity_states, public.nx_capacity_events, public.nx_capacity_samples');
    await c.check();
    expect(weekly.map((w) => [w.title, w.sections])).toEqual([['Resumen semanal: todo bien', []]]);
    s.emailWeekly = false;
    await create().check();
    expect(weekly).toHaveLength(1);
  });

  it('the processor is the average of five minutes', async () => {
    const c = create();
    const t0 = Date.now();
    (c as any).window = { at: t0, seconds: 0, peakMb: 100 };
    cpuSeconds = 30; // 30 s of work in 300 s with half a core = 20 %
    await c.tick(t0 + 300_000);
    expect(await q(`select metric, used, max_value from public.nx_capacity_samples where metric in ('CPU', 'MEMORY') order by metric`)).toEqual([{ metric: 'CPU', used: 0.1, max_value: 0.5 }, { metric: 'MEMORY', used: 254, max_value: 512 }]);
  });

  describe('why', () => {
    const arenas = process.env.MALLOC_ARENA_MAX;
    beforeEach(() => void delete process.env.MALLOC_ARENA_MAX);
    afterAll(() => void (arenas === undefined ? delete process.env.MALLOC_ARENA_MAX : (process.env.MALLOC_ARENA_MAX = arenas)));
    const sample = (metric: string, used: number, minutesAgo: number, instance = 'machine-a', max: number | null = null) =>
      q(`insert into public.nx_capacity_samples (metric, instance, used, max_value, sampled_at) values ($1, $2, $3, $4, now() - make_interval(secs => $5::float8 * 60))`, [metric, instance, used, max, minutesAgo]);
    /** Two days of a quiet shop: 20 requests every 5 minutes. */
    const quiet = () => q(`insert into public.nx_capacity_samples (metric, instance, used, sampled_at) select 'TRAFFIC', 'machine-a', 20, now() - make_interval(mins => 5 * n) from generate_series(12, 576) n`);
    /** 31 December 2026: 57 hours from 124 MB up to the limit, with the processor almost idle. */
    const december = async (ago = 0) => {
      await q(`insert into public.nx_capacity_events (kind, subject, detail, occurred_at) values ('START', 'MEMORY', '{"reason": "DEPLOY", "instance": "old"}', now() - make_interval(mins => $1::int))`, [ago + 57 * 60]);
      for (const [mb, before] of [[124, 57 * 60 - 5], [239, 56 * 60], [375, 41 * 60], [447, 18 * 60], [474, 60], [474, 20], [511.5, 0]]) await sample('MEMORY', mb, ago + before, 'old', 512);
      for (const before of [3000, 2000, 1000, 10]) await sample('CPU', 0.05, ago + before, 'old', 0.5);
    };
    const memoryCause = async (c = create(), locale: any = 'es') => (await c.report(true, locale)).resources[0];

    it('the peak of 31 December: the server fills by itself, and the free setting goes before a bigger server', async () => {
      await december(60 * 20);
      const r = await memoryCause();
      expect(r).toMatchObject({ state: 'INCREASE', cause: { code: 'FILLING', more: false } });
      expect(r.cause!.text).toBe('Es el propio servidor, no mucha demanda ni un ataque: guarda memoria que ya no usa. Arrancó con 124 MB y en 2 días subió poco a poco hasta 474 MB, con el procesador casi libre (10 % de media).');
      expect(r.cause!.todo).toContain('MALLOC_ARENA_MAX');
      expect(r.cause!.todo).not.toContain('US$');
      // With the setting in place and the new server well below the limit there is nothing else to do.
      process.env.MALLOC_ARENA_MAX = '2';
      const c = create();
      Object.assign(c as any, { ownPeakMb: 230, startedAt: Date.now() - 3 * 3_600_000 });
      expect((await memoryCause(c)).cause!.todo).toBe('Nada por ahora: el servidor arrancó de nuevo hace 3 h y desde entonces no pasó del 45 %.');
    });

    it('if it fills again with the setting in place, then it is time for a bigger server', async () => {
      process.env.MALLOC_ARENA_MAX = '2';
      await december(0);
      const c = create('old');
      Object.assign(c as any, { ownPeakMb: 511, startedAt: Date.now() - 57 * 3_600_000 });
      expect((await memoryCause(c)).cause!.todo).toMatch(/^Reiniciar el servidor .*: pasar el servidor de 512 MB a 2 GB en Render\. Cuesta US\$/);
    });

    it('a robot gives the last push: it is named too, also in the history', async () => {
      await december(0);
      await sample('TRAFFIC', 400, 1, 'old');
      await sample('TRAFFIC_ROBOTS', 390, 1, 'old');
      await sample('ROBOT:tphotobot', 380, 1, 'old');
      const c = create();
      expect((await memoryCause(c)).cause!.text).toMatch(/ El último empujón lo dio un robot: «tphotobot»\.$/);
      await c.check();
      await c.check();
      expect((await c.report()).events[0].cause).toEqual({ code: 'FILLING' });
      expect(notified[0].title).toBe('Al límite: Memoria del servidor');
    });

    it('the crash itself: the notice says why, and the history keeps it', async () => {
      await december(1);
      await create('old').recordStart();
      expect(notified[0].title).toBe('El servidor se reinició solo');
      expect(notified[0].body).toContain('Es el propio servidor');
      expect(mailed[0]).toMatchObject({ why: expect.stringContaining('memoria que ya no usa'), todo: expect.stringContaining('MALLOC_ARENA_MAX') });
      expect((await create('old').report()).events[0]).toMatchObject({ reason: 'RESTART', cause: { code: 'FILLING' } });
    });

    it('many visits are real demand: then the bigger plan is the answer', async () => {
      await quiet();
      await sample('MEMORY', 490, 2, 'machine-a', 512);
      await sample('TRAFFIC', 600, 2);
      await sample('TRAFFIC_ROBOTS', 30, 2);
      await sample('VISITORS', 45, 2);
      const r = await create().report(true, 'es');
      expect(r.resources[0].cause).toMatchObject({ code: 'VISITS', more: true, text: 'Hay mucha demanda: 120 peticiones por minuto, de 45 visitantes distintos. Lo normal son 4.', todo: expect.stringMatching(/^Pasar el servidor de 512 MB a 2 GB/) });
      expect(r.growth.memory).toBe(true);
    });

    it('a robot and an attack are told from demand, in the language of the panel', async () => {
      await quiet();
      await sample('MEMORY', 490, 2, 'machine-a', 512);
      await sample('TRAFFIC', 600, 2);
      await sample('TRAFFIC_ROBOTS', 590, 2);
      await sample('ROBOT:tphotobot', 580, 2);
      await sample('ROBOT:bingbot', 10, 2);
      expect((await memoryCause(create(), 'en')).cause).toMatchObject({ code: 'ROBOT', more: false, text: 'It was not buyers but a robot going through the store: «tphotobot». 98% of the 120 requests a minute came from robots.' });
      await sample('TRAFFIC_REFUSED', 340, 2);
      expect((await memoryCause()).cause).toMatchObject({ code: 'ATTACK', more: false, text: expect.stringContaining('340 peticiones'), todo: expect.stringMatching(/^En Vercel, abre Firewall/) });
    });

    it('an automatic task, the start of the server, or nothing at all: it only says what the data shows', async () => {
      await sample('CPU', 0.48, 3, 'machine-a', 0.5);
      await sample('MEMORY', 120, 5, 'machine-a', 512);
      const cpu = async () => {
        const c = create();
        Object.assign(c as any, { ticks: [{ at: Date.now() - 60_000, seconds: 0 }] });
        return (await c.report(true)).resources[1].cause!;
      };
      expect((await cpu()).text).toBe('El servidor acababa de arrancar. Los primeros minutos trabaja más y es normal.');
      await q(`insert into public.nx_capacity_events (kind, subject, detail, occurred_at) values ('START', 'MEMORY', '{"reason": "DEPLOY", "instance": "machine-a"}', now() - interval '5 hours')`);
      await sample('MEMORY', 120, 295, 'machine-a', 512);
      expect((await cpu()).text).toBe('De ese momento no hay datos de visitas. Los datos no muestran el motivo.');
      await sample('TASK:syncTracking', 45, 3);
      expect(await cpu()).toMatchObject({ code: 'TASK', text: 'Coincidió con una tarea automática del propio servidor («syncTracking»), que tardó 45 segundos.' });
    });

    it('e-mails: what kind they were; files: how much they grew', async () => {
      await q(`insert into public.email_deliveries (template_code, status, sent_at) select 'EMAIL_VERIFICATION', 'SENT', now() from generate_series(1, 70)`);
      await q(`insert into public.email_deliveries (template_code, status, sent_at) select 'SELLER_NEW_ORDER', 'SENT', now() from generate_series(1, 20)`);
      await q(`insert into public.email_deliveries (template_code, status, sent_at) values ('ORDER_CONFIRMED', 'SENT', now() - interval '3 days')`);
      await sample('STORAGE', 0.5, 60 * 24 * 10, '');
      s.limits.storageGb = 1.1;
      const r = await create().report(true);
      expect(r.resources.find((x) => x.code === 'EMAILS_DAY')!.cause).toMatchObject({ code: 'MAILS', more: true, text: 'Lo que más se envió fueron correos de cuentas nuevas y contraseñas: 70 de 90. Si no esperabas tantas cuentas nuevas, puede ser un robot creándolas.' });
      expect(r.resources.find((x) => x.code === 'STORAGE')!.cause).toMatchObject({ code: 'GROWTH', text: expect.stringMatching(/En los últimos 10 días pasó de 512 MB a 1 GB\.$/) });
    });

    it('each sample of the memory keeps what was going on: totals only, never an address', async () => {
      const c = create();
      const hit = (agent: string | undefined, status = 200, url = '/api/products', headers = {}) => c.traffic.count({ originalUrl: url, method: 'GET', headers: { ...(agent ? { 'user-agent': agent } : {}), ...headers }, clientIp: '203.0.113.9' }, status);
      for (let i = 0; i < 3; i++) hit('tphotobot/0.1 (+https://crawler.example.com/bot)');
      hit('Mozilla/5.0', 429);
      hit('Mozilla/5.0', 200, '/api/admin/capacity');
      await c.jobDone('syncTracking', undefined, 31_000);
      const t0 = Date.now();
      (c as any).window = { at: t0 - 300_000, seconds: 0, peakMb: 254 };
      await c.tick(t0);
      const rows = await q(`select metric, used, instance from public.nx_capacity_samples where metric not in ('MEMORY', 'CPU') order by metric`);
      expect(rows.filter((r) => r.metric !== 'VISITORS').map((r) => [r.metric, r.used])).toEqual([['ROBOT:tphotobot', 3], ['TASK:syncTracking', 31], ['TRAFFIC', 4], ['TRAFFIC_REFUSED', 1], ['TRAFFIC_ROBOTS', 3]]);
      expect(JSON.stringify(rows)).not.toContain('203.0.113.9');
    });
  });

  it('tells a crash from a new version', async () => {
    const env = process.env.RENDER_GIT_COMMIT;
    try {
      process.env.RENDER_GIT_COMMIT = 'v1';
      await create('a').recordStart();
      process.env.RENDER_GIT_COMMIT = 'v2';
      await create('b').recordStart();
      expect(notified).toEqual([]);
      await q(`insert into public.nx_capacity_samples (metric, instance, used, max_value, sampled_at) values ('MEMORY', 'b', 509, 512, now() - interval '1 minute')`);
      await create('b').recordStart();
      expect(bells()).toEqual(['El servidor se reinició solo']);
      expect(notified[0].body).toContain('99 %');
      expect(mailed).toHaveLength(1);
      expect((await q(`select detail ->> 'reason' as r from public.nx_capacity_events order by id`)).map((x) => x.r)).toEqual(['FIRST', 'DEPLOY', 'RESTART']);
      const c = create('b');
      const r = await c.report();
      expect(r.restarts).toBe(1);
      expect(r.lastRestart).toMatchObject({ percent: 99 });
      expect((await c.history('MEMORY', 7)).restarts).toHaveLength(1);
      expect((await c.history('MEMORY', 7)).points).toHaveLength(1);
    } finally {
      if (env === undefined) delete process.env.RENDER_GIT_COMMIT; else process.env.RENDER_GIT_COMMIT = env;
    }
  });

  it('a scheduled task that fails again and again is shown until it works', async () => {
    const c = create();
    const jobs = async () => (await c.report(true)).services.find((x) => x.code === 'JOBS');
    await c.jobDone('fx');
    await c.jobDone('fx', new Error('boom'));
    expect(await jobs()).toMatchObject({ state: 'OK' });
    await c.jobDone('fx', new Error('boom'));
    expect(await jobs()).toMatchObject({ state: 'WATCH', names: ['fx'] });
    await c.jobDone('fx');
    expect(await jobs()).toMatchObject({ state: 'OK' });
  });

  it('scheduled tasks that no longer run are a failure', async () => {
    const c = create();
    (c as any).startedAt = Date.now() - 3_600_000;
    expect((await c.report()).services.find((x) => x.code === 'JOBS')).toMatchObject({ state: 'FAILING', reason: 'STALLED' });
  });

  it('three refused e-mails in a row are a failure; one is not', async () => {
    const c = create();
    const mail = async () => (await c.report(true)).services.find((x) => x.code === 'EMAIL')!.state;
    await q(`insert into public.email_deliveries (status, sent_at, updated_at) select 'SENT', now(), now() - interval '1 hour' from generate_series(1, 20)`);
    await q(`insert into public.email_deliveries (status) values ('FAILED')`);
    expect(await mail()).toBe('OK');
    await q(`insert into public.email_deliveries (status) values ('FAILED'), ('FAILED')`);
    expect(await mail()).toBe('FAILING');
  });

  it('deletes what is older than the history', async () => {
    await q(`insert into public.nx_capacity_samples (metric, used, sampled_at) values ('CPU', 1, now() - interval '91 days'), ('CPU', 1, now() - interval '89 days')`);
    await q(`insert into public.nx_capacity_events (kind, subject, occurred_at) values ('STATE', 'CPU', now() - interval '91 days')`);
    await create().check();
    expect((await q(`select count(*)::int as n from public.nx_capacity_samples where metric = 'CPU'`))[0].n).toBe(1);
    expect((await q(`select count(*)::int as n from public.nx_capacity_events`))[0].n).toBe(0);
  });

  it('works before the migration runs: values of the moment, no history', async () => {
    const c = create();
    (c as any).ready = async () => false;
    await c.tick();
    expect(await c.check()).toBeNull();
    const r = await c.report();
    expect(r.ready).toBe(false);
    expect(r.resources[0]).toMatchObject({ code: 'MEMORY', used: 254, state: 'OK' });
    expect(r.resources.find((x) => x.code === 'DB_SIZE')!.state).toBe('UNKNOWN');
    expect(await c.history('CPU', 1)).toMatchObject({ points: [] });
    expect(await c.attention()).toEqual({ count: 0 });
  });
});
