// Pure helpers of the admin panel (frontend/src/lib): unsaved edits, totals and dates in the accounting zone.
import { keepEdited, mergeEdits, mergeRowEdits, withRow } from '../../frontend/src/lib/form-merge';
import { countedAmount, referenceTotals } from '../../frontend/src/lib/bank-reference-totals';
import { figuresSource, hasFigures, trialBalanceCsv } from '../../frontend/src/lib/trial-balance';
import { localDateTimeInput, stampInZone } from '../../frontend/src/lib/zoned-date';

describe('unsaved edits survive a reload of the settings', () => {
  it('keeps the edited setting and takes the fresh value of the others', () => {
    const base = { name: 'Nexovax', limit: 10, reco: { on: true } };
    const typed = { name: 'Nexovax 2', limit: 10, reco: { on: true } };
    const fresh = { name: 'Nexovax', limit: 20, reco: { on: false }, added: 1 };
    expect(mergeEdits<any>(base, typed, fresh)).toEqual({ name: 'Nexovax 2', limit: 20, reco: { on: false }, added: 1 });
  });

  it('after saving, what was sent is the new base: the value the server normalized is shown', () => {
    const sent = { name: ' Nexovax ' };
    expect(mergeEdits(sent, sent, { name: 'Nexovax' })).toEqual({ name: 'Nexovax' });
    expect(mergeEdits(sent, { name: 'typed meanwhile' }, { name: 'Nexovax' })).toEqual({ name: 'typed meanwhile' });
  });

  it('saving one country keeps the rate being typed in another', () => {
    const base = [{ c: 'US', rate: '0' }, { c: 'CA', rate: '5' }, { c: 'MX', rate: '16' }];
    const typed = [{ c: 'US', rate: '7' }, { c: 'CA', rate: '6' }, { c: 'MX', rate: '16' }];
    const fresh = [{ c: 'US', rate: '7' }, { c: 'CA', rate: '5' }, { c: 'FR', rate: '20' }];
    expect(mergeRowEdits('c', withRow('c', base, typed[0]), typed, fresh)).toEqual([{ c: 'US', rate: '7' }, { c: 'CA', rate: '6' }, { c: 'FR', rate: '20' }]);
  });

  it('keeps one edited part of the help center', () => {
    expect(keepEdited([{ q: 'a' }], [{ q: 'b' }], [{ q: 'a' }])).toEqual([{ q: 'b' }]);
    expect(keepEdited([{ q: 'a' }], [{ q: 'a' }], [{ q: 'c' }])).toEqual([{ q: 'c' }]);
  });
});

describe('totals of the bank references', () => {
  const row = (amount: string, countedAmount: string | undefined, environment: string | null = 'LIVE', currency = 'USD') => ({ amount, countedAmount, environment, currency });

  it('leaves out tests and payouts not paid or reversed, by currency', () => {
    expect(referenceTotals([row('10.00', '10.00'), row('5.00', '0'), row('7.00', '0', 'TEST'), row('3.00', '3.00', null, 'EUR')])).toEqual([['USD', 10], ['EUR', 3]]);
    expect(referenceTotals([row('5.00', '0')])).toEqual([]);
  });

  it('with an API that does not send the figure yet, at least tests are left out', () => {
    expect(countedAmount(row('5.00', undefined, 'TEST'))).toBe(0);
    expect(countedAmount(row('5.00', undefined))).toBe(5);
  });
});

describe('figures of an accounting month on screen, in print and in the CSV', () => {
  const month = (o: Record<string, unknown> = {}) => ({
    month: '2026-11', timeZone: 'America/New_York', from: '2026-11-01T04:00:00Z', to: '2026-12-01T05:00:00Z', status: 'OPEN', source: 'LIVE',
    closedAt: null, snapshotAt: null, computedAt: '2026-12-22T15:00:00Z', differences: [] as { code: string }[],
    rows: [{ code: 'BANK_CASH', class: 'ASSET', currency: 'USD', opening: '0.00', debits: '123.45', credits: '0.00', closing: '123.45', batches: 2 }],
    currencies: [{ currency: 'USD', debits: '123.45', credits: '123.45' }], ...o,
  });
  const closed = { status: 'CLOSED', closedAt: '2026-12-06T12:00:00Z' };
  const csv = (d: any) => trialBalanceCsv(d, { t: (s) => s, account: (c) => c, accountClass: (c) => c, status: d.status });

  it('an open or reopened month exports the live ledger and says so', () => {
    for (const status of ['OPEN', 'REOPENED']) {
      const out = csv(month({ status }))!;
      expect(out).toContain('"BANK_CASH","BANK_CASH","ASSET","USD","0.00","123.45"');
      expect(out).toContain('"Cifras","Calculadas ahora con el libro mayor","2026-12-22 10:00 (America/New_York)"');
      expect(out).toContain('"Desde","2026-11-01 00:00 (America/New_York)"\n"Hasta (sin incluir)","2026-12-01 00:00 (America/New_York)"');
      expect(out).not.toContain('"Cerrado"');
    }
  });

  it('a closed month with its copy exports it, with the date it was saved and the accounts that differ today', () => {
    const out = csv(month({ ...closed, source: 'SNAPSHOT', snapshotAt: '2026-12-06T12:00:00Z', computedAt: '2026-12-06T12:00:00Z', differences: [{ code: 'BANK_CASH' }] }))!;
    expect(out).toContain('"Cerrado","2026-12-06 07:00 (America/New_York)"');
    expect(out).toContain('"Cifras","Guardadas al cerrar el mes","2026-12-06 07:00 (America/New_York)"');
    expect(out).toContain('"Cuentas que hoy difieren de lo guardado","BANK_CASH"');
  });

  it('the withdrawals requested and cancelled in the month are taken off and listed, with the full ledger total', () => {
    const p = { id: 'p', number: 'PO-1', seller: 'Tienda', currency: 'USD', amount: '4.00', reservedAt: '2026-11-12T12:00:00Z', cancelledAt: '2026-11-13T12:00:00Z', sameMonth: true };
    const base = month({});
    const out = csv({ ...base, currencies: [{ ...base.currencies[0], debits: '14.00', credits: '14.00', netDebits: '10.00', netCredits: '10.00' }], cancelledPayouts: { count: 1, items: [p] } })!;
    expect(out).toContain('"Total","","","USD","","10.00","10.00"');
    expect(out).toContain('"Total con los retiros cancelados","","","USD","","14.00","14.00"');
    expect(out).toContain('"PO-1","Tienda","2026-11-12 07:00","2026-11-13 07:00","USD","4.00","No suma"');
    expect(csv(base)).not.toContain('Retiros cancelados');
  });

  it('exports an open month from an API that does not say when it was computed', () => {
    expect(csv(month({ source: undefined, computedAt: undefined }))).toContain('"Calculadas ahora con el libro mayor",""');
  });

  it('a closed month without its copy has nothing to show or export', () => {
    // The second one: an API older than the page, which still sends today's figures for a closed month.
    for (const d of [month({ ...closed, source: 'MISSING', rows: [], currencies: [], computedAt: null }), month({ ...closed, source: undefined }), month({ ...closed, source: 'LIVE' })]) {
      expect(figuresSource(d)).toBe('MISSING');
      expect(hasFigures(d)).toBe(false);
      expect(csv(d)).toBeNull();
    }
  });

  it('an older API that keeps the copy to itself is not taken for a missing copy, nor its live figures for the close', () => {
    const d = month({ ...closed, source: undefined, snapshotAt: '2026-12-06T12:00:00Z' });
    expect(figuresSource(d)).toBe('UNAVAILABLE');
    expect(csv(d)).toBeNull();
  });
});

describe('dates in the zone of the accounting months', () => {
  it('a New York month starts and ends at midnight there, also across the November clock change', () => {
    expect(stampInZone('2026-11-01T04:00:00Z', 'America/New_York')).toBe('2026-11-01 00:00');
    expect(stampInZone('2026-12-01T05:00:00Z', 'America/New_York')).toBe('2026-12-01 00:00');
  });

  it('uses the zone it is given, not the one of the computer', () => {
    expect(stampInZone('2026-11-01T04:00:00Z', 'America/Sao_Paulo')).toBe('2026-11-01 01:00');
  });

  it('gives the local time to a date and time field', () => {
    expect(localDateTimeInput(new Date(2026, 0, 5, 9, 7))).toBe('2026-01-05T09:07');
  });
});
