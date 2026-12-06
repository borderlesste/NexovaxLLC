import { NotificationsService } from '../src/notifications/notifications.service';
import { normalizeSecurityControls } from '../src/common/security-controls';

/** Records the SQL the bell views run. */
function recordingDb() {
  const calls: { sql: string; p: any[] }[] = [];
  return {
    calls,
    one: async (sql: string, p: any[]) => (calls.push({ sql, p }), /count\(\*\)/.test(sql) ? { n: 0 } : null),
    exec: async (sql: string, p: any[]) => void calls.push({ sql, p }),
    many: async (sql: string, p: any[]) => (calls.push({ sql, p }), []),
  };
}
const settings = (days: number) => ({ get: async () => normalizeSecurityControls({ notificationBellArchiveDays: days }) });

describe('notification bell', () => {
  it('«new» lists only unread notices', async () => {
    const db = recordingDb();
    await new NotificationsService(db as any, settings(30) as any).list('u1', { view: 'NEW' });
    const q = db.calls.find((c) => /from public.notifications where/.test(c.sql))!;
    expect(q.sql).toMatch(/status = 'VISIBLE'/);
    expect(q.sql).not.toMatch(/hiddenFromBell/);
  });

  it('«earlier» lists read notices not removed with ✕ and read within the admin days', async () => {
    const db = recordingDb();
    await new NotificationsService(db as any, settings(12) as any).list('u1', { view: 'EARLIER' });
    const q = db.calls.find((c) => /from public.notifications where/.test(c.sql))!;
    expect(q.sql).toMatch(/status = 'READ'/);
    expect(q.sql).toMatch(/hiddenFromBell/);
    expect(q.sql).toMatch(/make_interval\(days => \$2::int\)/);
    expect(q.p).toEqual(['u1', 12]);
  });

  it('the full history keeps notices removed from the bell', async () => {
    const db = recordingDb();
    await new NotificationsService(db as any, settings(30) as any).list('u1', {});
    const q = db.calls.find((c) => /from public.notifications where/.test(c.sql))!;
    expect(q.sql).toMatch(/status in \('VISIBLE','READ'\)/);
    expect(q.sql).not.toMatch(/hiddenFromBell/);
  });

  it('✕ marks the notice read and hides it from the bell only', async () => {
    const db = recordingDb();
    const r = await new NotificationsService(db as any, settings(30) as any).hideFromBell('u1', 'n1');
    const u = db.calls.find((c) => /update public.notifications/.test(c.sql))!;
    expect(u.sql).toMatch(/status = 'READ'/);
    expect(u.sql).toMatch(/hiddenFromBell/);
    expect(u.sql).not.toMatch(/DISMISSED/);
    expect(u.p).toEqual(['u1', 'n1']);
    expect(r).toEqual({ unread: 0 });
  });

  it('archive days default to 30 and stay within 1–365', () => {
    expect(normalizeSecurityControls({}).notificationBellArchiveDays).toBe(30);
    expect(normalizeSecurityControls({ notificationBellArchiveDays: 0 }).notificationBellArchiveDays).toBe(1);
    expect(normalizeSecurityControls({ notificationBellArchiveDays: 9999 }).notificationBellArchiveDays).toBe(365);
  });
});
