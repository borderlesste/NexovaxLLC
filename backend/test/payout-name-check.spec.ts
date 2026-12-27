// Admin → Métodos de cobro: the holder of a payout method next to the names the store gave.
import { AdminService } from '../src/admin/admin.service';
import { checkHolder, matchNames, type StoreNames } from '../src/admin/payout-name-check';

jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

const store = (o: Partial<StoreNames> = {}): StoreNames => ({
  first_name: null, last_name: null, display_name: null, legal_name: null, form_type: null, form_status: null, form_name: null, form_business_name: null, ...o,
});

describe('matchNames', () => {
  it.each([
    ['José Pérez', 'JOSE PEREZ'],
    ['Pérez, José', 'José Pérez'],
    ['María de la Cruz', 'Maria Cruz'],
    ['Jean-Pierre Louis', 'Jean Pierre Louis'],
    ['Jean Pierre', 'Jeanpierre'],
    ["O'Neil Smith", 'ONeil Smith'],
    ['Casa Caribe, L.L.C.', 'Casa Caribe'],
    ['Casa Caribe Inc.', 'Casa Caribe Incorporated'],
  ])('%s = %s', (a, b) => expect([matchNames(a, b), matchNames(b, a)]).toEqual(['match', 'match']));

  it.each([
    ['Ana Gómez', 'Ana María Gómez'],
    ['Ana M. Gómez', 'Ana María Gómez'],
    ['A. Gómez', 'Ana Gómez'],
    ['Alison Gómez', 'Allison Gómez'],
    ['Casa Caribe LLC', 'Casa Caribe Inc'],
  ])('%s ~ %s', (a, b) => expect([matchNames(a, b), matchNames(b, a)]).toEqual(['partial', 'partial']));

  it.each([
    ['Ana Gómez', 'Luis Gómez'],
    ['Ana', 'Ana Gómez'],
    ['João Sá', 'João'],
    ['Ana Gómez', 'Casa Caribe LLC'],
    ['Casa LLC', 'Luz LLC'],
    ['A. G.', 'Ana Gómez'],
    ['Juan Ruiz', 'Juan Diaz'],
    ['LLC', 'Inc'],
    ['...', 'Ana'],
  ])('%s ≠ %s', (a, b) => expect([matchNames(a, b), matchNames(b, a)]).toEqual(['none', 'none']));
});

describe('checkHolder', () => {
  it('compares each name of the store and says which ones are missing', () => {
    expect(checkHolder('Ana Gómez', store({ first_name: 'Ana', last_name: 'Gómez', legal_name: 'Casa Caribe LLC' }))).toEqual([
      { source: 'OWNER', name: 'Ana Gómez', result: 'match' },
      { source: 'LEGAL', name: 'Casa Caribe LLC', result: 'none' },
      { source: 'TAX_FORM', name: null, result: null, form: null, unreviewed: false },
    ]);
  });

  it('shows the closest of the names a source has, and that nobody has reviewed the form', () => {
    const r = checkHolder('Casa Caribe', store({ first_name: 'Ana', display_name: 'Casa Caribe', form_type: 'W9', form_status: 'SUBMITTED', form_name: 'Ana Gómez', form_business_name: 'Casa Caribe LLC' }));
    expect(r[0]).toMatchObject({ name: 'Casa Caribe', result: 'match' });
    expect(r[2]).toEqual({ source: 'TAX_FORM', name: 'Casa Caribe LLC', result: 'match', form: 'W9', unreviewed: true });
  });

  it('gives no verdict without a holder', () => {
    expect(checkHolder(' ', store({ legal_name: 'Casa Caribe' }))[1]).toEqual({ source: 'LEGAL', name: 'Casa Caribe', result: null });
  });
});

describe('in the queue', () => {
  const queue = (names: () => any[]) => {
    const db = {
      many: jest.fn(async (sql: string) => {
        if (sql.includes('nx_seller_tax_forms')) return names();
        if (sql.includes('as total')) return [{ total: 1 }];
        if (sql.includes('group by 1')) return [];
        return [{ id: 'p1', sellerId: 's1', verificationStatus: 'PENDING', holder: 'Ana Gómez' }];
      }),
    };
    const svc: AdminService = Object.assign(Object.create(AdminService.prototype), { db, settings: { get: async () => ({ sellerStats: { adminListRows: 10 } }) }, payoutLog: { log() {}, warn() {} } });
    return svc.payoutAccountsQueue({});
  };

  it('each method carries the comparison with its own store', async () => {
    const r = await queue(() => [{ seller_id: 's2', ...store({ legal_name: 'Ana Gómez' }) }, { seller_id: 's1', ...store({ legal_name: 'Otra SRL' }) }]);
    expect(r.items[0].names[1]).toEqual({ source: 'LEGAL', name: 'Otra SRL', result: 'none' });
  });

  it('is still listed when the names cannot be read', async () => {
    const r = await queue(() => { throw new Error('denied'); });
    expect(r.items[0]).toMatchObject({ id: 'p1', names: null });
  });
});
