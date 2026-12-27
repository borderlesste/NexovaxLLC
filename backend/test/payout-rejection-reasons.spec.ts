jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { DEFAULT_PAYOUT_REJECTION_REASONS as DEFAULTS, invalidPayoutRejectionReasons, normalizePayoutRejectionReasons, REJECTION_LANGS } from '../src/admin/payout-rejection-reasons';
import { SellerService } from '../src/seller/seller.service';

describe('list of causes to reject a payout method', () => {
  it('the ones that come with the platform are valid and complete in the five languages', () => {
    expect(invalidPayoutRejectionReasons(DEFAULTS)).toBeNull();
    expect(normalizePayoutRejectionReasons(DEFAULTS)).toEqual(DEFAULTS);
    expect(new Set(DEFAULTS.map((r) => r.id)).size).toBe(DEFAULTS.length);
    for (const r of DEFAULTS) for (const l of REJECTION_LANGS) expect(r[l]).toMatch(/\.$/);
    expect(normalizePayoutRejectionReasons(undefined)).toEqual(DEFAULTS);
  });

  it('refuses an empty list, a cause without Spanish, tags and too many', () => {
    const one = DEFAULTS[0];
    for (const bad of [[], 'x', [null], [{ ...one, es: ' ' }], [{ ...one, en: '<b>hola</b>' }], [{ ...one, pt: 'x'.repeat(201) }], Array(21).fill(one)]) expect(invalidPayoutRejectionReasons(bad)).toEqual(expect.any(String));
    expect(invalidPayoutRejectionReasons([{ ...one, fr: '' }])).toBeNull();
  });

  it('keeps the ids, gives one to a cause that lacks it or repeats it, and drops unknown fields', () => {
    const [a, b, c] = normalizePayoutRejectionReasons([{ ...DEFAULTS[0], extra: 1 }, DEFAULTS[0], { es: ' Falta algo. ', kind: 'OTHER' }]);
    expect(a).toEqual(DEFAULTS[0]);
    expect(b.id).not.toBe(a.id);
    expect(c).toEqual({ id: expect.stringMatching(/^[\w-]{1,40}$/), kind: 'ALL', es: 'Falta algo.', en: '', fr: '', ht: '', pt: '' });
  });
});

describe('payout methods of a store', () => {
  const rows = [{ id: 'a', verificationStatus: 'FAILED' }, { id: 'b', verificationStatus: 'VERIFIED' }];
  const list = (audit: () => Promise<any[]>) => {
    const db = { many: jest.fn(async (sql: string) => (sql.includes('audit_events') ? audit() : rows)) };
    return (Object.assign(Object.create(SellerService.prototype), { db }) as SellerService).payoutAccounts('s1');
  };

  it('a rejected one says what to correct; without the audit trail the list still works', async () => {
    const reasons = [{ es: 'Falta algo.' }];
    expect(await list(async () => [{ entity_id: 'a', reason: 'Falta algo.', reasons }])).toEqual([{ ...rows[0], reason: 'Falta algo.', reasons }, rows[1]]);
    expect(await list(async () => { throw new Error('down'); })).toEqual(rows);
  });
});
