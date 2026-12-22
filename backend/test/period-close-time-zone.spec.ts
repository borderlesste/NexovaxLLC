import { SettingsService } from '../src/settings/settings.service';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';

const NY = 'America/New_York';

function setup(closed: string[] = [], saved = NY) {
  const sql: string[] = [];
  const db: any = {
    many: jest.fn(async (q: string) => (q.includes('system_setting_values') ? [{ setting_key: 'finance.period_close', value: { ...DEFAULT_PERIOD_CLOSE, timeZone: saved } }] : [])),
    one: jest.fn(async (q: string, params: any[] = []) => {
      sql.push(q);
      if (q.includes('nx_accounting_periods')) return closed.some((tz) => tz !== params[0]) ? { found: 1 } : null;
      return { id: 'v1' };
    }),
    exec: jest.fn(async (q: string) => { sql.push(q); return 1; }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const save = (patch: object) => new SettingsService(db).update('admin-1', { 'finance.period_close': { ...DEFAULT_PERIOD_CLOSE, timeZone: saved, ...patch } });
  return { save, sql, saves: () => sql.filter((q) => q.includes('insert into public.system_setting_values')).length };
}

describe('time zone of the monthly close', () => {
  it('cannot change while a closed month uses another one', async () => {
    const s = setup([NY]);
    await expect(s.save({ timeZone: 'UTC' })).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_TIME_ZONE_LOCKED' } });
    expect(s.saves()).toBe(0);
  });
  it('is checked under the lock of the close, so both cannot cross', async () => {
    const s = setup();
    await s.save({ timeZone: 'UTC' });
    const lock = s.sql.findIndex((q) => q.includes(`pg_advisory_xact_lock(hashtext('nexovax:period-close'))`));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(s.sql.findIndex((q) => q.includes('nx_accounting_periods'))).toBeGreaterThan(lock);
    expect(s.saves()).toBe(1);
  });
  it('leaves the other rules of the close editable', async () => {
    const s = setup([NY]);
    await s.save({ closeAfterDays: 10 });
    expect(s.saves()).toBe(1);
  });
  it('can go back to the zone of the closed months', async () => {
    const s = setup([NY], 'UTC');
    await s.save({ timeZone: NY });
    expect(s.saves()).toBe(1);
  });
});
