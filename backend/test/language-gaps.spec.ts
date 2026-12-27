import { readFileSync } from 'fs';
import { join } from 'path';
import { bankTransferGaps, commissionsGaps, companyGaps, faqGaps, homeGaps, sellerHelpGaps, seoGaps, templateGaps } from '../../frontend/src/lib/language-gaps';

const full = (f: string) => ({ [f]: 'x', [`${f}En`]: 'x', [`${f}Fr`]: 'x', [`${f}Ht`]: 'x', [`${f}Pt`]: 'x' });

describe('admin texts missing one of the five languages', () => {
  it('names the text and the languages that are empty (blank counts as empty)', () => {
    expect(faqGaps([{ ...full('q'), ...full('a') }, { ...full('q'), qPt: '  ', a: 'solo español' }])).toEqual([
      { label: 'Pregunta {n}', n: 2, missing: ['Português (Brasil)'] },
      { label: 'Respuesta {n}', n: 2, missing: ['English', 'Français', 'Kreyòl ayisyen', 'Português (Brasil)'] },
    ]);
    expect(sellerHelpGaps([{ ...full('title'), ...full('body'), bodyHt: undefined }])).toEqual([{ label: 'Texto {n}', n: 1, missing: ['Kreyòl ayisyen'] }]);
    expect(commissionsGaps({ ...full('body'), bodyFr: null })).toEqual([{ label: 'Texto', missing: ['Français'] }]);
    expect(seoGaps({ ...full('title'), description: 'x' })[0].label).toBe('Meta descripción');
  });

  it('a text empty in every language uses the default wording: nothing to ask', () => {
    expect(companyGaps({ supportHours: '', footerText: '' })).toEqual([]);
    expect(faqGaps(undefined)).toEqual([]);
  });

  it('Spanish counts too', () => {
    expect(companyGaps({ ...full('footerText'), footerText: '' })).toEqual([{ label: 'Texto del pie de página', missing: ['Español'] }]);
  });

  it('skips what visitors cannot see', () => {
    expect(bankTransferGaps({ enabled: false, instructions: 'x' })).toEqual([]);
    expect(bankTransferGaps({ enabled: true, instructions: 'x' })).toHaveLength(1);
    const names = { hero: { title: 'Título', shareLabel: 'Botón' }, sections: { deals: 'Ofertas' } };
    const layout = (on: boolean) => ({ hero: { ...full('title'), shareLabel: 'x', shareEnabled: on }, sections: [{ key: 'deals', enabled: on, title: 'x', titleEn: 'x' }] });
    expect(homeGaps(layout(false), names)).toEqual([]);
    expect(homeGaps(layout(true), names).map((g) => [g.label, g.a])).toEqual([['Botón', undefined], ['Título de «{a}»', 'Ofertas']]);
  });

  it('message templates keep their texts by locale', () => {
    expect(templateGaps([{ title: 'Hola', texts: { es: 'x', en: 'x', fr: 'x', ht: 'x', pt: '' } }])).toEqual([{ label: 'Mensaje «{a}»', a: 'Hola', missing: ['Português (Brasil)'] }]);
  });

  it('the wording of the dialog exists in the other four languages', () => {
    const read = (f: string) => JSON.parse(readFileSync(join(__dirname, '../../frontend/src/lib/i18n', `${f}.json`), 'utf8'));
    for (const d of [Object.assign({}, ...[1, 2, 3, 4, 5].map((i) => read(`en-${i}`))), read('fr'), read('ht'), read('pt')])
      for (const k of ['Faltan traducciones', 'Guardar de todos modos', 'Volver y completar', 'Falta en: {a}', 'Título de «{a}»', 'Mensaje «{a}»', 'Pregunta {n}']) expect(d[k]).toBeTruthy();
  });
});
