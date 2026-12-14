import {
  buildFile, buildNacha, buildPain001, businessDate, checkRow, DEFAULT_PAYOUT_FILES, fileIdModifier, invalidPayoutFiles, isAbaRouting, isBic, isIban,
  normalizePayoutFiles, PayoutFileRow, PayoutFileSettings, planPayoutFiles,
} from '../src/admin/payout-files';
import { normalizePayoutBatches } from '../src/admin/payout-batch-settings';

const settings = (over: Partial<PayoutFileSettings> = {}): PayoutFileSettings =>
  normalizePayoutFiles({
    ...DEFAULT_PAYOUT_FILES,
    countryFormats: [{ country: 'US', format: 'NACHA' }, { country: 'DE', format: 'PAIN001' }, { country: 'DO', format: 'PAIN001' }],
    otherCountries: 'CSV',
    nacha: { ...DEFAULT_PAYOUT_FILES.nacha, immediateDestination: '021000021', immediateDestinationName: 'JPMORGAN CHASE', immediateOrigin: '1123456789', immediateOriginName: 'NEXOVAX LLC', companyName: 'NEXOVAX LLC', companyId: '1123456789' },
    pain001: { ...DEFAULT_PAYOUT_FILES.pain001, initiatingPartyName: 'NEXOVAX LLC', debtorName: 'NEXOVAX LLC', debtorAccount: '123456789', debtorBic: 'CHASUS33' },
    ...over,
  });

const us = (o: Partial<PayoutFileRow> = {}): PayoutFileRow => ({
  payoutId: 'p-us', number: 'PO-10001', seller: 'Light', amount: '118.08', method: 'BANK_ACCOUNT', country: 'US',
  details: { holder_name: 'José Pérez', bank_name: 'Chase', account_number: '000123456789', account_type: 'CHECKING', routing_or_swift: '021000021' }, ...o,
});
const de = (o: Partial<PayoutFileRow> = {}): PayoutFileRow => ({
  payoutId: 'p-de', number: 'PO-10002', seller: 'Berlin', amount: '50.5', method: 'BANK_ACCOUNT', country: 'DE',
  details: { holder_name: 'Max Müller', bank_name: 'Deutsche Bank', account_number: 'DE89370400440532013000', routing_or_swift: 'DEUTDEFF' }, ...o,
});
const now = new Date('2026-12-11T15:30:00Z'); // Friday

describe('payout files: validators', () => {
  it('checks ABA routing numbers with the 3-7-1 checksum', () => {
    expect(isAbaRouting('021000021')).toBe(true);
    expect(isAbaRouting('011000015')).toBe(true);
    expect(isAbaRouting('021000022')).toBe(false);
    expect(isAbaRouting('000000000')).toBe(false);
    expect(isAbaRouting('12345678')).toBe(false);
  });
  it('checks IBAN mod-97 and length per country', () => {
    expect(isIban('DE89370400440532013000')).toBe(true);
    expect(isIban('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(isIban('DO28BAGR00000001212453611324')).toBe(true);
    expect(isIban('DE89370400440532013001')).toBe(false);
    expect(isIban('DE8937040044053201300')).toBe(false);
  });
  it('checks BIC format', () => {
    expect(isBic('DEUTDEFF')).toBe(true);
    expect(isBic('DEUTDEFF500')).toBe(true);
    expect(isBic('DEUT1EFF')).toBe(false);
    expect(isBic('DEUTDE')).toBe(false);
  });
});

describe('payout files: one file per account country and format', () => {
  it('splits a batch by country: NACHA for US, pain.001 for DE, CSV for others', () => {
    const fr = { ...de(), payoutId: 'p-fr', number: 'PO-10003', country: 'FR', details: { holder_name: 'Ana', account_number: 'FR1420041010050500013M02606', routing_or_swift: 'BNPAFRPP' } };
    const plan = planPayoutFiles([us(), de(), fr], 'USD', settings());
    expect(plan.excluded).toEqual([]);
    expect(plan.files.map((f) => `${f.format}:${f.country}:${f.count}:${f.total}`).sort()).toEqual(['CSV:FR:1:50.50', 'NACHA:US:1:118.08', 'PAIN001:DE:1:50.50']);
  });

  it('leaves out payouts with a clear reason', () => {
    const plan = planPayoutFiles(
      [
        us({ payoutId: 'a', details: { holder_name: 'A', account_number: '123456', routing_or_swift: '021000022' } }),
        us({ payoutId: 'b', details: { holder_name: 'B', account_number: '12AB', routing_or_swift: '021000021' } }),
        us({ payoutId: 'c', details: null }),
        us({ payoutId: 'd', details: { account_number: '123456', routing_or_swift: '021000021' } }),
        de({ payoutId: 'e', details: { holder_name: 'E', account_number: 'DE89370400440532013001', routing_or_swift: 'DEUTDEFF' } }),
        de({ payoutId: 'f', details: { holder_name: 'F', account_number: 'DE89370400440532013000', routing_or_swift: 'BNPAFRPP' } }),
        de({ payoutId: 'g', details: { holder_name: 'G', account_number: 'DE89370400440532013000' } }),
        de({ payoutId: 'h', details: { holder_name: 'H', account_number: '532013000', routing_or_swift: 'DEUTDEFF' } }),
        de({ payoutId: 'i', country: 'FR', details: { holder_name: 'I', account_number: 'DE89370400440532013000', routing_or_swift: 'DEUTDEFF' } }),
      ],
      'USD',
      settings({ otherCountries: 'PAIN001' }),
    );
    const reasons = Object.fromEntries(plan.excluded.map((e) => [e.payoutId, e.reason]));
    expect(reasons).toEqual({
      a: 'ROUTING_INVALID', b: 'ACCOUNT_INVALID', c: 'DETAILS_UNREADABLE', d: 'HOLDER_MISSING', e: 'IBAN_INVALID',
      f: 'BIC_COUNTRY_MISMATCH', g: 'BIC_MISSING', h: 'IBAN_REQUIRED', i: 'IBAN_COUNTRY_MISMATCH',
    });
    expect(plan.files).toEqual([]);
  });

  it('NACHA only pays in USD', () => {
    expect(checkRow(us(), 'NACHA', 'EUR', settings())).toEqual({ reason: 'CURRENCY_NOT_USD' });
  });

  it('a country with no format is left out', () => {
    const plan = planPayoutFiles([de({ country: 'HT' })], 'USD', settings({ otherCountries: 'NONE' }));
    expect(plan.excluded[0]).toMatchObject({ reason: 'COUNTRY_NO_FORMAT', format: 'NONE' });
  });

  it('reports missing originator data once per file instead of building a bad file', () => {
    const plan = planPayoutFiles([us(), us({ payoutId: 'x' })], 'USD', settings({ nacha: { ...DEFAULT_PAYOUT_FILES.nacha } }));
    expect(plan.files).toEqual([]);
    expect(plan.errors).toEqual([expect.objectContaining({ code: 'NACHA_SETUP_INCOMPLETE', country: 'US', payouts: 2 })]);
    expect(plan.errors[0].missing).toEqual(expect.arrayContaining(['immediateDestination', 'companyId', 'companyName']));
  });

  it('PayPal and Zelle go to one CSV for the whole batch', () => {
    const pp: PayoutFileRow = { payoutId: 'pp', number: 'PO-1', seller: 'S', amount: '10', method: 'PAYPAL', country: 'HT', details: { holder_name: 'S', email: 's@x.com' } };
    const plan = planPayoutFiles([pp], 'USD', settings());
    expect(plan.files[0]).toMatchObject({ format: 'CSV', country: null });
    const f = buildFile(plan.files[0], 'NXP-2026-0001', 'PAYPAL', 'USD', settings(), now);
    expect(f.filename).toBe('NXP-2026-0001-paypal-usd.csv');
    expect(f.content).toContain('s@x.com');
  });
});

describe('payout files: NACHA', () => {
  it('builds 94-character records in blocks of 10 with correct totals and hash', () => {
    const s = settings();
    const plan = planPayoutFiles([us(), us({ payoutId: 'p2', number: 'PO-10009', amount: '20', details: { holder_name: 'Ana', account_number: '987654321', account_type: 'SAVINGS', routing_or_swift: '011000015' } })], 'USD', s);
    const txt = buildNacha(plan.files[0], 'NXP-2026-0003', s, now, 'C');
    const lines = txt.split('\r\n').filter(Boolean);
    expect(lines.every((l) => l.length === 94)).toBe(true);
    expect(lines.length % 10).toBe(0);
    expect(lines[0].slice(0, 13)).toBe('101 021000021');
    expect(lines[0].slice(13, 23)).toBe('1123456789');
    expect(lines[0][33]).toBe('C'); // file id modifier handed out by the service
    expect(lines[1].slice(0, 4)).toBe('5220');
    expect(lines[1].slice(50, 53)).toBe('CCD');
    expect(lines[1].slice(69, 75)).toBe('261214'); // Friday + 1 business day = Monday
    const e1 = lines[2];
    expect(e1.slice(1, 3)).toBe('22');
    expect(e1.slice(3, 12)).toBe('021000021');
    expect(e1.slice(12, 29)).toBe('000123456789     ');
    expect(e1.slice(29, 39)).toBe('0000011808');
    expect(e1.slice(54, 76)).toBe('JOSE PEREZ            ');
    expect(lines[3].slice(1, 3)).toBe('32');
    const ctl = lines[4];
    expect(ctl.slice(0, 4)).toBe('8220');
    expect(ctl.slice(4, 10)).toBe('000002');
    expect(ctl.slice(10, 20)).toBe(String(2100002 + 1100001).padStart(10, '0'));
    expect(ctl.slice(32, 44)).toBe('000000013808');
    const fc = lines[5];
    expect(fc.slice(0, 13)).toBe('9000001000001');
    expect(fc.slice(13, 21)).toBe('00000002');
    expect(fc.slice(43, 55)).toBe('000000013808');
    expect(lines[6]).toBe('9'.repeat(94));
  });

  it('file id modifiers go A–Z then 0–9 and never wrap around', () => {
    expect(fileIdModifier(1)).toBe('A');
    expect(fileIdModifier(26)).toBe('Z');
    expect(fileIdModifier(27)).toBe('0');
    expect(fileIdModifier(36)).toBe('9');
    const all = Array.from({ length: 36 }, (_, i) => fileIdModifier(i + 1));
    expect(new Set(all).size).toBe(36);
    expect(() => fileIdModifier(37)).toThrow();
    expect(() => fileIdModifier(0)).toThrow();
  });

  it('NACHA only takes US accounts, also when the admin maps another country to it', () => {
    expect(checkRow(us({ country: 'DO' }), 'NACHA', 'USD', settings())).toEqual({ reason: 'NACHA_COUNTRY_NOT_US' });
    expect(invalidPayoutFiles({ countryFormats: [{ country: 'DO', format: 'NACHA' }] })).toMatch(/solo sirve para cuentas de EE. UU./);
    expect(invalidPayoutFiles({ otherCountries: 'NACHA' })).toMatch(/solo sirve/);
  });

  it('a name the format cannot write is left out instead of going blank', () => {
    const zh = us({ details: { holder_name: '张三', account_number: '000123456789', routing_or_swift: '021000021' } });
    expect(checkRow(zh, 'NACHA', 'USD', settings())).toEqual({ reason: 'HOLDER_NOT_LATIN' });
    expect(checkRow(de({ details: { holder_name: '张三', account_number: 'DE89370400440532013000', routing_or_swift: 'DEUTDEFF' } }), 'PAIN001', 'EUR', settings())).toEqual({ reason: 'HOLDER_NOT_LATIN' });
    // CSV keeps the original name (UTF-8).
    expect(checkRow(zh, 'CSV', 'USD', settings())).not.toHaveProperty('reason');
    const s = settings({ pain001: { ...settings().pain001, debtorName: '张三' } });
    expect(planPayoutFiles([de()], 'EUR', s).errors[0].missing).toContain('debtorName');
    expect(invalidPayoutFiles({ pain001: { debtorName: '张三' } })).toMatch(/letras latinas/);
  });

  it('bank holidays typed in the admin are skipped like weekends', () => {
    expect(businessDate(new Date('2026-12-24T15:00:00Z'), 'America/New_York', 1)).toBe('2026-12-25');
    expect(businessDate(new Date('2026-12-24T15:00:00Z'), 'America/New_York', 1, ['2026-12-25'])).toBe('2026-12-28');
    expect(normalizePayoutFiles({ bankHolidays: ['2026-12-25', 'x', '2026-02-30', '2026-12-25'] }).bankHolidays).toEqual(['2026-12-25']);
    expect(invalidPayoutFiles({ bankHolidays: ['2026-13-01'] })).toMatch(/AAAA-MM-DD/);
  });

  it('skips weekends for the effective date', () => {
    expect(businessDate(new Date('2026-12-12T15:00:00Z'), 'America/New_York', 0)).toBe('2026-12-14');
    expect(businessDate(now, 'America/New_York', 1)).toBe('2026-12-14');
    expect(businessDate(now, 'America/New_York', 0)).toBe('2026-12-11');
  });
});

describe('payout files: ISO 20022 pain.001', () => {
  it('builds a credit transfer with IBAN, BIC, totals and escaped text', () => {
    const s = settings();
    const plan = planPayoutFiles([de(), de({ payoutId: 'p3', number: 'PO-10003', amount: '9.5', seller: 'X', details: { holder_name: 'A & B <GmbH>', account_number: 'DE89370400440532013000', routing_or_swift: 'DEUTDEFF' } })], 'EUR', s);
    const x = buildPain001(plan.files[0], 'NXP-2026-0001', 'EUR', s, now, 'NXP-2026-0001-R1-F1');
    expect(x).toContain('<MsgId>NXP-2026-0001-R1-F1</MsgId>');
    expect(x).toContain('urn:iso:std:iso:20022:tech:xsd:pain.001.001.03');
    expect(x).toContain('<NbOfTxs>2</NbOfTxs><CtrlSum>60.00</CtrlSum>');
    expect(x).toContain('<InstdAmt Ccy="EUR">50.50</InstdAmt>');
    expect(x).toContain('<IBAN>DE89370400440532013000</IBAN>');
    expect(x).toContain('<BIC>DEUTDEFF</BIC>');
    expect(x).toContain('<ReqdExctnDt>2026-12-14</ReqdExctnDt>');
    expect(x).toContain('<Othr><Id>123456789</Id></Othr>');
    expect(x).toContain('<Nm>Max Muller</Nm>');
    expect(x).not.toMatch(/<GmbH>/);
  });

  it('version 09 uses BICFI and a dated execution', () => {
    const s = settings({ pain001: { ...settings().pain001, version: '001.001.09' } });
    const plan = planPayoutFiles([de()], 'EUR', s);
    const x = buildPain001(plan.files[0], 'NXP-2026-0001', 'EUR', s, now, 'M1');
    expect(x).toContain('pain.001.001.09');
    expect(x).toContain('<BICFI>DEUTDEFF</BICFI>');
    expect(x).toContain('<ReqdExctnDt><Dt>2026-12-14</Dt></ReqdExctnDt>');
  });

  it('US accounts in pain.001 go by ABA clearing code', () => {
    const s = settings({ countryFormats: [{ country: 'US', format: 'PAIN001' }] });
    const plan = planPayoutFiles([us()], 'USD', s);
    const x = buildPain001(plan.files[0], 'NXP-2026-0001', 'USD', s, now, 'M1');
    expect(x).toContain('<Cd>USABA</Cd></ClrSysId><MmbId>021000021</MmbId>');
  });

  it('the same ids give the same bytes, whatever the time', () => {
    const s = settings();
    const plan = planPayoutFiles([de()], 'EUR', s);
    const a = buildPain001(plan.files[0], 'NXP-2026-0001', 'EUR', s, now, 'NXP-2026-0001-R1-F1');
    const b = buildPain001(plan.files[0], 'NXP-2026-0001', 'EUR', s, new Date(now.getTime() + 60_000), 'NXP-2026-0001-R1-F1');
    expect(a.match(/<MsgId>.*<\/MsgId>/)![0]).toBe(b.match(/<MsgId>.*<\/MsgId>/)![0]);
  });

  it('SEPA needs euros, SLEV and IBANs on both sides', () => {
    const sepa = (p: any) => settings({ pain001: { ...settings().pain001, serviceLevel: 'SEPA', ...p } });
    expect(invalidPayoutFiles({ pain001: { serviceLevel: 'SEPA', chargeBearer: 'SHAR', debtorIban: 'DE89370400440532013000' } })).toMatch(/SLEV/);
    expect(invalidPayoutFiles({ pain001: { serviceLevel: 'SEPA', chargeBearer: 'SLEV' } })).toMatch(/IBAN/);
    const usd = planPayoutFiles([de()], 'USD', sepa({ chargeBearer: 'SHAR' }));
    expect(usd.files).toEqual([]);
    expect(usd.errors[0].missing).toEqual(expect.arrayContaining(['sepaCurrency', 'sepaChargeBearer', 'debtorIban']));
    const ok = sepa({ chargeBearer: 'SLEV', debtorIban: 'DE89370400440532013000' });
    expect(planPayoutFiles([de()], 'EUR', ok).files).toHaveLength(1);
    expect(checkRow(de({ details: { holder_name: 'Max', account_number: '532013000', routing_or_swift: 'DEUTDEFF' } }), 'PAIN001', 'EUR', { ...ok, pain001: { ...ok.pain001, requireIbanWhereUsed: false } })).toEqual({ reason: 'IBAN_REQUIRED' });
  });

  it('the company IBAN loses its spaces before it is checked, never digits', () => {
    // 29 characters without spaces, 36 with them.
    const br = 'BR97 0036 0305 0000 1000 9795 493P 1';
    expect(isIban(br)).toBe(true);
    const s = normalizePayoutFiles({ pain001: { debtorIban: br } });
    expect(s.pain001.debtorIban).toBe('BR9700360305000010009795493P1');
    expect(isIban(s.pain001.debtorIban)).toBe(true);
    const bad = normalizePayoutFiles({ ...settings(), pain001: { ...settings().pain001, debtorIban: 'DE89370400440532013001', debtorAccount: '999' } });
    expect(planPayoutFiles([de()], 'EUR', bad).errors[0].missing).toContain('debtorIban');
  });
});

describe('payout files: CSV template', () => {
  it('leaves out a payout whose data a spreadsheet would run as a formula (default)', () => {
    const s = settings({ countryFormats: [{ country: 'US', format: 'CSV' }] });
    expect(checkRow(us({ details: { holder_name: '=HYPERLINK("x")', account_number: '123456', routing_or_swift: '021000021' } }), 'CSV', 'USD', s)).toEqual({ reason: 'TEXT_FORMULA' });
    const pp: PayoutFileRow = { payoutId: 'pp', number: 'PO-1', seller: 'S', amount: '10', method: 'PAYPAL', country: 'HT', details: { holder_name: 'S', email: '=1+1&"@example.com"' } };
    expect(planPayoutFiles([pp], 'USD', s).excluded[0]).toMatchObject({ reason: 'TEXT_FORMULA' });
    // A real phone number is a number, not a formula.
    const ph: PayoutFileRow = { ...pp, method: 'ZELLE', details: { holder_name: 'S', phone: '+1 809 555 0100' } };
    expect(planPayoutFiles([ph], 'USD', s).files).toHaveLength(1);
  });

  it('checks the e-mail and phone of non-bank payouts', () => {
    const pp = (d: any, external: string | null = null): PayoutFileRow => ({ payoutId: 'pp', number: 'PO-1', seller: 'S', amount: '10', method: 'PAYPAL', country: 'HT', details: { holder_name: 'S', ...d }, external });
    const s = settings({ csvFormulaGuard: 'PREFIX' });
    expect(checkRow(pp({ email: '=1+1&"@example.com"' }), 'CSV', 'USD', s)).toEqual({ reason: 'DESTINATION_INVALID' });
    expect(checkRow(pp({ email: 'ana@example' }), 'CSV', 'USD', s)).toEqual({ reason: 'DESTINATION_INVALID' });
    expect(checkRow(pp({ phone: 'call me' }), 'CSV', 'USD', s)).toEqual({ reason: 'DESTINATION_INVALID' });
    expect(checkRow(pp({}, '=cmd'), 'CSV', 'USD', s)).toEqual({ reason: 'DESTINATION_INVALID' });
    expect(checkRow(pp({ email: 'ana@example.com' }), 'CSV', 'USD', s)).not.toHaveProperty('reason');
  });

  it('PayPal, Zelle and wallets use their own template (PayPal Payouts order by default)', () => {
    const pp: PayoutFileRow = { payoutId: 'pp', number: 'PO-7', seller: 'S', amount: '10', method: 'PAYPAL', country: 'HT', details: { holder_name: 'S', email: 's@x.com' } };
    const s = settings();
    const plan = planPayoutFiles([pp], 'USD', s);
    const f = buildFile(plan.files[0], 'NXP-2026-0001', 'PAYPAL', 'USD', s, now);
    expect(f.content.replace('\ufeff', '').trim()).toBe('s@x.com,10.00,USD,PO-7,Nexovax PO-7');
  });

  it('PREFIX mode neutralises every text cell, not only some', () => {
    const s = settings({ countryFormats: [{ country: 'US', format: 'CSV' }], csvFormulaGuard: 'PREFIX', csv: { delimiter: ',', includeHeader: false, columns: [{ header: 'n', field: 'holder_name' }, { header: 'b', field: 'bank_name' }, { header: 'p', field: 'phone' }, { header: 'a', field: 'amount' }] } });
    const plan = planPayoutFiles([us({ details: { holder_name: '@SUM(1)', bank_name: '-2+3', phone: '+18095550100', account_number: '123456', routing_or_swift: '021000021' } })], 'USD', s);
    const f = buildFile(plan.files[0], 'NXP-2026-0001', 'BANK_ACCOUNT', 'USD', s, now);
    expect(f.content.replace('\ufeff', '').trim()).toBe("'@SUM(1),'-2+3,+18095550100,118.08");
    expect(invalidPayoutFiles({ csv: { columns: [{ header: '=x', field: 'amount' }] } })).toMatch(/no puede empezar/);
  });

  it('uses the admin columns, delimiter and neutralises formulas', () => {
    const s = settings({ countryFormats: [{ country: 'US', format: 'CSV' }], csvFormulaGuard: 'PREFIX', csv: { delimiter: ';', includeHeader: true, columns: [{ header: 'Name', field: 'holder_name' }, { header: 'ABA', field: 'routing' }, { header: 'Cents', field: 'amount_cents' }, { header: 'Ref', field: 'reference' }] } });
    const plan = planPayoutFiles([us({ details: { holder_name: '=HYPERLINK("x")', account_number: '123456', routing_or_swift: '021000021' } })], 'USD', s);
    const f = buildFile(plan.files[0], 'NXP-2026-0001', 'BANK_ACCOUNT', 'USD', s, now);
    const lines = f.content.replace('﻿', '').trim().split('\r\n');
    expect(lines[0]).toBe('Name;ABA;Cents;Ref');
    expect(lines[1]).toBe(`"'=HYPERLINK(""x"")";021000021;11808;NXP-2026-0001/PO-10001`);
    expect(f.filename).toBe('NXP-2026-0001-us-usd.csv');
  });
});

describe('payout files: settings', () => {
  it('defaults keep the old CSV behaviour for non-US accounts and NACHA for US', () => {
    const s = normalizePayoutBatches({}).files;
    expect(s.countryFormats).toEqual([{ country: 'US', format: 'NACHA' }]);
    expect(s.otherCountries).toBe('CSV');
    expect(s.requireMfa).toBe(true);
  });
  it('rejects invalid originator data and duplicate countries', () => {
    expect(invalidPayoutFiles({ countryFormats: [{ country: 'US', format: 'NACHA' }, { country: 'us', format: 'CSV' }] })).toBe('El país US está repetido.');
    expect(invalidPayoutFiles({ nacha: { immediateDestination: '021000022' } })).toMatch(/NACHA/);
    expect(invalidPayoutFiles({ pain001: { debtorIban: 'DE00' } })).toMatch(/IBAN/);
    expect(invalidPayoutFiles({ csv: { columns: [{ header: 'x', field: 'password' }] } })).toMatch(/desconocido/);
    expect(invalidPayoutFiles(settings())).toBeNull();
  });
});
