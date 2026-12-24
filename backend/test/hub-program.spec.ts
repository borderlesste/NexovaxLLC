import { declarationByHash, declarationFor, DEFAULT_HUB_PROGRAM, invalidHubProgram, normalizeHubProgram } from '../src/hubs/hub-program';
import { localizeMessage } from '../src/common/i18n-errors';
import { ROLES } from '../src/auth/auth';
import { AdminHubsController } from '../src/hubs/hubs.controller';

jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

const ok = { ...DEFAULT_HUB_PROGRAM, applicationCountries: ['DO'] };

describe('Hub program settings', () => {
  it('is off by default and starts with low limits', () => {
    expect(normalizeHubProgram(undefined)).toEqual(DEFAULT_HUB_PROGRAM);
    expect(DEFAULT_HUB_PROGRAM).toMatchObject({ applicationCountries: [], requireIdentity: true, maxPackageValue: 50, maxHeldValue: 250 });
    expect(DEFAULT_HUB_PROGRAM.declaration.es).toBe('Declaro que toda la información proporcionada es verdadera. En caso de fraude o datos falsos, acepto que esto puede llevarme ante la justicia.');
  });

  it('only opens in the Dominican Republic and Haiti', () => {
    expect(normalizeHubProgram({ applicationCountries: ['US', 'HT', 'HT'] }).applicationCountries).toEqual(['HT']);
    expect(invalidHubProgram({ ...ok, applicationCountries: ['US'] })).toContain('República Dominicana y Haití');
    expect(invalidHubProgram(ok)).toBeNull();
    expect(invalidHubProgram({ ...ok, applicationCountries: [] })).toBeNull();
  });

  it('checks limits and the declaration, with messages in the five languages', () => {
    const bad = [
      invalidHubProgram({ ...ok, maxPackageValue: 0 }),
      invalidHubProgram({ ...ok, maxPackageValue: '' }),
      invalidHubProgram({ ...ok, maxPackageValue: 100, maxHeldValue: 50 }),
      invalidHubProgram({ ...ok, declaration: { ...ok.declaration, es: '' } }),
      invalidHubProgram({ ...ok, declaration: { ...ok.declaration, fr: 'corto' } }),
      invalidHubProgram(null),
    ];
    for (const m of bad) for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect([l, localizeMessage(m!, l)]).not.toEqual([l, m]);
    expect(normalizeHubProgram({ maxPackageValue: 300, maxHeldValue: 100 })).toMatchObject({ maxPackageValue: 300, maxHeldValue: 300 });
  });

  it('never mixes a new Spanish text with an old translation', () => {
    const es = 'Declaro bajo juramento que todos los datos de esta solicitud son ciertos y completos.';
    const s = normalizeHubProgram({ declaration: { es } });
    expect(s.declaration).toEqual({ es, en: '', fr: '', ht: '', pt: '' });
    expect(declarationFor(s, 'ht')).toMatchObject({ locale: 'es', text: es });
    expect(normalizeHubProgram({ declaration: { es: DEFAULT_HUB_PROGRAM.declaration.es, en: '' } }).declaration).toMatchObject({ en: '', fr: DEFAULT_HUB_PROGRAM.declaration.fr });
  });

  it('accepts exactly the text that was read', () => {
    const s = DEFAULT_HUB_PROGRAM;
    const read = declarationFor(s, 'fr');
    expect(declarationByHash(s, read.hash, 'fr')).toEqual(read);
    // The person switched language between reading and sending.
    expect(declarationByHash(s, read.hash, 'es')).toEqual(read);
    expect(declarationByHash({ ...s, declaration: { ...s.declaration, fr: `${s.declaration.fr} ` } }, read.hash, 'fr')).toBeNull();
  });
});

describe('Admin → Hubs', () => {
  it('every endpoint is for administrators only (identity documents)', () => {
    const handlers = Object.getOwnPropertyNames(AdminHubsController.prototype).filter((m) => m !== 'constructor');
    expect(handlers.length).toBeGreaterThanOrEqual(9);
    for (const m of handlers) expect([m, Reflect.getMetadata(ROLES, (AdminHubsController.prototype as any)[m])]).toEqual([m, ['ADMIN']]);
  });
});
