import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { TaxFormsService, usTin } from '../src/seller/tax-forms.service';
import { DEFAULT_TAX_FORMS, invalidTaxForms, normalizeTaxForms } from '../src/seller/tax-forms-settings';

function setup(form: any = null, cfg: Partial<typeof DEFAULT_TAX_FORMS> = {}) {
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('from public.countries')) return params[0] === 'XX' ? null : { '?column?': 1 };
      if (sql.includes('from public.nx_seller_tax_forms')) return form;
      return null;
    }),
    many: jest.fn(async () => []),
    exec: jest.fn(async () => 1),
    tx: jest.fn(async (fn: any) => fn({})),
  };
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_TAX_FORMS, ...cfg })), currency: jest.fn(async () => 'USD') };
  return new TaxFormsService(db, settings, { fire: jest.fn() } as any);
}

const w9 = {
  formType: 'W9' as const, name: 'Ana Pérez', taxClassification: 'INDIVIDUAL', addressLine1: '100 Market St', city: 'Harrisburg', region: 'PA',
  postalCode: '17101', addressCountryCode: 'US', tinType: 'SSN' as const, tin: '123-45-6789', signerName: 'Ana Pérez', certify: true,
};
const w8 = {
  formType: 'W8BEN' as const, name: 'Jean Pierre', countryCode: 'HT', addressLine1: '12 Rue Capois', city: 'Port-au-Prince', addressCountryCode: 'HT',
  tinType: 'FOREIGN' as const, tin: '001-234-567-8', birthDate: '1990-05-01', signerName: 'Jean Pierre', certify: true,
};

describe('tax form validation', () => {
  it('accepts a W-9 with an SSN and a W-8BEN with a foreign number', async () => {
    const svc = setup();
    expect((await svc.validate(w9)).tin).toBe('123456789');
    const f = await svc.validate(w8);
    expect(f.tin).toBe('0012345678');
    expect(f.countryCode).toBe('HT');
  });

  it('rejects bad US numbers, a company without EIN, a US person on a W-8 and an unsigned form', async () => {
    const svc = setup();
    expect(() => usTin('SSN', '923456789')).toThrow();
    expect(() => usTin('ITIN', '123456789')).toThrow();
    expect(() => usTin('EIN', '12345')).toThrow();
    expect(usTin('EIN', '12-3456789')).toBe('123456789');
    await expect(svc.validate({ ...w9, taxClassification: 'LLC_C' })).rejects.toMatchObject({ code: 'TIN_EIN_REQUIRED' });
    await expect(svc.validate({ ...w8, countryCode: 'US' })).rejects.toMatchObject({ code: 'TAX_FORM_W9_REQUIRED' });
    await expect(svc.validate({ ...w8, addressCountryCode: 'US' })).rejects.toMatchObject({ code: 'TAX_FORM_W9_REQUIRED' });
    await expect(svc.validate({ ...w8, birthDate: undefined })).rejects.toMatchObject({ code: 'TAX_BIRTH_DATE_INVALID' });
    await expect(svc.validate({ ...w9, certify: false })).rejects.toMatchObject({ code: 'TAX_CERTIFICATION_REQUIRED' });
    await expect(svc.validate({ ...w8, formType: 'W8BENE', taxClassification: 'CORPORATION', fatcaStatus: 'ACTIVE_NFFE' })).rejects.toMatchObject({ code: 'TAX_SIGNER_CAPACITY_REQUIRED' });
  });
});

describe('payout gate', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  it('blocks without a form, with an expired W-8, and with a pending one when approval is required', async () => {
    await expect(setup(null).assertCanWithdraw('s1')).rejects.toMatchObject({ code: 'TAX_FORM_REQUIRED' });
    await expect(setup({ status: 'APPROVED', expires_at: past }).assertCanWithdraw('s1')).rejects.toMatchObject({ code: 'TAX_FORM_EXPIRED' });
    await expect(setup({ status: 'SUBMITTED', expires_at: null }, { payoutGate: 'APPROVED' }).assertCanWithdraw('s1')).rejects.toMatchObject({ code: 'TAX_FORM_PENDING_REVIEW' });
  });
  it('lets the store withdraw with a valid form, or when the gate is off', async () => {
    await expect(setup({ status: 'SUBMITTED', expires_at: future }).assertCanWithdraw('s1')).resolves.toBeUndefined();
    await expect(setup(null, { payoutGate: 'NONE' }).assertCanWithdraw('s1')).resolves.toBeUndefined();
    await expect(setup(null, { enabled: false }).assertCanWithdraw('s1')).resolves.toBeUndefined();
    expect(await setup(null).canWithdraw('s1')).toBe(false);
  });
});

describe('1099-K thresholds', () => {
  const svc = setup();
  const rules = { ...DEFAULT_TAX_FORMS, stateThresholds: [{ state: 'MA', amount: 600, transactions: 0 }] };
  it('needs both the amount and the transactions over the federal threshold', () => {
    expect(svc.classify(rules, { gross: '25000.00', transactions: 201 }, { status: 'APPROVED', formType: 'W9' }).status).toBe('REPORTABLE');
    expect(svc.classify(rules, { gross: '25000.00', transactions: 200 }, { status: 'APPROVED', formType: 'W9' }).status).not.toBe('REPORTABLE');
    expect(svc.classify(rules, { gross: '16000.00', transactions: 160 }, { status: 'MISSING' }).status).toBe('NEAR');
    expect(svc.classify(rules, { gross: '100.00', transactions: 3 }, { status: 'MISSING' }).status).toBe('BELOW');
  });
  it('applies a lower state threshold and never reports a foreign store', () => {
    expect(svc.classify(rules, { gross: '700.00', transactions: 2 }, { status: 'APPROVED', formType: 'W9', region: 'ma', addressCountry: 'US' })).toMatchObject({ status: 'STATE_REPORTABLE', state: 'MA' });
    expect(svc.classify(rules, { gross: '90000.00', transactions: 900 }, { status: 'APPROVED', formType: 'W8BEN' }).status).toBe('FOREIGN');
  });
});

describe('tax form settings', () => {
  it('normalizes and validates', () => {
    const n = normalizeTaxForms({ payoutGate: 'X', thresholdAmount: -5, stateThresholds: [{ state: 'ma', amount: 600, transactions: 0 }, { state: 'MA', amount: 1 }, { state: '??' }] });
    expect(n.payoutGate).toBe('SUBMITTED');
    expect(n.thresholdAmount).toBe(0);
    expect(n.stateThresholds).toEqual([{ state: 'MA', amount: 600, transactions: 0 }]);
    expect(invalidTaxForms({ warnAtPercent: 5 })).toMatch(/aviso/);
    expect(invalidTaxForms({ stateThresholds: [{ state: 'MA', amount: 1, transactions: 0 }, { state: 'ma', amount: 1, transactions: 0 }] })).toMatch(/repetido/);
    expect(invalidTaxForms({ payoutGate: 'APPROVED', thresholdAmount: 20000 })).toBeNull();
  });
});
