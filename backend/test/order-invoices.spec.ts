import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { OrderInvoicesService } from '../src/admin/order-invoices.service';
import { MailService } from '../src/mail/mail.service';
import { AffiliatesService } from '../src/promotions/affiliates.service';
import { DEFAULT_AFFILIATE_PAYOUTS, invalidAffiliatePayouts, normalizeAffiliatePayouts } from '../src/promotions/affiliate-payout-settings';
import { SellerBalanceService } from '../src/seller/seller-balance.service';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const HEAD = {
  id: 'so-1', public_number: '12', seller_id: 's1', lifecycle_status: 'OPEN', currency: 'USD', order_id: 'o-1', order_number: '1001', placed_at: new Date('2026-12-01'), paid_at: new Date('2026-12-01'),
  payment_status: 'PAID', captured: true, real: true, buyer: 'Ana', gross: '110.00', discount: '10.00', products: '100.00', shipping: '6.99', tax: '6.00', total: '112.99', commission: '18.00', affiliate: '5.00',
  earnings: '77.00', refunded: '0', commission_returned: '0', store_returned: '0', commission_final: '18.00', earnings_final: '77.00',
};

function setup(o: { head?: any; breakdown?: boolean; share?: any; noTable?: boolean; mail?: string; mailOff?: boolean } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const missing = Object.assign(new Error('relation "public.nx_order_invoice_shares" does not exist'), { code: '42P01' });
  const run = (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (o.noTable && sql.includes('nx_order_invoice_shares')) throw missing;
  };
  const db: any = {
    one: jest.fn(async (sql: string, params: any[]) => {
      run(sql, params);
      if (sql.includes('from public.seller_orders so join public.orders o')) return o.head === null ? null : { ...HEAD, ...(o.head ?? {}) };
      if (sql.includes('nx_order_invoice_shares')) return o.share ?? null;
      if (sql.includes('nx_commission_invoices')) return { id: 'inv-1', number: 'NXC-2026-000001' };
      return null;
    }),
    many: jest.fn(async (sql: string, params: any[]) => {
      run(sql, params);
      if (sql.includes('from public.order_items oi')) return [{ id: 'i1', title: 'Blusa', variant: 'M', sku: 'B-1', quantity: 2, unit_price: '55.0000', discount: '10.0000', net: '100.0000', commission: '18.0000' }];
      if (sql.includes('order_applied_rules')) return [{ item: 'i1', type: 'PERCENTAGE', rate: '0.1800' }];
      return [];
    }),
    exec: jest.fn(async (sql: string, params: any[]) => { run(sql, params); return 1; }),
  };
  const settings: any = { get: jest.fn(async (k: string) => (k === 'features.seller_commission_breakdown' ? o.breakdown ?? false : undefined)) };
  const mail: any = { enabled: !o.mailOff, orderInvoiceSent: jest.fn(async () => o.mail ?? 'SENT') };
  const monthly: any = { billTo: jest.fn(async () => ({ store: 'Tienda', name: 'Tienda LLC' })), issuer: jest.fn(async () => ({ legalName: 'NEXOVAX LLC' })) };
  return { svc: new OrderInvoicesService(db, settings, mail, monthly), calls, mail };
}

describe('order invoice', () => {
  it('shows the commission that was really applied, from the frozen amounts', async () => {
    const i = await setup().svc.get('so-1');
    expect(i).toMatchObject({ number: 'V-12', order: 'NX-1001', test: false, cancelled: false, monthlyInvoice: { number: 'NXC-2026-000001' } });
    expect(i.items).toEqual([{ title: 'Blusa', variant: 'M', sku: 'B-1', quantity: 2, unitPrice: '55.00', discount: '10.00', net: '100.00', commissionRate: 18, commission: '18.00' }]);
    expect(i.totals).toMatchObject({ gross: '110.00', discount: '10.00', products: '100.00', commission: '18.00', affiliate: '5.00', earnings: '77.00', total: '112.99' });
  });

  it('exists only once the buyer paid', async () => {
    await expect(setup({ head: { captured: false } }).svc.get('so-1')).rejects.toMatchObject({ response: { code: 'ORDER_NOT_PAID' } });
    await expect(setup({ head: null }).svc.get('so-1')).rejects.toMatchObject({ status: 404 });
  });

  it('a store opens it only if it was sent or the breakdown is on, and always scoped to the store', async () => {
    await expect(setup().svc.forSeller('s1', 'so-1')).rejects.toMatchObject({ status: 404 });
    await expect(setup({ noTable: true }).svc.forSeller('s1', 'so-1')).rejects.toMatchObject({ status: 404 });
    const shared = setup({ share: { last_sent_at: new Date(), emailed_at: null } });
    await expect(shared.svc.forSeller('s1', 'so-1')).resolves.toMatchObject({ number: 'V-12' });
    expect(shared.calls[0].params).toEqual(['so-1', 's1']);
    await expect(setup({ breakdown: true }).svc.forSeller('s1', 'so-1')).resolves.toMatchObject({ number: 'V-12' });
  });

  it('sending opens it to the store, e-mails it and leaves an audit entry', async () => {
    const { svc, calls, mail } = setup();
    await expect(svc.sendToSeller(ADMIN, 'so-1')).resolves.toEqual({ shared: true, emailed: true, email: 'SENT' });
    expect(calls.find((c) => c.sql.includes('insert into public.nx_order_invoice_shares'))!.params).toEqual(['so-1', 's1', 'admin-1']);
    expect(calls.some((c) => c.sql.includes('set emailed_at = now()'))).toBe(true);
    expect(calls.find((c) => c.sql.includes('record_audit_event'))!.params).toContain('FINANCE.ORDER_INVOICE.SENT');
    expect(mail.orderInvoiceSent).toHaveBeenCalledTimes(1);
  });

  it('tells apart «shared» from «e-mailed», and e-mails nothing without the table', async () => {
    const off = setup({ mail: 'SKIPPED' });
    await expect(off.svc.sendToSeller(ADMIN, 'so-1')).resolves.toEqual({ shared: true, emailed: false, email: 'SKIPPED' });
    expect(off.calls.some((c) => c.sql.includes('set emailed_at'))).toBe(false);
    await expect(setup({ mailOff: true }).svc.sendToSeller(ADMIN, 'so-1')).resolves.toMatchObject({ emailed: false, email: 'DISABLED' });
    const old = setup({ noTable: true });
    await expect(old.svc.sendToSeller(ADMIN, 'so-1')).rejects.toMatchObject({ response: { code: 'MIGRATION_REQUIRED' } });
    expect(old.mail.orderInvoiceSent).not.toHaveBeenCalled();
    await expect(old.svc.get('so-1')).resolves.toMatchObject({ sentAt: null });
    await expect(old.svc.sharedWith('s1')).resolves.toEqual([]);
  });

  it('the e-mail carries the breakdown and escapes what the store typed', async () => {
    const invoice = await setup({ head: { refunded: '50.00', store_returned: '38.50', earnings_final: '38.50' } }).svc.get('so-1');
    invoice.items[0].title = '<b>Blusa</b>';
    const db: any = { one: jest.fn(async () => ({ email: 'tienda@example.com', locale: 'en', name: 'Ana', store: 'Tienda', owner_user_id: 'u1' })) };
    const mail = new MailService(db, {} as any);
    const send = jest.spyOn(mail, 'send').mockResolvedValue('SENT');
    await expect(mail.orderInvoiceSent(invoice)).resolves.toBe('SENT');
    const i: any = send.mock.calls[0][0];
    expect(i).toMatchObject({ template: 'PAYOUT_ORDER_INVOICE', to: 'tienda@example.com', entityType: 'SELLER_ORDER', entityId: 'so-1' });
    expect(i.message.subject).toBe('Invoice for order V-12');
    expect(i.message.html).toContain('$18.00');
    expect(i.message.html).toContain('$38.50');
    expect(i.message.html).toContain('/vendedor/finanzas/facturas/pedido/so-1');
    expect(i.message.html).not.toContain('<b>Blusa</b>');
  });
});

describe('affiliate payout minimum', () => {
  it('normalizes and validates; 25 until the admin saves another amount', () => {
    expect(DEFAULT_AFFILIATE_PAYOUTS.minimumAmount).toBe(25);
    expect(normalizeAffiliatePayouts(undefined)).toEqual({ minimumAmount: 25 });
    expect(normalizeAffiliatePayouts({ minimumAmount: '' })).toEqual({ minimumAmount: 25 });
    expect(normalizeAffiliatePayouts({ minimumAmount: '30.5' })).toEqual({ minimumAmount: 30.5 });
    expect(normalizeAffiliatePayouts({ minimumAmount: 0 })).toEqual({ minimumAmount: 0 });
    expect(invalidAffiliatePayouts({ minimumAmount: 0 })).toBeNull();
    for (const bad of [-1, 1001, '', null, 'abc']) expect(invalidAffiliatePayouts({ minimumAmount: bad })).toMatch(/mínimo para pagar/);
  });

  const affiliates = (earnings: [string, string][], minimumAmount = 25) => {
    const settled: any[][] = [];
    const db: any = {
      tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
      many: jest.fn(async () => earnings.map(([released, paid], k) => ({ id: `e${k}`, released, settled: paid }))),
      exec: jest.fn(async (sql: string, params: any[]) => { if (sql.includes('settle_referral_user_manually')) settled.push(params); return 1; }),
    };
    return { settled, svc: new AffiliatesService(db, { notify: jest.fn() } as any, { get: jest.fn(async () => ({ minimumAmount })) } as any) };
  };

  it('settles nothing below the minimum and everything from it on', async () => {
    const below = affiliates([['20.00', '0'], ['10.00', '5.01']]);
    await expect(below.svc.pay(ADMIN, 'u1', 'PAY-123')).rejects.toMatchObject({ response: { code: 'AFFILIATE_BELOW_MINIMUM' } });
    expect(below.settled).toEqual([]);
    const reached = affiliates([['20.00', '0'], ['10.00', '5.00'], ['3.00', '3.00']]);
    await expect(reached.svc.pay(ADMIN, 'u1', 'PAY-123')).resolves.toMatchObject({ paid: '25.00' });
    expect(reached.settled.map((p) => [p[0], p[2]])).toEqual([['e0', '20.00'], ['e1', '5.00']]);
  });

  it('0 turns the minimum off, and an empty balance is still «nothing to pay»', async () => {
    await expect(affiliates([['1.00', '0']], 0).svc.pay(ADMIN, 'u1', 'PAY-123')).resolves.toMatchObject({ paid: '1.00' });
    await expect(affiliates([['5.00', '5.00']]).svc.pay(ADMIN, 'u1', 'PAY-123')).rejects.toMatchObject({ response: { code: 'NOTHING_TO_PAY' } });
  });
});

describe('account statement and the commission switch', () => {
  const statement = (breakdown: boolean, forStore?: boolean) => {
    const db: any = {
      one: jest.fn(async (sql: string) => (sql.includes('seller_balance_transactions') ? { pending: '0', available: '0', reserve: '0', receivable: '0', balance: '0' } : { name: 'Tienda' })),
      many: jest.fn(async () => [{ type: 'SALE', amount: '82.00', pending: '82.00', available: '0', reserve: '0', receivable: '0', balance: '82.00', saleGross: '112.99', saleCommission: '18.00', saleAffiliate: '0' }]),
    };
    const settings: any = { currency: jest.fn(async () => 'USD'), get: jest.fn(async () => breakdown) };
    return new SellerBalanceService(db, settings, {} as any).statement('s1', { from: '2026-12-01', to: '2026-12-24' }, forStore);
  };

  it('the store does not receive the commission while the switch is off; balances do not change', async () => {
    const r: any = await statement(false, true);
    expect(r.rows[0]).not.toHaveProperty('saleCommission');
    expect(r.rows[0]).toMatchObject({ saleGross: '112.99', amount: '82.00' });
    expect(r.closing.balance).toBe('82.00');
  });

  it('it does with the switch on, and the admin always does', async () => {
    expect(((await statement(true, true)) as any).rows[0].saleCommission).toBe('18.00');
    expect(((await statement(false)) as any).rows[0].saleCommission).toBe('18.00');
  });
});
