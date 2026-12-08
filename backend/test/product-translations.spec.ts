import { missingLocales, ProductTexts, ProductTranslationsService } from '../src/catalog/product-translations.service';
import { searchMatch, searchScore } from '../src/catalog/catalog.service';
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
    const row = { product_id: ID, title: 'Red shirt', short_description: 'short', description: 'Long text', size_guide: null, meta_title: null, meta_description: null, is_manual: false, fresh: true };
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
    const { svc } = service([{ product_id: ID, title: 'Chemise', short_description: null, description: 'Texte', is_manual: true, fresh: true }]);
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

  // ---------------------------------------------------------------- regressions (audit 2026-12-06)
  describe('seller edits the original text', () => {
    const detail = () => ({ ...card(ID, 'Camisa azul'), description: 'Algodón', seo: { title: 'Camisa azul' } });

    it('an automatic translation of the old text is not shown: the buyer sees the current original', async () => {
      const { svc, db } = service([{ product_id: ID, title: 'Red shirt', short_description: 'short', description: 'Polyester', is_manual: false, fresh: false }]);
      const out = await svc.localize(detail(), 'en');
      expect(out.title).toBe('Camisa azul');
      expect(out.description).toBe('Algodón');
      expect(out.translation).toBeUndefined();
      // The freshness is decided in SQL against the product's current texts, not the stored row alone.
      const sql = (db.many.mock.calls[0] as any[])[0] as string;
      expect(sql).toMatch(/t\.source_hash = md5\(/);
      expect(sql).toMatch(/join public\.products p/);
    });

    it("an outdated seller correction is not shown either: the buyer sees the original until the seller saves it again", async () => {
      const { svc } = service([{ product_id: ID, title: 'Blue shirt (fixed)', short_description: null, description: 'Cotton', is_manual: true, fresh: false }]);
      const out = await svc.localize(detail(), 'en');
      expect(out.title).toBe('Camisa azul');
      expect(out.translation).toBeUndefined();
    });

    it('catalog search ignores outdated translations (automatic or corrected)', () => {
      for (const sql of [searchMatch('$1'), searchScore('$1')]) {
        expect(sql).toMatch(/pt\.source_hash = \(select j\.source_hash from public\.nx_product_translation_jobs j/);
        expect(sql).not.toMatch(/is_manual/);
      }
    });
  });

  describe('provider returns incomplete translations', () => {
    const src: ProductTexts = { title: 'Camisa', shortDescription: 'Corta', description: 'Larga', sizeGuide: null, metaTitle: null, metaDescription: null };
    const full = (l: string) => ({ title: `T-${l}`, shortDescription: `S-${l}`, description: `D-${l}`, sizeGuide: null, metaTitle: null, metaDescription: null });

    it('detects missing languages and missing texts', () => {
      expect(missingLocales(src, { sourceLocale: 'es', translations: { en: full('en'), fr: full('fr'), ht: full('ht'), pt: full('pt') } })).toEqual([]);
      expect(missingLocales(src, { sourceLocale: 'es', translations: { en: full('en') } })).toEqual(['fr', 'ht', 'pt']);
      expect(missingLocales(src, { sourceLocale: 'es', translations: { en: full('en'), fr: { ...full('fr'), description: null }, ht: full('ht'), pt: full('pt') } })).toEqual(['fr']);
      // Unknown original language → all four are expected.
      expect(missingLocales(src, { sourceLocale: null, translations: { en: full('en'), fr: full('fr'), ht: full('ht'), pt: full('pt') } })).toEqual(['es']);
    });

    function jobDb(hash = 'h1') {
      const row = { id: ID, title: 'Camisa', short_description: 'Corta', description: 'Larga', size_guide: null, meta_title: null, meta_description: null, source_hash: hash };
      const exec = jest.fn(async (..._a: any[]) => 1);
      const db = { one: jest.fn(async () => row), exec, many: jest.fn(async () => [{ product_id: ID }]), tx: async (fn: any) => fn({}) };
      const settings = { ...DEFAULT_PRODUCT_TRANSLATION, enabled: true, provider: 'CLAUDE' as const };
      const svc = new ProductTranslationsService(db as any, { get: async () => settings } as any);
      (svc as any).apiKey = () => 'key';
      const sqls = () => exec.mock.calls.map((c) => String(c[0]));
      return { svc, exec, sqls, settings };
    }

    it('saves the complete languages, never marks the job DONE and schedules a retry', async () => {
      const { svc, exec, sqls } = jobDb();
      (svc as any).claudeTranslate = jest.fn(async () => ({ sourceLocale: 'es', translations: { en: full('en'), fr: { ...full('fr'), description: null } } }));
      expect(await svc.processDue()).toBe('Product translations: 0 translated, 1 failed');
      const inserts = exec.mock.calls.filter((c) => /insert into public\.nx_product_translations/.test(String(c[0])));
      expect(inserts.map((c) => c[1][1])).toEqual(['en']);
      expect(sqls().some((q) => /status = 'DONE'/.test(q))).toBe(false);
      const retry = exec.mock.calls.find((c) => /attempts = attempts \+ 1/.test(String(c[0])))!;
      expect(retry[1][1]).toMatch(/missing fr, ht, pt/);
    });

    it('marks the job DONE only when every language came back', async () => {
      const { svc, sqls } = jobDb();
      (svc as any).claudeTranslate = jest.fn(async () => ({ sourceLocale: 'es', translations: { en: full('en'), fr: full('fr'), ht: full('ht'), pt: full('pt') } }));
      expect(await svc.processDue()).toBe('Product translations: 1 translated, 0 failed');
      expect(sqls().filter((q) => /status = 'DONE'/.test(q))).toHaveLength(1);
    });

    it('Claude: a text left out is reported missing, never replaced by the original', async () => {
      const { svc } = jobDb();
      const reply = { sourceLocale: 'es', translations: ['en', 'fr', 'ht', 'pt'].map((l) => ({ locale: l, ...full(l), ...(l === 'ht' ? { description: '' } : {}) })) };
      (svc as any).anthropic = { key: 'key', client: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }] }) } } };
      const res = await (svc as any).claudeTranslate(src, 'm', 'key');
      expect(res.translations.ht.description).toBeNull();
      expect(missingLocales(src, res)).toEqual(['ht']);
    });

    it('Google: a missing translatedText is reported missing, never replaced by the original', async () => {
      const { svc } = jobDb();
      const fetchMock = jest.spyOn(global, 'fetch' as any).mockImplementation((async (_url: string, init: any) => {
        const body = JSON.parse(init.body);
        const data = !body.target ? { detections: [[{ language: 'es' }]] }
          : { translations: body.q.map((q: string, i: number) => (body.target === 'fr' && i === 2 ? {} : { translatedText: `${body.target}:${q}` })) };
        return { ok: true, status: 200, json: async () => ({ data }) };
      }) as any);
      try {
        const res = await (svc as any).googleTranslate(src, 'key');
        expect(res.translations.fr.description).toBeNull();
        expect(res.translations.en.description).toBe('en:Larga');
        expect(missingLocales(src, res)).toEqual(['fr']);
      } finally {
        fetchMock.mockRestore();
      }
    });
  });

  describe('manual corrections', () => {
    it('the automatic pass never overwrites a correction', async () => {
      const row = { id: ID, title: 'Camisa', short_description: null, description: null, size_guide: null, meta_title: null, meta_description: null, source_hash: 'h1' };
      const exec = jest.fn(async (..._a: any[]) => 1);
      const db = { one: jest.fn(async () => row), exec, tx: async (fn: any) => fn({}) };
      const svc = new ProductTranslationsService(db as any, { get: async () => DEFAULT_PRODUCT_TRANSLATION } as any);
      (svc as any).claudeTranslate = jest.fn(async () => ({ sourceLocale: 'es', translations: Object.fromEntries(['en', 'fr', 'ht', 'pt'].map((l) => [l, { title: l, shortDescription: null, description: null, sizeGuide: null, metaTitle: null, metaDescription: null }])) }));
      await (svc as any).translateOne(ID, { ...DEFAULT_PRODUCT_TRANSLATION, provider: 'CLAUDE' }, 'key');
      const upserts = exec.mock.calls.filter((c) => /insert into public\.nx_product_translations/.test(String(c[0])));
      expect(upserts).toHaveLength(4);
      for (const u of upserts) expect(String(u[0])).toMatch(/where nx_product_translations\.is_manual = false/);
    });
  });
});
