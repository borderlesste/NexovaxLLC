import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { CommissionInvoicesService } from '../src/admin/commission-invoices.service';
import { DEFAULT_COMMISSION_INVOICES, invalidCommissionInvoices, normalizeCommissionInvoices } from '../src/admin/commission-invoice-settings';
import { DEFAULT_PERIOD_CLOSE } from '../src/admin/period-close-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const RAW = [
  { seller_id: 's1', currency: 'USD', kind: 'COMMISSION', ref: '#V-1', reason: null, at: new Date('2026-11-03'), amount: '20.00' },
  { seller_id: 's1', currency: 'USD', kind: 'COMMISSION_REFUND', ref: '#V-1', reason: null, at: new Date('2026-11-09'), amount: '-5.00' },
  { seller_id: 's1', currency: 'USD', kind: 'ADJUSTMENT', ref: '1234', reason: 'Corrección de envío', at: new Date('2026-11-10'), amount: '3.00' },
  { seller_id: 's2', currency: 'USD', kind: 'COMMISSION', ref: '#V-2', reason: null, at: new Date('2026-11-04'), amount: '7.00' },
  { seller_id: 's2', currency: 'USD', kind: 'COMMISSION_REFUND', ref: '#V-2', reason: null, at: new Date('2026-11-05'), amount: '-7.00' },
];

function setup(o: { existing?: any[]; cfg?: any; ended?: boolean } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  let counter = 0;
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('at time zone $2 as s')) return { s: new Date('2026-11-01T04:00:00Z'), e: o.ended === false ? new Date(Date.now() + 86_400_000) : new Date('2026-12-01T05:00:00Z') };
      if (sql.includes('nx_commission_invoice_counters')) return { n: ++counter };
      if (sql.includes('insert into public.nx_commission_invoices')) return { id: `inv-${counter}` };
      if (sql.includes('from public.sellers s left join public.seller_store_profiles')) return { store: 'Tienda', storeNumber: '10', legalName: 'Tienda LLC', tin_last4: '6789' };
      if (sql.includes("status = 'ISSUED'") && sql.includes('select 1')) return null;
      return null;
    }),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('PLATFORM_COMMISSION_REVENUE')) return RAW.map((r) => ({ ...r }));
      if (sql.includes('select seller_id, currency_code, status from public.nx_commission_invoices')) return o.existing ?? [];
      return [];
    }),
    exec: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const settings: any = {
    get: jest.fn(async (k: string) =>
      k === 'finance.commission_invoices' ? { ...DEFAULT_COMMISSION_INVOICES, ...(o.cfg ?? {}) }
      : k === 'finance.period_close' ? DEFAULT_PERIOD_CLOSE
      : { legalName: 'NEXOVAX LLC', address: 'Harrisburg, PA', taxId: '', registrationNumber: '', phone: '' }),
  };
  const mail: any = { fire: jest.fn(), commissionInvoiceIssued: jest.fn() };
  return { svc: new CommissionInvoicesService(db, settings, mail), calls, mail };
}

describe('commission invoice settings', () => {
  it('normalizes and validates', () => {
    expect(normalizeCommissionInvoices({ numberPrefix: 'nx c', autoIssueDay: 40 })).toMatchObject({ numberPrefix: 'NXC', autoIssueDay: 28 });
    expect(invalidCommissionInvoices({ numberPrefix: 'A' })).toMatch(/prefijo/);
    expect(invalidCommissionInvoices({ taxRate: 6, taxLabel: '' })).toMatch(/nombre del impuesto/);
    expect(invalidCommissionInvoices({ taxRate: 6, taxLabel: 'Sales tax', autoIssueDay: 5 })).toBeNull();
  });
});

describe('commission invoices', () => {
  it('groups lines per store and nets refunds', async () => {
    const groups = await setup().svc.lines(new Date(), new Date(), { includeAdjustments: true, excludeTest: false });
    const s1 = groups.find((g) => g.sellerId === 's1')!;
    expect(s1.subtotal).toBe(1800n);
    expect(s1.lines.map((l) => l.kind)).toEqual(['COMMISSION', 'COMMISSION_REFUND', 'ADJUSTMENT']);
  });

  it('issues one numbered invoice per store with positive net, with tax', async () => {
    const { svc, calls, mail } = setup({ cfg: { taxRate: 6, taxLabel: 'Sales tax' } });
    const r = await svc.issueMonth('2026-11', { actor: ADMIN });
    expect(r).toMatchObject({ issued: 1, skipped: 1 });
    const ins = calls.find((c) => c.sql.includes('insert into public.nx_commission_invoices'))!;
    expect(ins.params[0]).toBe('NXC-2026-000001');
    expect(ins.params.slice(4, 9)).toEqual(['18.00', 0.06, 'Sales tax', '1.08', '19.08']);
    expect(mail.fire).toHaveBeenCalledTimes(1);
  });

  it('skips stores already invoiced (voided too, unless reissuing) and months not ended', async () => {
    expect((await setup({ existing: [{ seller_id: 's1', currency_code: 'USD', status: 'VOID' }] }).svc.issueMonth('2026-11')).issued).toBe(0);
    expect((await setup({ existing: [{ seller_id: 's1', currency_code: 'USD', status: 'VOID' }] }).svc.issueMonth('2026-11', { reissue: true, sellerId: 's1' })).issued).toBe(1);
    await expect(setup({ ended: false }).svc.issueMonth('2026-11')).rejects.toMatchObject({ response: { code: 'INVOICE_MONTH_NOT_ENDED' } });
  });

  it('needs a reason to void', async () => {
    await expect(setup().svc.void(ADMIN, 'inv-1', { reason: 'no' })).rejects.toMatchObject({ response: { code: 'INVOICE_VOID_REASON_REQUIRED' } });
  });
});
