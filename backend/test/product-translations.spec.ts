import { ProductTranslationsService } from '../src/catalog/product-translations.service';
import { DEFAULT_PRODUCT_TRANSLATION, invalidProductTranslation, normalizeProductTranslation } from '../src/catalog/product-translation-settings';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function service(rows: any[], settings = DEFAULT_PRODUCT_TRANSLATION) {
  const db = { many: jest.fn(async () => rows) };
  return { svc: new ProductTranslationsService(db as any, { get: async () => settings } as any), db };
}

describe('product translations', () => {
  const card = (id: string, title: string) => ({ id, slug: 's', title, shortDescription: 'corto', price: '1.00', category: { id, name: 'Ropa' } });

  it('swaps card and detail texts by language and keeps the original when a language is missing', async () => {
    const row = { product_id: ID, title: 'Red shirt', short_description: 'short', description: 'Long text', size_guide: null, meta_title: null, meta_description: null, is_manual: false };
    const { svc, db } = service([row]);
    const detail = { ...card(ID, 'Camisa roja'), description: 'Texto largo', sizeGuide: 'S, M', seo: { title: 'Camisa roja', description: 'corto' }, images: [{ url: 'x', alt: 'Camisa roja' }], related: [card(OTHER, 'Pantalón')] };
    const out = await svc.localize(detail, 'en');
    expect(db.many).toHaveBeenCalledTimes(1);
    expect(out.title).toBe('Red shirt');
    expect(out.description).toBe('Long text');
    expect(out.sizeGuide).toBe('S, M'); // not translated → original
    expect(out.seo).toEqual({ title: 'Red shirt', description: 'short' });
    expect(out.images[0].alt).toBe('Red shirt');
    expect(out.translation).toMatchObject({ locale: 'en', automatic: true, showNotice: true, original: { title: 'Camisa roja', description: 'Texto largo' } });
    expect(out.related[0].title).toBe('Pantalón'); // no translation row
    expect(out.category.name).toBe('Ropa');
    expect(detail.title).toBe('Camisa roja'); // input untouched
  });

  it('does nothing when turned off or when nothing looks like a product', async () => {
    const off = service([{ product_id: ID, title: 'X' }], { ...DEFAULT_PRODUCT_TRANSLATION, enabled: false });
    expect((await off.svc.localize({ items: [card(ID, 'Camisa')] }, 'en')).items[0].title).toBe('Camisa');
    expect(off.db.many).not.toHaveBeenCalled();
    const none = service([]);
    await none.svc.localize({ categories: [{ id: ID, name: 'Ropa', slug: 'ropa' }] }, 'fr');
    expect(none.db.many).not.toHaveBeenCalled();
  });

  it('a seller correction shows no automatic-translation notice', async () => {
    const { svc } = service([{ product_id: ID, title: 'Chemise', short_description: null, description: 'Texte', is_manual: true }]);
    const out = await svc.localize({ ...card(ID, 'Camisa'), description: 'Texto', seo: { title: 'Camisa' } }, 'fr');
    expect(out.translation).toMatchObject({ automatic: false, showNotice: false });
    expect(out.shortDescription).toBe('corto');
  });

  it('validates admin settings', () => {
    expect(invalidProductTranslation({ provider: 'DEEPL' })).toBe('Proveedor de traducción no soportado.');
    expect(invalidProductTranslation({ batchSize: 0 })).toMatch(/entre 1 y 50/);
    expect(invalidProductTranslation({ model: 'claude-haiku-5-5', enabled: true })).toBeNull();
    expect(normalizeProductTranslation({ provider: 'X', batchSize: 999 })).toEqual(DEFAULT_PRODUCT_TRANSLATION);
  });
});
