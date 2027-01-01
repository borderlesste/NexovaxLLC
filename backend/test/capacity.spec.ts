import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('@sentry/nestjs', () => ({ captureMessage: jest.fn() }));

import { CAPACITY_RULES, DEFAULT_CAPACITY, invalidCapacity, normalizeCapacity } from '../src/capacity/capacity-settings';
import { duration, failingNotice, increaseNotice, LAST_MAIL_NOTE, quotaNotice, recoveredNotice, restartNotice, WeeklyData, weeklySummary } from '../src/capacity/capacity-notices';
import { nextState, RESOURCES, resourceState, SERVICES, startReason, StoredState, weeklyDue } from '../src/capacity/capacity-state';
import { MailService } from '../src/mail/mail.service';
import { ServerMeter } from '../src/capacity/server-meter';
import { type Cause, explain, findCause, mailGroup, type PeakFacts, type PeakTraffic } from '../src/capacity/capacity-causes';
import { robotName, TrafficCounter } from '../src/capacity/capacity-traffic';
import { config } from '../src/config';
import { PhotoCache } from '../src/media/photo-cache';
import { HealthController } from '../src/health.controller';
import { localizeMessage } from '../src/common/i18n-errors';

const MB = 1024 * 1024;
const meter = (files: Record<string, string>) => new ServerMeter((p) => files[p] ?? null);

describe('memory and processor of the server', () => {
  it('reads the container: file cache that can be dropped does not count', () => {
    const m = meter({
      '/sys/fs/cgroup/memory.current': String(300 * MB), '/sys/fs/cgroup/memory.max': String(512 * MB), '/sys/fs/cgroup/memory.stat': `anon 1\ninactive_file ${46 * MB}\nactive_file 5`,
      '/sys/fs/cgroup/cpu.stat': 'usage_usec 2500000\nuser_usec 1', '/sys/fs/cgroup/cpu.max': '50000 100000',
    });
    expect(m.memory()).toEqual({ usedMb: 254, limitMb: 512, source: 'container' });
    expect(m.cpu()).toEqual({ seconds: 2.5, cores: 0.5, source: 'container' });
  });

  it('reads the older layout too', () => {
    const m = meter({
      '/sys/fs/cgroup/memory/memory.usage_in_bytes': String(200 * MB), '/sys/fs/cgroup/memory/memory.limit_in_bytes': String(512 * MB), '/sys/fs/cgroup/memory/memory.stat': `cache 9\ntotal_inactive_file ${20 * MB}`,
      '/sys/fs/cgroup/cpuacct/cpuacct.usage': '3000000000', '/sys/fs/cgroup/cpu/cpu.cfs_quota_us': '100000', '/sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000',
    });
    expect(m.memory()).toEqual({ usedMb: 180, limitMb: 512, source: 'container' });
    expect(m.cpu()).toEqual({ seconds: 3, cores: 1, source: 'container' });
  });

  it('without a limit in the container it says so, and outside one it measures this process', () => {
    expect(meter({ '/sys/fs/cgroup/memory.current': String(10 * MB), '/sys/fs/cgroup/memory.max': 'max' }).memory().limitMb).toBeNull();
    expect(meter({ '/sys/fs/cgroup/memory/memory.usage_in_bytes': '1', '/sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712' }).memory().limitMb).toBeNull();
    expect(meter({ '/sys/fs/cgroup/cpu.stat': 'usage_usec 1', '/sys/fs/cgroup/cpu.max': 'max 100000' }).cpu().cores).toBeNull();
    const none = meter({});
    expect(none.memory()).toMatchObject({ limitMb: null, source: 'process' });
    expect(none.memory().usedMb).toBeGreaterThan(1);
    expect(none.cpu().seconds).toBeGreaterThan(0);
  });
});

describe('state of a resource', () => {
  const s = DEFAULT_CAPACITY;
  it('memory is judged by its highest value of the last days, not by the one of now', () => {
    expect(resourceState('MEMORY', 254, 512, 509, s)).toBe('INCREASE');
    expect(resourceState('MEMORY', 254, 512, 384, s)).toBe('WATCH');
    expect(resourceState('MEMORY', 254, 512, 300, s)).toBe('OK');
    // After moving to a bigger server the old peak is compared with the new limit.
    expect(resourceState('MEMORY', 254, 2048, 509, s)).toBe('OK');
  });

  it('e-mails and connections fail at their limit; space is only charged as extra', () => {
    expect(resourceState('EMAILS_DAY', 100, 100, null, s)).toBe('FAILING');
    expect(resourceState('DB_CONNECTIONS', 60, 60, null, s)).toBe('FAILING');
    expect(resourceState('DB_SIZE', 9, 8, null, s)).toBe('INCREASE');
    expect(resourceState('MEMORY', 512, 512, null, s)).toBe('INCREASE');
  });

  it('no limit = fine; no reading = unknown', () => {
    expect(resourceState('EMAILS_DAY', 5000, null, 9000, s)).toBe('OK');
    expect(resourceState('DB_SIZE', null, 8, null, s)).toBe('UNKNOWN');
  });
});

describe('changes of state are confirmed before they count', () => {
  const t = (n: number) => new Date(1_800_000_000_000 + n * 300_000);
  const run = (seen: any[], confirmations = 2) => {
    let row: StoredState | null = null;
    return seen.map((x, i) => {
      const r = nextState(row, x, confirmations, t(i));
      row = r.row;
      return r.from === undefined ? null : `${r.from}>${r.row.state}`;
    });
  };
  it('one bad answer is not a failure; two in a row are, and so is coming back', () => {
    expect(run(['OK', 'FAILING', 'OK', 'FAILING', 'FAILING', 'OK', 'FAILING', 'OK', 'OK'])).toEqual([null, null, null, null, 'OK>FAILING', null, null, null, 'FAILING>OK']);
  });
  it('a different bad answer starts the count again', () => {
    expect(run(['WATCH', 'FAILING', 'WATCH', 'WATCH'])).toEqual([null, null, null, 'OK>WATCH']);
  });
  it('switched off or without a reading: nothing to announce', () => {
    expect(run(['OFF', 'OK', 'OFF', 'UNKNOWN'])).toEqual([null, null, null, null]);
    expect(run(['OFF', 'FAILING', 'FAILING'])).toEqual([null, null, 'OK>FAILING']);
    const row: StoredState = { state: 'FAILING', since: t(0), pending: null, pendingCount: 0 };
    expect(nextState(row, 'UNKNOWN', 2, t(1)).row).toBe(row);
  });
  it('with one confirmation it counts at once', () => expect(run(['FAILING'], 1)).toEqual(['OK>FAILING']));
});

describe('why the server started', () => {
  it('the same machine again = it was restarted; another machine = new version or a planned start', () => {
    expect(startReason(null, { instance: 'a', version: '1' })).toBe('FIRST');
    expect(startReason({ instance: 'a', version: '1' }, { instance: 'a', version: '1' })).toBe('RESTART');
    expect(startReason({ instance: 'a', version: '1' }, { instance: 'b', version: '2' })).toBe('DEPLOY');
    expect(startReason({ instance: 'a', version: '1' }, { instance: 'b', version: '1' })).toBe('START');
  });
});

describe('settings', () => {
  it('missing or impossible numbers fall back to the defaults; 0 means no limit where it makes sense', () => {
    expect(normalizeCapacity(null)).toEqual(DEFAULT_CAPACITY);
    const v = normalizeCapacity({ watchPercent: 60, peakDays: 'x', limits: { emailsPerDay: 0, serverMemoryMb: 0 }, emailAlerts: false });
    expect(v).toMatchObject({ watchPercent: 60, increasePercent: 85, peakDays: 7, emailAlerts: false, limits: { emailsPerDay: 0, serverMemoryMb: 512, databaseGb: 8 } });
    // Settings saved before these e-mails existed: they start switched on, on Mondays at 9.
    expect(v).toMatchObject({ emailIncrease: true, emailRecovered: true, emailWeekly: true, weeklyDay: 1, weeklyHour: 9, repeatEmails: 3, outageMinutes: 3 });
    expect(normalizeCapacity({ emailWeekly: false, weeklyDay: 8, weeklyHour: 0 })).toMatchObject({ emailWeekly: false, weeklyDay: 1, weeklyHour: 0 });
    expect(normalizeCapacity({ watchPercent: 90, increasePercent: 80 })).toMatchObject({ watchPercent: 70, increasePercent: 85 });
  });
  it('explains what is wrong, in the five languages', () => {
    expect(invalidCapacity(DEFAULT_CAPACITY)).toBeNull();
    expect(invalidCapacity('x')).toBe('Ajustes de capacidad inválidos.');
    expect(invalidCapacity({ watchPercent: 5 })).toBe('Vigilar desde: debe ser un número entre 10 y 98.');
    expect(invalidCapacity({ limits: { databaseGb: '' } })).toBe('Espacio de la base de datos: debe ser un número entre 0 y 100000.');
    expect(invalidCapacity({ confirmations: 1.5 })).toContain('Comprobaciones seguidas');
    const order = invalidCapacity({ watchPercent: 85, increasePercent: 85 })!;
    for (const m of ['Ajustes de capacidad inválidos.', order, ...Object.values(CAPACITY_RULES).map((r) => `${r.label}: debe ser un número entre ${r.min} y ${r.max}.`)])
      for (const l of ['en', 'fr', 'ht', 'pt'] as const) {
        const out = localizeMessage(m, l);
        expect([l, m, out]).not.toEqual([l, m, m]);
        expect(out).not.toMatch(/debe ser/);
        if (m.includes(':')) expect(out.split(':')[0].trim()).not.toBe(''); // the label is translated with it
      }
  });
});

describe('notices', () => {
  const plan = { next: DEFAULT_CAPACITY.next, serverMb: 512 };
  it('exist in the five languages for everything that is watched', () => {
    for (const subject of [...RESOURCES, ...SERVICES])
      for (const n of [failingNotice(subject), increaseNotice(subject, 88, plan), increaseNotice(subject, 88, { ...plan, serverMb: null }), ...(['OK', 'WATCH', 'INCREASE'] as const).map((to) => recoveredNotice(subject, 35, to, 96, plan)), quotaNotice(86, 100, plan)])
        for (const l of ['es', 'en', 'fr', 'ht', 'pt'] as const) {
          expect(n[l].title).toBeTruthy();
          expect(n[l].body).toBeTruthy();
          expect(`${n[l].title} ${n[l].body} ${n[l].todo ?? ''}`).not.toMatch(/undefined|null|NaN/);
        }
    expect(restartNotice(99.4).es.body).toMatch(/^La memoria estaba al 99 %\. /);
    expect(restartNotice(null).es.body).toMatch(/^La tienda/);
  });

  it('an increase says what to do and what it costs, with the plans of the settings', () => {
    const bigger = increaseNotice('MEMORY', 91, { serverMb: 512, next: { ...DEFAULT_CAPACITY.next, serverMemoryMb: 1536, serverMonthlyUsd: 14.5 } });
    expect(bigger.en).toEqual({ title: 'Needs an upgrade: Server memory', body: 'It reached 91% of its limit.', todo: 'Move the server from 512 MB to 1.5 GB in Render. It costs $14.50 a month.' });
    expect(bigger.pt.todo).toContain('1,5 GB');
    // Already on a server of that size or bigger: the price in the settings is no longer the one of the next.
    expect(increaseNotice('MEMORY', 91, { ...plan, serverMb: 2048 }).es.todo).toBe('Pasar al siguiente tamaño del servidor en Render. Mira allí el precio antes de cambiar.');
    expect(increaseNotice('EMAILS_MONTH', 91, plan).en.todo).toBe('Move to the plan with 50,000 e-mails a month in Resend. It costs $20.00 a month.');
    expect(increaseNotice('CPU', 91, plan).en.todo).toBe('Move to a server with more processor in Render. The next one, with 2 GB of memory, costs $25.00 a month.');
  });

  it('every increase says the price or where to see it', () => {
    for (const serverMb of [512, 2048, null])
      for (const subject of RESOURCES) {
        const n = increaseNotice(subject, 91, { ...plan, serverMb });
        expect([subject, serverMb, n.es.todo]).toEqual([subject, serverMb, expect.stringMatching(/US\$|precio/)]);
        expect([subject, serverMb, n.pt.todo]).toEqual([subject, serverMb, expect.stringMatching(/US\$|preço/)]);
      }
  });

  it('a recovery says that there is nothing to do only when it is so', () => {
    expect(recoveredNotice('PAYMENTS', 35, 'OK', null, plan).es).toEqual({ title: 'Ya funciona: Pagos', body: 'El fallo terminó. Duró 35 min. No tienes que hacer nada.' });
    expect(recoveredNotice('EMAILS_DAY', 35, 'WATCH', 72, plan).es.body).toContain('No tienes que hacer nada.'); // as the page: nothing to do for now
    expect(recoveredNotice('PAYMENTS', 35, 'WATCH', null, plan).es).toEqual({ title: 'Ya funciona: Pagos', body: 'El fallo terminó. Duró 35 min. Todavía tiene algún problema: míralo en Capacidad.' });
    const still = recoveredNotice('EMAILS_DAY', 180, 'INCREASE', 100, plan);
    expect(still.es.body).toBe('El fallo terminó. Duró 3 h. Pero llegó al 100 % de su límite y puede volver a pasar.');
    expect(still.es.todo).toMatch(/^Pasar al plan de 50,?000 correos al mes en Resend\. Cuesta US\$/);
    expect(still.en.body).toContain('reached 100% of its limit');
  });

  it('durations are short and readable', () => {
    expect([0.2, 35, 60, 200, 2880, 5000].map((m) => duration(m, 'es'))).toEqual(['1 min', '35 min', '1 h', '3 h 20 min', '2 días', '3 días']);
    expect(duration(2880, 'ht')).toBe('2 jou');
  });
});

describe('weekly summary', () => {
  const s = { weeklyDay: 1, weeklyHour: 9 };
  it('is due from its day and hour until the end of that day, in the time zone of the panel', () => {
    const due = (iso: string, tz = 'America/New_York') => weeklyDue(new Date(iso), s, tz);
    expect(due('2026-12-28T13:59:00Z')).toBeNull(); // Monday, 8:59
    expect(due('2026-12-28T14:00:00Z')).toBe('2026-12-28');
    expect(due('2026-12-29T04:59:00Z')).toBe('2026-12-28'); // still Monday there
    expect(due('2026-12-29T05:00:00Z')).toBeNull();
    expect(due('2026-12-28T12:00:00Z', 'America/Sao_Paulo')).toBe('2026-12-28');
    expect(weeklyDue(new Date('2027-01-03T05:10:00Z'), { weeklyDay: 7, weeklyHour: 0 }, 'America/New_York')).toBe('2027-01-03'); // midnight is hour 0
  });

  const data: WeeklyData = {
    from: new Date('2026-12-21T14:00:00Z'), to: new Date('2026-12-28T14:00:00Z'), timeZone: 'America/New_York', increasePercent: 85, next: DEFAULT_CAPACITY.next, serverMb: 512,
    attention: [
      { subject: 'SHIPPING', service: true, state: 'FAILING', percent: null }, { subject: 'MEMORY', service: false, state: 'INCREASE', percent: 91.4 },
      { subject: 'EMAILS_DAY', service: false, state: 'WATCH', percent: 76 }, { subject: 'JOBS', service: true, state: 'WATCH', percent: null },
    ],
    failures: Array.from({ length: 12 }, (_, i) => ({ subject: 'SHIPPING' as const, at: new Date(Date.UTC(2026, 11, 27, 20 - i)), minutes: i ? 35 : null })),
    restarts: [{ at: new Date('2026-12-24T05:32:00Z'), percent: 98 }, { at: new Date('2026-12-23T05:32:00Z'), percent: null }],
    outages: [{ at: new Date('2026-12-24T05:20:00Z'), minutes: 22 }],
  };
  it('puts everything in one e-mail, the most urgent first', () => {
    const w = weeklySummary(data, 'es');
    expect(w.title).toBe('Resumen semanal: 2 por resolver, 2 por vigilar, 14 fallos o cortes'); // the restart of the 24th is the end of its outage
    expect(w.intro).toBe('Del 21 de diciembre al 28 de diciembre.');
    expect(w.sections.map((x) => x.heading)).toEqual(['Hay que hacer algo', 'Para vigilar', 'Fallos de la semana', 'El servidor se reinició solo', 'Cortes']);
    expect(w.sections[0]).toMatchObject({ rows: [['Envíos y guías', 'Fallando'], ['Memoria del servidor', 'Necesita aumento · 91 %']], notes: [expect.stringContaining('de 512 MB a 2 GB')] });
    expect(w.sections[1].rows).toEqual([['Correos por día', '76 %'], ['Tareas automáticas', 'Con problemas']]);
    expect(w.sections[2].rows).toHaveLength(10);
    expect(w.sections[2].rows[0][1]).toBe('Sigue fallando');
    expect(w.sections[2].notes[0]).toContain('Y 2 más');
    expect(w.sections[3].rows[0][0]).toMatch(/24 dic.*12:32/); // the panel's time zone
  });

  it('is complete in the five languages', () => {
    const words = (['es', 'en', 'fr', 'ht', 'pt'] as const).map((l) => JSON.stringify([weeklySummary(data, l), weeklySummary({ ...data, attention: [], failures: [], restarts: [], outages: [] }, l), LAST_MAIL_NOTE]));
    for (const x of words) expect(x).not.toMatch(/undefined|null|NaN|\.\./);
    expect(new Set(words).size).toBe(5);
  });

  it('the e-mails carry the price, the note and every section, escaped', async () => {
    const sent: any[] = [];
    const mail: any = Object.assign(Object.create(MailService.prototype), { userContact: async () => ({ email: 'a@example.com', name: 'A', locale: 'es' }), send: async (x: any) => void sent.push(x) });
    await mail.capacityAdmin('u', increaseNotice('MEMORY', 91, { next: DEFAULT_CAPACITY.next, serverMb: 512 }), 'k', LAST_MAIL_NOTE);
    await mail.capacityWeekly('u', (l: any) => ({ ...weeklySummary(data, l), intro: '<b>' }), 'k2');
    expect(sent[0]).toMatchObject({ template: 'PLATFORM_CAPACITY_ADMIN', dedupeKey: 'k', message: { subject: 'Necesita aumento: Memoria del servidor' } });
    expect(sent[0].message.html).toContain('<strong>Qué hacer:</strong> Pasar el servidor');
    expect(sent[0].message.text).toMatch(/Qué hacer: Pasar .*\n\nPor ahora este es el último correo/);
    expect(sent[1].message.html).toContain('&lt;b&gt;');
    expect(sent[1].message.html).not.toContain('<b>');
    for (const h of ['Hay que hacer algo', 'Para vigilar', 'Cortes', 'Hasta 22 min', '/admin/capacidad']) {
      expect(sent[1].message.html).toContain(h);
      expect(sent[1].message.text).toContain(h);
    }
  });
});

describe('public status of the services', () => {
  it('never sends the details kept for the administrators', async () => {
    const report = { status: 'OPERATIONAL', checkedAt: 'x', services: [{ code: 'WEB', status: 'OPERATIONAL' }], detail: { database: { ok: true, ms: 3 }, processors: [{ name: 'Stripe', ok: true }], failedWebhooks: 0 } };
    const check = jest.fn(async () => report);
    const c = new HealthController({} as any, {} as any, { check } as any);
    expect(await c.services()).toEqual({ status: 'OPERATIONAL', checkedAt: 'x', services: report.services });
    await c.services();
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe('why something is at its limit', () => {
  const calm: PeakTraffic = { perMinute: 4, usual: 4, robotPercent: 10, robot: null, refused: 0, visitors: 3 };
  const facts = (x: Partial<PeakFacts> = {}): PeakFacts => ({ traffic: calm, task: null, run: null, ...x });
  const C = DEFAULT_CAPACITY.causes;
  const code = (f: PeakFacts, subject: any = 'CPU') => findCause(subject, f, C).code;

  it('says demand, robot or attack only when the figures reach the ones of the settings', () => {
    expect(code(facts())).toBe('UNKNOWN');
    expect(code(facts({ traffic: { ...calm, perMinute: 29 } }))).toBe('UNKNOWN'); // seven times the usual, but still very few
    expect(code(facts({ traffic: { ...calm, perMinute: 40 } }))).toBe('VISITS');
    expect(code(facts({ traffic: { ...calm, perMinute: 40, usual: 20 } }))).toBe('UNKNOWN'); // twice the usual is not «many»
    expect(code(facts({ traffic: { ...calm, perMinute: 40, usual: null } }))).toBe('UNKNOWN'); // nothing to compare it with yet
    expect(code(facts({ traffic: { ...calm, perMinute: 40, robotPercent: 60 } }))).toBe('ROBOT');
    expect(code(facts({ traffic: { ...calm, perMinute: 400, robotPercent: 60, refused: 100 } }))).toBe('ATTACK');
    expect(code(facts({ task: { name: 'x', seconds: 30 } }))).toBe('TASK');
  });

  it('a server that fills little by little is not demand; a sudden climb or a busy one is not that', () => {
    const run = { minutes: 57 * 60, startMb: 124, beforeMb: 474, peakMb: 511, cpuPercent: 10 };
    expect(code(facts({ run }), 'MEMORY')).toBe('FILLING');
    expect(code(facts({ run: { ...run, beforeMb: 200 } }), 'MEMORY')).toBe('UNKNOWN');
    expect(code(facts({ run: { ...run, cpuPercent: 60 } }), 'MEMORY')).toBe('UNKNOWN');
    expect(code(facts({ run: { ...run, minutes: 30 } }), 'MEMORY')).toBe('UNKNOWN');
    expect(code(facts({ run: { ...run, beforeMb: null } }), 'MEMORY')).toBe('UNKNOWN');
  });

  it('every cause is explained in the five languages, fits in the bell and never says «undefined»', () => {
    const t: PeakTraffic = { perMinute: 1200, usual: 30, robotPercent: 97.2, robot: 'a'.repeat(30), refused: 34_000, visitors: 4500 };
    const run = { minutes: 57 * 60, startMb: 124, beforeMb: 474, peakMb: 511, cpuPercent: 10 };
    const causes: Cause[] = [
      ...(['ATTACK', 'ROBOT', 'VISITS'] as const).map((c) => ({ code: c, traffic: t })), { code: 'ROBOT', traffic: { ...t, robot: null } }, { code: 'STARTUP' },
      { code: 'TASK', task: { name: 'releaseAbandonedPayments', seconds: 45 }, normal: true },
      ...([null, 'ATTACK', 'ROBOT', 'VISITS'] as const).map((push): Cause => ({ code: 'FILLING', run, push, traffic: t })),
      ...(['ORDERS', 'ACCOUNTS', 'ALERTS', 'ADMIN', 'OTHER'] as const).map((group): Cause => ({ code: 'MAILS', group, count: 70, total: 90 })),
      { code: 'GROWTH', fromGb: 1.2, toGb: 7.4, days: 30 }, { code: 'GROWTH', fromGb: null, toGb: 7.4, days: 0 },
      { code: 'UNKNOWN', traffic: null, normal: false }, { code: 'UNKNOWN', traffic: { ...t, usual: null }, normal: false }, { code: 'UNKNOWN', traffic: calm, normal: true },
    ];
    const plan = { next: DEFAULT_CAPACITY.next, serverMb: 512 };
    for (const c of causes)
      for (const now of [{ arenas: false, since: null }, { arenas: true, since: null }, { arenas: true, since: { minutes: 200, percent: 45 } }, { arenas: true, since: null, crashed: true }, { arenas: false, since: null, over: true }]) {
        const x = explain(c.code === 'GROWTH' ? 'STORAGE' : 'MEMORY', c, plan, now);
        const n = increaseNotice('MEMORY', 100, plan, x);
        for (const l of ['es', 'en', 'fr', 'ht', 'pt'] as const) {
          const body = `${n[l].body} ${n[l].why} ${n[l].todo}`;
          expect(body).not.toMatch(/undefined|null|NaN|  /);
          expect([c.code, l, body.length <= 600 || body]).toEqual([c.code, l, true]); // the bell keeps 600 characters
        }
        expect(new Set(x.why).size).toBe(5);
        expect(new Set(x.todo).size).toBe(5);
        expect(n.es.title).toBe(x.more ? 'Necesita aumento: Memoria del servidor' : 'Al límite: Memoria del servidor');
      }
  });

  it('an attack that is over is not told as if it were going on', () => {
    const c: Cause = { code: 'ATTACK', traffic: { ...calm, refused: 300 } };
    const plan = { next: DEFAULT_CAPACITY.next, serverMb: 512 };
    expect(explain('CPU', c, plan, { arenas: true, since: null, over: true }).todo[0]).toMatch(/^Ya pasó\. Si vuelve a ocurrir: En Vercel/);
  });

  it('the e-mail has the reason before what to do', async () => {
    const sent: any[] = [];
    const mail: any = Object.assign(Object.create(MailService.prototype), { userContact: async () => ({ email: 'a@example.com', name: 'A', locale: 'es' }), send: async (x: any) => void sent.push(x) });
    const plan = { next: DEFAULT_CAPACITY.next, serverMb: 512 };
    await mail.capacityAdmin('u', increaseNotice('MEMORY', 91, plan, explain('MEMORY', { code: 'VISITS', traffic: { ...calm, perMinute: 90, visitors: 40 } }, plan, { arenas: true, since: null })), 'k');
    expect(sent[0].message.subject).toBe('Necesita aumento: Memoria del servidor');
    expect(sent[0].message.html).toContain('<strong>Por qué:</strong> Hay mucha demanda: 90 peticiones por minuto');
    expect(sent[0].message.text).toMatch(/Por qué: Hay mucha demanda.*\n\nQué hacer: Pasar el servidor/);
  });

  it('e-mails by kind', () => {
    expect(['ORDER_SHIPPED', 'SELLER_NEW_ORDER', 'PAYOUT_SCHEDULED', 'REFUND_COMPLETED_SELLER', 'PASSWORD_RECOVERY', 'WELCOME', 'PLATFORM_CAPACITY_WEEKLY', 'PAYMENT_INCIDENT_ADMIN', 'PRODUCT_LOW_STOCK', 'SUPPORT_REPLY'].map(mailGroup))
      .toEqual(['ORDERS', 'ORDERS', 'ORDERS', 'ORDERS', 'ACCOUNTS', 'ACCOUNTS', 'ADMIN', 'ADMIN', 'ALERTS', 'OTHER']);
  });
});

describe('who is asking', () => {
  const secret = config.proxySharedSecret;
  afterEach(() => void ((config as any).proxySharedSecret = secret));
  const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

  it('knows robots by the name they give, and never takes a person for one', () => {
    expect(robotName('tphotobot/0.1 (+https://crawler.estidraft.com/bot)')).toBe('tphotobot');
    expect(robotName('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)')).toBe('bingbot');
    expect(robotName('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/120 Safari/537.36')).toBe('Googlebot');
    expect(robotName('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)')).toBe('facebookexternalhit');
    expect(robotName('curl/8.5.0')).toBe('curl');
    for (const person of [PHONE, 'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 50) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36', '', undefined, null]) expect(robotName(person)).toBeNull();
    expect(robotName(`<script>${'x'.repeat(500)}bot`)).toBeNull(); // only the start is read
    expect(robotName('<b>evil-bot</b>')).toMatch(/^[\w-]{1,30}$/);
  });

  it('counts what matters and forgets the addresses', () => {
    (config as any).proxySharedSecret = 'x'.repeat(32);
    const c = new TrafficCounter();
    const hit = (headers: any, status = 200, url = '/api/products?x=1', clientIp = '203.0.113.1', method = 'GET') => c.count({ originalUrl: url, method, headers, clientIp }, status);
    hit({ 'user-agent': PHONE });
    hit({ 'user-agent': PHONE }, 200, '/api/products', '203.0.113.2');
    hit({ 'user-agent': PHONE }, 429, '/api/products', '203.0.113.2');
    hit({ 'user-agent': 'tphotobot/0.1' }, 200, '/api/media/1', '203.0.113.3');
    hit({ 'x-nx-visitor-agent': 'tphotobot/0.1' }, 200, '/api/products/a', '10.0.0.1'); // a page that the robot opened
    hit({ 'x-nx-visitor-agent': '' }, 429, '/api/config/public', '10.0.0.1'); // our web server: not somebody insisting
    for (const url of ['/api/health', '/api/health/live', '/api/admin/capacity']) hit({ 'user-agent': PHONE }, 200, url, '203.0.113.7');
    hit({ 'user-agent': PHONE }, 204, '/api/products', '203.0.113.7', 'OPTIONS');
    hit({ 'x-nx-visitor-agent': 'NexovaX-Capacity/1.0' });
    expect(c.take()).toEqual({ requests: 6, robots: 2, robot: 'tphotobot', robotRequests: 2, refused: 1, visitors: 2 });
    expect(c.take()).toEqual({ requests: 0, robots: 0, robot: null, robotRequests: 0, refused: 0, visitors: 0 });
    // Without the secret every visitor comes with the address of our web server: nothing to count.
    (config as any).proxySharedSecret = '';
    hit({ 'user-agent': PHONE });
    expect(c.take()).toMatchObject({ requests: 1, visitors: 0 });
  });
});

describe('photos kept ready', () => {
  const photo = (kb: number) => ({ buf: Buffer.alloc(kb * 1024), type: 'image/webp' });
  it('the same photo counts once, so it keeps as many as fit', () => {
    const c = new PhotoCache(MB);
    for (let i = 0; i < 50; i++) c.set('a', photo(100)); // before, each one added up and the memory ended up «full» with one photo
    expect(c.bytes).toBe(100 * 1024);
    for (const k of ['b', 'c', 'd']) c.set(k, photo(100));
    expect(['a', 'b', 'c', 'd'].every((k) => !!c.get(k))).toBe(true);
  });
  it('the least used leave first, and at once when the limit goes down', () => {
    const c = new PhotoCache(MB);
    for (const k of ['a', 'b', 'c']) c.set(k, photo(300));
    c.get('a');
    c.set('d', photo(300));
    expect(['a', 'b', 'c', 'd'].map((k) => !!c.get(k))).toEqual([true, false, true, true]);
    c.limit(0.5);
    expect(c.bytes).toBe(300 * 1024);
    c.set('huge', photo(2000)); // bigger than everything that fits: not kept
    expect(c.bytes).toBe(0);
  });
});
