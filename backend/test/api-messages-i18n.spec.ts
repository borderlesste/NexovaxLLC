import { localizeMessage } from '../src/common/i18n-errors';
import { EXTRA } from '../src/common/i18n-extra';
import { DOMAIN_MESSAGES, forbidden, notFound } from '../src/common/errors';
import { PT } from '../src/common/i18n-pt';

describe('API messages in every UI language', () => {
  it('translates every message of the extra catalog', () => {
    for (const [es, [en, fr, ht]] of Object.entries(EXTRA)) {
      expect(localizeMessage(es, 'en')).toBe(en);
      expect(localizeMessage(es, 'fr')).toBe(fr);
      expect(localizeMessage(es, 'ht')).toBe(ht);
    }
  });

  it('keeps the values inside sentences with embedded data', () => {
    expect(localizeMessage('Solo hay 3 unidades disponibles.', 'en')).toBe('Only 3 units are available.');
    expect(localizeMessage('SKU: «AB-1» está repetido (también en la fila 3).', 'fr')).toBe('SKU : « AB-1 » est en double (aussi à la ligne 3).');
    expect(localizeMessage('Imagen 2: El enlace redirige demasiadas veces.', 'en')).toBe('Image 2: The link redirects too many times.');
    expect(localizeMessage('No se puede eliminar todavía: Tiene devoluciones abiertas.', 'ht')).toBe('Ou poko ka efase l: Gen retou ki louvri.');
  });

  it('uses the right gender in Spanish and translates the noun', () => {
    expect(notFound('Devolución').message).toBe('Devolución no encontrada.');
    expect(notFound('Producto').message).toBe('Producto no encontrado.');
    expect(localizeMessage('Devolución no encontrada.', 'en')).toBe('Return not found.');
    expect(localizeMessage('Tarjeta no encontrada.', 'fr')).toBe('Carte introuvable.');
  });

  it('translates every message of the extra catalog to Brazilian Portuguese', () => {
    for (const es of Object.keys(EXTRA)) {
      expect(PT[es]).toBeTruthy();
      expect(localizeMessage(es, 'pt')).toBe(PT[es]);
    }
  });

  it('Brazilian Portuguese keeps values and translates the noun', () => {
    expect(localizeMessage('Devolución no encontrada.', 'pt')).not.toBe('Devolución no encontrada.');
    expect(localizeMessage('Solo hay 3 unidades disponibles.', 'pt')).toContain('3');
    expect(localizeMessage('Solo hay 3 unidades disponibles.', 'pt')).not.toBe('Solo hay 3 unidades disponibles.');
  });

  it('translates the messages of the database rules (cart, checkout, payouts) and the default ones', () => {
    for (const es of [...Object.values(DOMAIN_MESSAGES).map(([, m]) => m), forbidden().message, 'No se pudo completar la operación (some rule).'])
      for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect([l, es, localizeMessage(es, l)]).not.toEqual([l, es, es]);
  });

  it('translates the label of «debe ser un número entre x e y»', () => {
    expect(localizeMessage('Peso de la misma categoría: debe ser un número entre 0 y 1.', 'pt')).toBe('Peso da mesma categoria: deve ser um número entre 0 e 1.');
    expect(localizeMessage('Descripción: es obligatoria (mínimo 10 caracteres).', 'fr')).toBe('Descripción : obligatoire (10 caractères minimum).');
  });

  it('leaves Spanish untouched', () => {
    expect(localizeMessage('Selecciona el motivo.', 'es')).toBe('Selecciona el motivo.');
  });
});
