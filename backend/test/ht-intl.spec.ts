import { readFileSync } from 'fs';
import { join } from 'path';
import { HT_COUNTRIES } from '../src/common/ht-intl';
import { mailDate } from '../src/mail/mail.templates';

describe('Haitian Creole dates and countries (Intl has none)', () => {
  it('writes the twelve months in Creole, long and short', () => {
    const names = (month: 'long' | 'short') =>
      Array.from({ length: 12 }, (_, m) => mailDate(new Date(Date.UTC(2026, m, 15)), 'ht', { month, timeZone: 'UTC' }));
    expect(names('long')).toEqual(['janvye', 'fevriye', 'mas', 'avril', 'me', 'jen', 'jiyè', 'out', 'septanm', 'oktòb', 'novanm', 'desanm']);
    expect(names('short').join(' ')).not.toMatch(/mars|mai|juin|juil|août|févr|oct|déc/);
  });

  it('leaves the other languages alone', () => {
    const d = new Date(Date.UTC(2026, 11, 23));
    const o = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' } as const;
    expect(mailDate(d, 'fr', o)).toBe('23 décembre 2026');
    expect(mailDate(d, 'ht', o)).toBe('23 desanm 2026');
    expect(mailDate(d, 'pt', o)).toBe('23 de dezembro de 2026');
  });

  it('the site and the API share the same list', () => {
    expect(HT_COUNTRIES.US).toBe('Etazini');
    const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');
    expect(read('frontend/src/lib/i18n/ht-intl.ts')).toBe(read('backend/src/common/ht-intl.ts'));
  });
});
