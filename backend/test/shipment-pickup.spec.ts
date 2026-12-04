import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { RequestUser } from '../src/auth/auth';
import { OrdersService } from '../src/orders/orders.service';
import { SellerController } from '../src/seller/seller.controller';

const seller = { kind: 'seller' as const, sellerId: 'shop', userId: 'seller-member' };
const base = { id: 'shipment', seller_id: 'shop', status: 'SHIPPED', shipped_at: new Date(), picked_up_at: null, actual_carrier_code: 'UPS' };

function fixture(overrides: Record<string, unknown> = {}) {
  const row = { ...base, ...overrides };
  const at = new Date('2026-12-04T12:00:00Z');
  const db = {
    one: jest.fn().mockImplementation((sql: string) => Promise.resolve(sql.includes('returning picked_up_at') ? { picked_up_at: at } : row)),
    many: jest.fn().mockResolvedValue([]),
    exec: jest.fn().mockResolvedValue(null),
    tx: jest.fn((run) => run({})),
  };
  const orders = new OrdersService(db as any, null!, null!, null!, null!);
  const controller = new SellerController(null!, orders, null!, db as any, null!, null!);
  return { db, orders, controller, at };
}

describe('seller pickup confirmation', () => {
  it('records time and user once', async () => {
    const { orders, db, at } = fixture();
    await expect(orders.confirmPickup(seller, 'shipment')).resolves.toEqual({ ok: true, pickedUpAt: at });
    const upd = db.one.mock.calls.find(([sql]) => String(sql).includes('set picked_up_at'));
    expect(upd?.[1]).toEqual(['shipment', 'seller-member']);
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('ShipmentPickedUp'))).toBe(true);
  });

  it('is idempotent when already confirmed', async () => {
    const prev = new Date('2026-12-01T00:00:00Z');
    const { orders, db } = fixture({ picked_up_at: prev });
    await expect(orders.confirmPickup(seller, 'shipment')).resolves.toEqual({ ok: true, pickedUpAt: prev });
    expect(db.one.mock.calls.some(([sql]) => String(sql).includes('set picked_up_at'))).toBe(false);
  });

  it.each([
    [{ seller_id: 'other' }, 'NOT_FOUND'],
    [{ shipped_at: null }, 'SHIPMENT_NOT_DISPATCHED'],
    [{ actual_carrier_code: 'PICKUP' }, 'PICKUP_IN_STORE'],
    [{ status: 'DELIVERED' }, 'SHIPMENT_CLOSED'],
  ])('rejects %o', async (over, code) => {
    const { orders } = fixture(over);
    await expect(orders.confirmPickup(seller, 'shipment')).rejects.toMatchObject({ code });
  });

  it('rejects buyers', async () => {
    const { orders, db } = fixture();
    await expect(orders.confirmPickup({ kind: 'customer', userId: 'buyer' } as any, 'shipment')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.tx).not.toHaveBeenCalled();
  });

  it('requires the orders permission at the store', () => {
    const { controller, db } = fixture();
    const user = { id: seller.userId, sellers: [{ id: 'shop', isOwner: false, areas: ['PRODUCTS'] }] } as RequestUser;
    expect(() => controller.pickedUp(user, 'shipment', 'shop')).toThrow(/permiso/);
    expect(db.tx).not.toHaveBeenCalled();
  });
});
