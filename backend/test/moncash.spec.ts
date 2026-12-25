import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { config } from '../src/config';
import { conflict } from '../src/common/errors';
import { localizeMessage } from '../src/common/i18n-errors';
import { DEFAULT_MONCASH, decimal, gourdesFor, gourdesOfRefund, haitianPhone, haitianPhoneText, invalidMoncash, normalizeMoncash, openHaitiWallets } from '../src/payments/moncash-settings';
import { manualRefundReference, moncashRefundMode } from '../src/payments/manual-refund';
import { MoncashPaymentsService } from '../src/payments/moncash-payments.service';
import { MoncashService } from '../src/payments/moncash.service';
import { PaymentsService } from '../src/payments/payments.service';

const code = (c: string) => expect.objectContaining({ code: c });
const keep = { paymentEnvironment: config.paymentEnvironment, testPaymentsAllowed: config.testPaymentsAllowed, moncashEnv: config.moncashEnv };
const env = { id: process.env.MONCASH_CLIENT_ID, secret: process.env.MONCASH_CLIENT_SECRET };
afterEach(() => {
  Object.assign(config as any, keep);
  for (const [k, v] of [['MONCASH_CLIENT_ID', env.id], ['MONCASH_CLIENT_SECRET', env.secret]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  jest.restoreAllMocks();
});

describe('MonCash rules', () => {
  it('is off until an admin turns it on with the commission of the contract', () => {
    expect(DEFAULT_MONCASH).toMatchObject({ enabled: false, countries: ['HT'], feePercent: null, payouts: { moncash: false, natcash: false } });
    expect(normalizeMoncash({ enabled: true }).enabled).toBe(false);
    expect(normalizeMoncash({ enabled: true, feePercent: 2.5 })).toMatchObject({ enabled: true, feePercent: 2.5, maxAmountHtg: 100_000 });
    expect(normalizeMoncash('x')).toEqual(DEFAULT_MONCASH);
  });

  it('explains what is wrong, in every language', () => {
    const ok = { ...DEFAULT_MONCASH, enabled: true, feePercent: 3 };
    expect(invalidMoncash(ok)).toBeNull();
    for (const bad of [null, { ...ok, countries: [] }, { ...ok, countries: ['haiti'] }, { ...ok, maxAmountHtg: 5 }, { ...ok, feePercent: 80 }, { ...ok, feePercent: null }, { ...ok, payouts: {} }]) {
      const m = invalidMoncash(bad)!;
      expect(m).toBeTruthy();
      for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect([l, localizeMessage(m, l)]).not.toEqual([l, m]);
    }
    const max = 'Con MonCash puedes pagar hasta 100000 HTG por compra. Elige otro método o divide la compra.';
    for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect(localizeMessage(max, l)).toContain('100000');
  });

  it('charges whole gourdes, never less than the price', () => {
    expect(gourdesFor(1000n, '131.23')).toBe(1313n); // 10.00 USD = 1312.3
    expect(gourdesFor(1000n, '131')).toBe(1310n);
    expect(gourdesFor(1n, '131.23456789')).toBe(2n);
    expect(gourdesFor(0n, '131.23')).toBe(0n);
    expect(decimal(1e-7)).toBe('0.0000001');
    expect([decimal('131.23000000'), decimal('130.00000000'), decimal('100')]).toEqual(['131.23', '130', '100']);
  });

  it('splits refunds so that the parts add up to what was paid', () => {
    const p = { baseMinor: 4200n, htgMinor: 551_200n };
    expect(gourdesOfRefund(p, 4200n)).toBe(551_200n);
    let before = 0n, sum = 0n;
    for (const part of [1000n, 1000n, 2200n]) { sum += gourdesOfRefund(p, part, before); before += part; }
    expect(sum).toBe(551_200n);
    expect(gourdesOfRefund(p, 9999n)).toBe(551_200n);
  });

  it('reads Haitian phones however they are written', () => {
    for (const v of ['3712 3456', '+509 3712-3456', '50937123456']) expect(haitianPhone(v)).toBe('50937123456');
    for (const v of ['809 555 0100', '1234', '', null, '50917123456']) expect(haitianPhone(v)).toBeNull();
    expect(haitianPhoneText('50937123456')).toBe('+509 3712 3456');
    expect(openHaitiWallets({ payouts: { moncash: false, natcash: true } })).toEqual(['NATCASH']);
  });

  it('a refund needs its reference; a test payment is only booked once payments are live', () => {
    expect(manualRefundReference('MONCASH', ' TX-1 ')).toBe('TX-1');
    expect(() => manualRefundReference('MONCASH', '')).toThrow('se pagó con MonCash');
    expect(() => manualRefundReference('RD_SANDBOX', null)).toThrow('transferencia');
    (config as any).paymentEnvironment = 'LIVE';
    expect([moncashRefundMode('LIVE'), moncashRefundMode('TEST')]).toEqual(['PROVIDER', 'BOOK_ONLY']);
  });
});

describe('MonCash connection', () => {
  function api(answers: Record<string, (body: any, n: number) => { status?: number; body: any }>) {
    process.env.MONCASH_CLIENT_ID = 'id'; process.env.MONCASH_CLIENT_SECRET = 'secret';
    Object.assign(config as any, { testPaymentsAllowed: true, moncashEnv: 'sandbox' });
    const seen: { url: string; init: any }[] = [], count: Record<string, number> = {};
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      seen.push({ url: String(url), init });
      const key = Object.keys(answers).find((k) => String(url).endsWith(k))!;
      const r = answers[key](init.body, (count[key] = (count[key] ?? 0) + 1));
      return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body } as any;
    });
    const svc = new MoncashService();
    (svc as any).logger = { warn() {} };
    return { svc, seen, count };
  }
  const token = () => ({ body: { access_token: 'T', expires_in: 59 } });

  it('has no provider without keys, nor with test keys once real money is charged', () => {
    delete process.env.MONCASH_CLIENT_ID;
    Object.assign(config as any, { testPaymentsAllowed: true, moncashEnv: 'sandbox' });
    expect(new MoncashService().enabled).toBe(false);
    process.env.MONCASH_CLIENT_ID = 'id'; process.env.MONCASH_CLIENT_SECRET = 'secret';
    expect(new MoncashService().enabled).toBe(true);
    (config as any).testPaymentsAllowed = false;
    expect(new MoncashService().enabled).toBe(false);
    (config as any).moncashEnv = 'live';
    expect(new MoncashService().enabled).toBe(true);
  });

  it('creates the payment and gives the address where the buyer pays', async () => {
    const { svc, seen, count } = api({
      '/oauth/token': token,
      '/v1/CreatePayment': () => ({ status: 202, body: { status: 202, mode: 'sandbox', payment_token: { created: '2026-12-25 05:43:37:461', expired: '2026-12-25 05:53:37:461', token: 'a.b+c' } } }),
    });
    const p = await svc.createPayment(1313, '123456789');
    expect(p.token).toBe('a.b+c');
    expect(Math.abs(p.until.getTime() - Date.now() - 600_000)).toBeLessThan(5_000);
    expect(svc.payUrl(p.token)).toBe('https://sandbox.moncashbutton.digicelgroup.com/Moncash-middleware/Payment/Redirect?token=a.b%2Bc');
    expect(JSON.parse(seen[1].init.body)).toEqual({ amount: 1313, orderId: '123456789' });
    expect(seen[1].init.headers.Authorization).toBe('Bearer T');
    await svc.createPayment(10, '123456780');
    expect(count['/oauth/token']).toBe(1); // the token is reused while it is valid
  });

  it('reads a payment, knows when there is none and does not take a failure for «nobody paid»', async () => {
    const paid = { payment: { reference: '1', transaction_id: '12874820', cost: 1313, message: 'successful', payer: '50937123456' } };
    const { svc, count } = api({
      '/oauth/token': token,
      '/v1/RetrieveOrderPayment': (body, n) => {
        const { orderId } = JSON.parse(body);
        if (orderId === '1') return n === 1 ? { status: 401, body: { error: 'invalid_token' } } : { body: paid };
        return orderId === '2' ? { status: 404, body: { status: 404, error: 'Not Found' } } : orderId === '3' ? { status: 404, body: null } : { status: 500, body: { message: 'x' } };
      },
    });
    await expect(svc.paymentOf('1')).resolves.toEqual({ reference: '1', transactionId: '12874820', amount: '1313.00', payer: '50937123456', message: 'successful' });
    expect(count['/oauth/token']).toBe(2); // an expired token is renewed once
    await expect(svc.paymentOf('2')).resolves.toBeNull();
    for (const r of ['3', '4']) await expect(svc.paymentOf(r)).rejects.toEqual(code('PAYMENT_PROVIDER_ERROR'));
  });
});

describe('MonCash in the checkout', () => {
  const make = (o: { setting?: object; rate?: string | null; environment?: string; ready?: boolean } = {}) => {
    const db: any = { one: jest.fn(async () => ({ ok: o.ready !== false })) };
    const setting = { ...DEFAULT_MONCASH, enabled: true, feePercent: 3, ...o.setting };
    const fx: any = { current: async () => ({ base: 'USD', rates: o.rate === null ? [] : [{ code: 'HTG', rate: '130.00000000', effectiveRate: o.rate ?? '131.23', rateAt: '2026-12-25T00:00:00Z', provider: 'EXCHANGERATE_API' }] }) };
    return new MoncashPaymentsService(db, { get: async () => setting } as any, fx, { enabled: true, configured: true, environment: o.environment ?? 'LIVE' } as any, {} as any);
  };

  it('is offered only in its countries, with the exact gourdes', async () => {
    await expect(make().offer('US', '10.00')).resolves.toBeNull();
    await expect(make().offer(null, '10.00')).resolves.toBeNull();
    await expect(make({ setting: { enabled: false } }).offer('HT', '10.00')).resolves.toBeNull();
    await expect(make({ ready: false }).offer('HT', '10.00')).resolves.toBeNull();
    await expect(make().offer('HT', '10.00')).resolves.toMatchObject({ code: 'MONCASH', available: true, testMode: false, charge: { currency: 'HTG', amount: 1313, rate: '131.23' } });
  });

  it('without a current rate or above the limit it says why', async () => {
    await expect(make({ rate: null }).offer('HT', '10.00')).resolves.toMatchObject({ available: false, reason: expect.stringContaining('no está disponible') });
    await expect(make({ setting: { maxAmountHtg: 1000 } }).offer('HT', '10.00')).resolves.toMatchObject({ available: false, reasonVars: { n: 1000 } });
    await expect(make({ rate: null }).terms('HT')).rejects.toEqual(code('PAYMENT_METHOD_UNAVAILABLE'));
    await expect(make().terms('US')).rejects.toEqual(code('PAYMENT_METHOD_UNAVAILABLE'));
  });

  it('charges what the buyer accepted or asks again', async () => {
    const m = make(), t = await m.terms('HT');
    expect(m.charge(t, '10.00', 1313)).toMatchObject({ amountHtg: 1313, rate: '131.23' });
    expect(() => m.charge(t, '10.00', 1300)).toThrow(expect.objectContaining({ code: 'CHECKOUT_TOTAL_CHANGED' }));
    expect(() => m.charge({ ...t, maxAmountHtg: 1000 }, '10.00')).toThrow(expect.objectContaining({ code: 'MONCASH_AMOUNT_TOO_HIGH' }));
  });
});

describe('MonCash answers become orders', () => {
  const ROW = { payment_id: 'p', customer_id: 'u', checkout_session_id: 'cs', order_id: null, status: 'PENDING', payment_status: 'REQUIRES_ACTION', base_amount: '10.00', base_currency: 'USD', amount_htg: '1313.00', reference: '1', created_at: new Date() };
  const FOUND = { reference: '1', transactionId: 'T1', amount: '1313.00', payer: '50937123456', message: 'successful' };
  function make(o: { row?: object; found?: object | null | Error; finalize?: () => Promise<string>; after?: string } = {}) {
    const moncash: any = {
      row: async () => ({ ...ROW, ...o.row }), lookup: jest.fn(async () => { if (o.found instanceof Error) throw o.found; return o.found === undefined ? FOUND : o.found; }),
      markPaid: jest.fn(), markToReturn: jest.fn(), due: jest.fn(async () => ['p']), returning: async () => ({ ...ROW, ...o.row }),
    };
    const db: any = { one: jest.fn(async () => ({ status: o.after ?? 'EXPIRED', order_id: 'order-0' })) };
    const svc = new PaymentsService(db, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, moncash);
    (svc as any).logger = { warn() {} };
    const finalize = jest.spyOn(svc, 'finalize').mockImplementation(o.finalize ?? (async () => 'order-1'));
    const cancel = jest.spyOn(svc as any, 'cancelLocally').mockResolvedValue(undefined as never);
    return { svc, moncash, finalize, cancel };
  }

  it('paid: the order is created for the price in the marketplace currency', async () => {
    const { svc, moncash, finalize } = make();
    await expect(svc.checkMoncash('p')).resolves.toEqual({ status: 'PAID', orderId: 'order-1' });
    expect(finalize).toHaveBeenCalledWith('p', expect.objectContaining({ externalChargeId: 'T1', amount: '10.00', currency: 'USD' }), null);
    expect(moncash.markPaid).toHaveBeenCalledTimes(1);
  });

  it('not paid yet: nothing changes; a closed purchase says so', async () => {
    const { svc, finalize } = make({ found: null });
    await expect(svc.checkMoncash('p')).resolves.toEqual({ status: 'PENDING' });
    expect(finalize).not.toHaveBeenCalled();
    // Half an hour later the purchase is closed, so its stock is free again.
    const old = make({ found: null, row: { created_at: new Date(Date.now() - 31 * 60_000) } });
    await expect(old.svc.checkMoncash('p')).resolves.toEqual({ status: 'CLOSED' });
    expect(old.cancel).toHaveBeenCalledWith(expect.objectContaining({ id: 'p' }), 'PAYMENT_EXPIRED');
    await expect(make({ found: null, row: { payment_status: 'EXPIRED' } }).svc.checkMoncash('p')).resolves.toEqual({ status: 'CLOSED' });
  });

  it('less money than asked: never an order, the money goes back and the purchase is closed', async () => {
    const { svc, moncash, finalize, cancel } = make({ found: { ...FOUND, amount: '1312.00' } });
    await expect(svc.checkMoncash('p')).resolves.toEqual({ status: 'TO_RETURN' });
    expect(finalize).not.toHaveBeenCalled();
    expect(moncash.markToReturn).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'AMOUNT');
    expect(cancel).toHaveBeenCalled();
  });

  it('paid after the purchase was closed: the money goes back; paid and refunded since: it stays paid', async () => {
    const closed = async () => { throw conflict('PAYMENT_NOT_PENDING', 'El pago ya fue procesado.'); };
    const late = make({ finalize: closed });
    await expect(late.svc.checkMoncash('p')).resolves.toEqual({ status: 'TO_RETURN' });
    expect(late.moncash.markToReturn).toHaveBeenCalledWith(expect.anything(), FOUND, 'CLOSED');
    const refunded = make({ finalize: closed, after: 'REFUNDED' });
    await expect(refunded.svc.checkMoncash('p')).resolves.toEqual({ status: 'PAID', orderId: 'order-0' });
    expect(refunded.moncash.markToReturn).not.toHaveBeenCalled();
  });

  it('a failure while creating the order keeps the payment waiting, never «to return»', async () => {
    const { svc, moncash } = make({ finalize: async () => { throw new Error('db'); } });
    await expect(svc.checkMoncash('p')).rejects.toThrow('db');
    expect(moncash.markToReturn).not.toHaveBeenCalled();
    await expect(svc.checkPendingMoncash()).resolves.toEqual({ paid: 0, toReturn: 0, failed: 1 });
  });

  it('the unsigned notice starts one round at a time, at most every ten seconds', async () => {
    const { svc, moncash } = make();
    await Promise.all([svc.checkPendingMoncash(true), svc.checkPendingMoncash(true), svc.checkPendingMoncash(true)]);
    await svc.checkPendingMoncash(true);
    expect(moncash.due).toHaveBeenCalledTimes(1);
    await svc.checkPendingMoncash();
    expect(moncash.due).toHaveBeenCalledTimes(2);
  });

  it('cancelling asks MonCash first: without an answer nothing is cancelled, and a paid one becomes the order', async () => {
    const pending = { id: 'p', status: 'REQUIRES_ACTION', provider_code: 'MONCASH', environment: 'LIVE', customer_id: 'u', checkout_session_id: 'cs' };
    const run = async (found: object | null | Error) => {
      const m = make({ found });
      jest.spyOn(m.svc as any, 'paymentForCheckout').mockResolvedValue(pending as never);
      return { ...m, r: await m.svc.cancelPending('cs', 'u').catch((e) => e.code) };
    };
    const silent = await run(new Error('timeout'));
    expect(silent.r).toBe('PAYMENT_CANCEL_FAILED');
    expect(silent.cancel).not.toHaveBeenCalled();
    expect((await run(FOUND)).r).toEqual({ status: 'PAID', orderId: 'order-1' });
    const none = await run(null);
    expect(none.r).toEqual({ status: 'CANCELLED' });
    expect(none.cancel).toHaveBeenCalled();
  });
});
