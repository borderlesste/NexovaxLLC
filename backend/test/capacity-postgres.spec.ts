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
create table public.email_deliveries (status text, sent_at timestamptz, updated_at timestamptz default now());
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
      { capacityAdmin: async (id: string, n: any, key: string) => void mailed.push({ id, title: n.es.title, key }) } as any);
    Object.assign(c as any, { instance, meter: { memory: () => memory, cpu: () => ({ seconds: cpuSeconds, cores: 0.5, source: 'container' }) } });
    return c;
  };
  const q = async (sql: string, p: any[] = []) => (await owner.query(sql, p)).rows;
  const bells = () => notified.map((n) => n.title);

  beforeAll(async () => {
    server = await startDisposablePostgres();
    owner = new Pool({ ...server.connection, max: 2 });
    // In production the API signs in with a role that skips row security (the tables have no policies for anybody else).
    for (const r of ROLES) await owner.query(withRoles(`create role ${r}${r === 'nexovax_api_runtime' ? ' bypassrls' : ''}`));
    await owner.query(FIXTURE);
    await owner.query(MIGRATION);
    await owner.query(MIGRATION); // running it twice changes nothing
    await owner.query(withRoles(`grant usage on schema public to nexovax_api_runtime; grant select on public.email_deliveries, public.users, public.roles, public.user_roles to nexovax_api_runtime;`));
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
    await owner.query('truncate public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events, public.nx_capacity_jobs, public.email_deliveries');
    s = structuredClone(DEFAULT_CAPACITY);
    memory = { usedMb: 254, limitMb: 512, source: 'container' };
    cpuSeconds = 0;
    stripeUp = true;
    notified.length = mailed.length = 0;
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
    expect(bells()).toEqual(['Necesita aumento: Memoria del servidor']);
    expect(notified[0]).toMatchObject({ id: '00000000-0000-4000-8000-000000000001', url: '/admin/capacidad', category: 'ACCOUNT' });
    expect(notified[0].body).toContain('98 %');
    expect(mailed).toEqual([]); // the e-mail is for failures
    expect(await c.attention()).toEqual({ count: 1 });
    const r = await c.report();
    expect(r.resources[0]).toMatchObject({ code: 'MEMORY', state: 'INCREASE', used: 250 });
    expect(r.resources[0].peak!.used).toBe(500);
    expect(r.growth.memory).toBe(true);
    // A bigger server: the same peak is now a quarter of the limit.
    memory.limitMb = 2048;
    await c.check();
    expect(await c.check()).toBe('Capacity: MEMORY INCREASE > OK');
    expect(bells()).toHaveLength(1);
  });

  it('a service that stops: bell, e-mail and Sentry; and a bell when it is back', async () => {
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
    await c.check();
    await c.check();
    expect(bells()).toEqual(['Fallando: Pagos', 'Ya funciona: Pagos']);
    expect(mailed).toHaveLength(1);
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

  it('the processor is the average of five minutes', async () => {
    const c = create();
    const t0 = Date.now();
    (c as any).window = { at: t0, seconds: 0, peakMb: 100 };
    cpuSeconds = 30; // 30 s of work in 300 s with half a core = 20 %
    await c.tick(t0 + 300_000);
    expect(await q(`select metric, used, max_value from public.nx_capacity_samples order by metric`)).toEqual([{ metric: 'CPU', used: 0.1, max_value: 0.5 }, { metric: 'MEMORY', used: 254, max_value: 512 }]);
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
