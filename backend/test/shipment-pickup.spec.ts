import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { validate } from 'class-validator';
import { RequestUser } from '../src/auth/auth';
import { OrdersService } from '../src/orders/orders.service';
import { PickupDto, SellerController } from '../src/seller/seller.controller';

const seller = { kind: 'seller' as const, sellerId: 'shop', userId: 'seller-member' };
const base = {
  id: 'shipment', seller_id: 'shop', order_id: 'order', status: 'SHIPPED', shipped_at: new Date(), picked_up_at: null,
  actual_carrier_code: 'PICKUP', pickup_code: '482193', pickup_code_attempts: 0, tracking_id: 'tracking', current_status: 'IN_TRANSIT',
};

function fixture(overrides: Record<string, unknown> = {}) {
  const row = { ...base, ...overrides };
  const at = new Date('2026-12-05T12:00:00Z');
  const db = {
    one: jest.fn().mockImplementation((sql: string) => Promise.resolve(sql.includes('returning picked_up_at') ? { picked_up_at: at } : row)),
    many: jest.fn().mockResolvedValue([]),
    exec: jest.fn().mockResolvedValue(null),
    tx: jest.fn((run) => run({})),
  };
  const mail = { fire: jest.fn((send) => send()), shipmentDelivered: jest.fn() };
  const orders = new OrdersService(db as any, mail as any, null!, null!, { withdrawCollected: jest.fn() } as any);
  const controller = new SellerController(null!, orders, null!, db as any, null!, null!, null!, null!, null!, null!);
  const sqls = () => db.exec.mock.calls.map(([sql]) => String(sql)).concat(db.one.mock.calls.map(([sql]) => String(sql)));
  return { db, mail, orders, controller, at, sqls };
}

describe('store pickup confirmation', () => {
  it('delivers the order with the buyer code', async () => {
    const { orders, db, mail, at, sqls } = fixture();
    await expect(orders.confirmPickup(seller, 'shipment', '482 193')).resolves.toEqual({ ok: true, pickedUpAt: at });
    const ev = db.exec.mock.calls.find(([sql]) => String(sql).includes('apply_tracking_event'));
    expect(ev?.[1][2]).toBe('DELIVERED');
    expect(sqls().some((s) => s.includes('set picked_up_at'))).toBe(true);
    expect(mail.shipmentDelivered).toHaveBeenCalledWith('shipment');
  });

  it('counts a wrong code and does not deliver', async () => {
    const { orders, db, mail } = fixture();
    await expect(orders.confirmPickup(seller, 'shipment', '000000')).rejects.toMatchObject({ code: 'PICKUP_CODE_INVALID' });
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('pickup_code_attempts + 1'))).toBe(true);
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('apply_tracking_event'))).toBe(false);
    expect(mail.shipmentDelivered).not.toHaveBeenCalled();
  });

  it('locks after too many wrong codes', async () => {
    const { orders } = fixture({ pickup_code_attempts: 5 });
    await expect(orders.confirmPickup(seller, 'shipment', '482193')).rejects.toMatchObject({ code: 'PICKUP_CODE_LOCKED' });
  });

  it('lets staff confirm without a code', async () => {
    const { orders, db } = fixture();
    await orders.confirmPickup({ kind: 'admin' }, 'shipment');
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('apply_tracking_event'))).toBe(true);
  });

  it('records the staff user who confirmed', async () => {
    const { orders, db } = fixture();
    await orders.confirmPickup({ kind: 'admin', userId: 'staff-1' }, 'shipment');
    const ev = db.exec.mock.calls.find(([sql]) => String(sql).includes('apply_tracking_event'));
    expect(JSON.parse(ev?.[1][6])).toMatchObject({ source: 'staff', staffUserId: 'staff-1' });
    const upd = db.one.mock.calls.find(([sql]) => String(sql).includes('set picked_up_at'));
    expect(upd?.[1]).toEqual(['shipment', 'staff-1']);
  });

  it('does not let a store confirm an order it placed on itself, even with the code', async () => {
    const { orders, db } = fixture({ customer_controls_seller: true });
    await expect(orders.confirmPickup(seller, 'shipment', '482193')).rejects.toMatchObject({ code: 'PICKUP_SELF_ORDER' });
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('apply_tracking_event'))).toBe(false);
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('pickup_code_attempts + 1'))).toBe(false);
    await expect(orders.confirmPickup({ kind: 'admin', userId: 'staff-1' }, 'shipment')).resolves.toMatchObject({ ok: true });
  });

  it('is idempotent once collected', async () => {
    const prev = new Date('2026-12-01T00:00:00Z');
    const { orders, mail, sqls } = fixture({ picked_up_at: prev, status: 'DELIVERED' });
    await expect(orders.confirmPickup(seller, 'shipment', '482193')).resolves.toEqual({ ok: true, pickedUpAt: prev });
    expect(sqls().some((s) => s.includes('set picked_up_at'))).toBe(false);
    expect(mail.shipmentDelivered).not.toHaveBeenCalled();
  });

  it.each([
    [{ seller_id: 'other' }, 'NOT_FOUND'],
    [{ actual_carrier_code: 'UPS' }, 'NOT_STORE_PICKUP'],
    [{ shipped_at: null }, 'SHIPMENT_NOT_DISPATCHED'],
    [{ status: 'CANCELLED' }, 'SHIPMENT_CLOSED'],
  ])('rejects %o', async (over, code) => {
    const { orders } = fixture(over);
    await expect(orders.confirmPickup(seller, 'shipment', '482193')).rejects.toMatchObject({ code });
  });

  it('rejects buyers', async () => {
    const { orders, db } = fixture();
    await expect(orders.confirmPickup({ kind: 'customer', userId: 'buyer' } as any, 'shipment', '482193')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.tx).not.toHaveBeenCalled();
  });

  it('validates the code format and the store permission', async () => {
    await expect(validate(Object.assign(new PickupDto(), { code: '12ab56' }))).resolves.toHaveLength(1);
    await expect(validate(Object.assign(new PickupDto(), { code: '123 456' }))).resolves.toHaveLength(0);
    const { controller, db } = fixture();
    const user = { id: seller.userId, sellers: [{ id: 'shop', isOwner: false, areas: ['PRODUCTS'] }] } as RequestUser;
    expect(() => controller.pickedUp(user, 'shipment', { code: '482193' }, 'shop')).toThrow(/permiso/);
    expect(db.tx).not.toHaveBeenCalled();
  });
});
