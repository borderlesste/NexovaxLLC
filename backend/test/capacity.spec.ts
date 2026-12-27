import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('@sentry/nestjs', () => ({ captureMessage: jest.fn() }));

import { CAPACITY_RULES, DEFAULT_CAPACITY, invalidCapacity, normalizeCapacity } from '../src/capacity/capacity-settings';
import { failingNotice, increaseNotice, recoveredNotice, restartNotice } from '../src/capacity/capacity-notices';
import { nextState, RESOURCES, resourceState, SERVICES, startReason, StoredState } from '../src/capacity/capacity-state';
import { ServerMeter } from '../src/capacity/server-meter';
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
  it('exist in the five languages for everything that is watched', () => {
    for (const subject of [...RESOURCES, ...SERVICES])
      for (const n of [failingNotice(subject), increaseNotice(subject, 88), recoveredNotice(subject)])
        for (const l of ['es', 'en', 'fr', 'ht', 'pt'] as const) {
          expect(n[l].title).toBeTruthy();
          expect(n[l].body).toBeTruthy();
          expect(`${n[l].title} ${n[l].body}`).not.toMatch(/undefined|null|NaN/);
        }
    expect(restartNotice(99.4).es.body).toMatch(/^La memoria estaba al 99 %\. /);
    expect(restartNotice(null).es.body).toMatch(/^La tienda/);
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
