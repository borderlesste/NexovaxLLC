import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { SellerBalanceService } from '../src/seller/seller-balance.service';
import { DEFAULT_ROLLING_RESERVE, invalidRollingReserve, normalizeRollingReserve } from '../src/seller/rolling-reserve-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };

function setup(state: { available: string; held: string; tables?: boolean; released?: number }, cfg: Partial<typeof DEFAULT_ROLLING_RESERVE> = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('to_regclass')) return { ok: state.tables !== false };
      if (sql.includes('with cand as')) return { n: 0 };
      if (sql.includes('sum(amount)') && sql.includes('nx_seller_reserve_holds') && !sql.includes('update')) return { held: state.held };
      if (sql.includes('from public.seller_balance_projections')) return { available: state.available };
      if (sql.includes('update public.nx_seller_reserve_holds')) return { n: state.released ?? 0, amount: state.held };
      if (sql.includes('from public.sellers s left join public.nx_seller_reserve_overrides'))
        return { created_at: new Date(), since: new Date(), mode: null, releases: 0 };
      if (sql.includes('from public.sellers where id')) return { id: params[0] };
      if (sql.includes('min(release_at)')) return { at: null };
      return null;
    }),
    many: jest.fn(async () => []),
    exec: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const settings: any = { currency: jest.fn(async () => 'USD'), get: jest.fn(async () => ({ ...DEFAULT_ROLLING_RESERVE, ...cfg })) };
  return { svc: new SellerBalanceService(db, settings, {} as any), calls };
}

describe('rolling reserve settings', () => {
  it('fills defaults and clamps values', () => {
    expect(normalizeRollingReserve(null)).toEqual(DEFAULT_ROLLING_RESERVE);
    const n = normalizeRollingReserve({ percent: 80, holdDays: 0, scope: 'ALL', enabled: false });
    expect(n).toMatchObject({ percent: 50, holdDays: 1, scope: 'ALL', enabled: false });
  });
  it('rejects values out of range', () => {
    expect(invalidRollingReserve({ percent: 60 })).toMatch(/porcentaje/);
    expect(invalidRollingReserve({ holdDays: 400 })).toMatch(/días de retención/);
    expect(invalidRollingReserve({ scope: 'SOME' })).toMatch(/tiendas/);
    expect(invalidRollingReserve({ percent: 10, holdDays: 30, newStoreDays: 90, newStoreOrders: 20, scope: 'NEW' })).toBeNull();
  });
});

describe('rolling reserve', () => {
  it('withdrawable = available − held, never below zero', async () => {
    expect((await setup({ available: '100.00', held: '12.50' }).svc.withdrawable('s1', 'USD', {} as any)).withdrawable).toBe(8750n);
    expect((await setup({ available: '5.00', held: '12.50' }).svc.withdrawable('s1', 'USD', {} as any)).withdrawable).toBe(0n);
  });

  it('blocks a withdrawal that touches held money and allows the rest', async () => {
    const { svc } = setup({ available: '100.00', held: '10.00' });
    await expect(svc.assertWithdrawable('s1', 'USD', 9001n, {} as any)).rejects.toMatchObject({ response: { code: 'RESERVE_HELD' } });
    await expect(svc.assertWithdrawable('s1', 'USD', 9000n, {} as any)).resolves.toBeUndefined();
  });

  it('does nothing until the migration has run', async () => {
    const { svc, calls } = setup({ available: '100.00', held: '50.00', tables: false });
    expect((await svc.withdrawable('s1', 'USD', {} as any)).withdrawable).toBe(10000n);
    expect(calls.some((c) => c.sql.includes('with cand as'))).toBe(false);
  });

  it('syncs holds with the configured % and days', async () => {
    const { svc, calls } = setup({ available: '0', held: '0' }, { percent: 15, holdDays: 45, scope: 'ALL' });
    await svc.syncReserveHolds('s1');
    const q = calls.find((c) => c.sql.includes('with cand as'))!;
    expect(q.params).toEqual(['s1', 0.15, 45, 90, 20, true, true]);
  });

  it('validates the team exception and needs a note', async () => {
    const { svc } = setup({ available: '0', held: '0' });
    await expect(svc.setReserveOverride(ADMIN, 's1', { mode: 'CUSTOM', percent: 70, holdDays: 30, note: 'riesgo alto' })).rejects.toMatchObject({ response: { code: 'RESERVE_PERCENT_INVALID' } });
    await expect(svc.setReserveOverride(ADMIN, 's1', { mode: 'EXEMPT', note: 'no' })).rejects.toMatchObject({ response: { code: 'RESERVE_NOTE_REQUIRED' } });
  });

  it('early release fails when nothing is held', async () => {
    const { svc } = setup({ available: '0', held: '0', released: 0 });
    await expect(svc.releaseReserveEarly(ADMIN, 's1', { note: 'tienda confiable' })).rejects.toMatchObject({ response: { code: 'RESERVE_NOTHING_HELD' } });
  });
});
