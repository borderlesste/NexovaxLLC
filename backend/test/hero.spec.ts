jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}) }));
import { HERO_MAX_PRODUCTS, inChosenOrder, normalizeLandingHero, normalizeStoreHero } from '../src/catalog/hero';
import { normalizeHomeLayout } from '../src/catalog/home-layout';
import { SellerService } from '../src/seller/seller.service';
import { CatalogService } from '../src/catalog/catalog.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('landing hero (Admin → Portada)', () => {
  it('is on by default with empty texts (the page then shows the default wording)', () => {
    const h = normalizeLandingHero(undefined);
    expect(h.enabled).toBe(true);
    expect(h.title).toBe('');
    expect(h.subtitleHt).toBe('');
    expect(h.productIds).toEqual([]);
  });

  it('trims texts, collapses spaces and cuts them to their limit', () => {
    const h = normalizeLandingHero({ title: '  Compra   en todo\n el mundo ', badge: 'x'.repeat(100), subtitleEn: 7, enabled: false });
    expect(h.title).toBe('Compra en todo el mundo');
    expect(h.badge).toHaveLength(60);
    expect(h.subtitleEn).toBe('');
    expect(h.enabled).toBe(false);
  });

  it('has editable button texts, the «Comparte y gana» button on by default and a known colour', () => {
    const d = normalizeLandingHero({});
    expect(d.shopLabel).toBe('');
    expect(d.sellLabelPt).toBe('');
    expect(d.shareEnabled).toBe(true);
    expect(d.shareTone).toBe('pink');
    const h = normalizeLandingHero({ shopLabel: ' Comprar   ahora ', shareLabelEn: 'y'.repeat(80), shareEnabled: false, shareTone: 'red' });
    expect(h.shopLabel).toBe('Comprar ahora');
    expect(h.shareLabelEn).toHaveLength(40);
    expect(h.shareEnabled).toBe(false);
    expect(h.shareTone).toBe('pink');
    expect(normalizeLandingHero({ shareTone: 'accent' }).shareTone).toBe('accent');
  });

  it('keeps valid product ids once, in order, up to the limit', () => {
    const ids = Array.from({ length: 15 }, (_, i) => id(i + 1));
    const h = normalizeLandingHero({ productIds: [id(3), 'not-an-id', id(3).toUpperCase(), 42, ...ids] });
    expect(h.productIds[0]).toBe(id(3));
    expect(h.productIds).toHaveLength(HERO_MAX_PRODUCTS);
    expect(new Set(h.productIds).size).toBe(HERO_MAX_PRODUCTS);
    expect(h.productIds).not.toContain('not-an-id');
  });

  it('is part of the home layout setting, also for layouts saved before it existed', () => {
    const old = normalizeHomeLayout({ avoidRepeats: false, sections: [] });
    expect(old.hero).toEqual(normalizeLandingHero({}));
    expect(normalizeHomeLayout({ hero: { title: 'Hola', productIds: [id(1)] } }).hero).toMatchObject({ title: 'Hola', productIds: [id(1)] });
  });
});

describe('store hero (seller panel)', () => {
  it('is off until the seller turns it on', () => {
    expect(normalizeStoreHero(null).enabled).toBe(false);
    expect(normalizeStoreHero({ enabled: 'yes' }).enabled).toBe(false);
    expect(normalizeStoreHero({ enabled: true, title: ' Verano ', subtitle: 's'.repeat(300) })).toMatchObject({ enabled: true, title: 'Verano' });
    expect(normalizeStoreHero({ subtitle: 's'.repeat(300) }).subtitle).toHaveLength(240);
  });

  it('cards come back in the chosen order, skipping the ones not listed', () => {
    const cards = [{ id: id(1) }, { id: id(2) }, { id: id(3) }];
    expect(inChosenOrder([id(3), id(9), id(1)], cards).map((c) => c.id)).toEqual([id(3), id(1)]);
  });

  it('saves only the store’s own products, in the chosen order', async () => {
    const execs: { sql: string; args: any[] }[] = [];
    const db = {
      one: jest.fn(async () => null),
      many: jest.fn(async (sql: string, args: any[]) => {
        // The seller owns 1 and 3; 2 belongs to another store.
        if (sql.includes('select id from public.products where seller_id = $1')) return (args[1] as string[]).filter((x) => x !== id(2)).map((x) => ({ id: x }));
        return [];
      }),
      exec: jest.fn(async (sql: string, args: any[]) => { execs.push({ sql, args }); return 1; }),
    };
    const seller = new SellerService(db as any, {} as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any, {} as any, {} as any);
    jest.spyOn(seller, 'store').mockResolvedValue({ ok: true } as any);
    const r = await seller.updateStoreHero('seller', { enabled: true, title: 'Verano', subtitle: '', productIds: [id(3), id(2), id(1)] });
    expect(r).toEqual({ ok: true });
    const save = execs.find((e) => e.sql.includes('set hero = $2::jsonb'));
    expect(save!.args[0]).toBe('seller');
    expect(JSON.parse(save!.args[1])).toEqual({ enabled: true, title: 'Verano', subtitle: '', productIds: [id(3), id(1)] });
  });

  it('a hero without products does not query the catalog', async () => {
    const db = { one: jest.fn(), many: jest.fn(async () => []), exec: jest.fn(async (_sql: string, _args: any[]) => 1) };
    const seller = new SellerService(db as any, {} as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any, {} as any, {} as any);
    jest.spyOn(seller, 'store').mockResolvedValue({} as any);
    await seller.updateStoreHero('seller', { enabled: false, title: '', subtitle: '', productIds: [] });
    expect(db.many).not.toHaveBeenCalled();
    expect(JSON.parse(db.exec.mock.calls[0][1][1])).toEqual({ enabled: false, title: '', subtitle: '', productIds: [] });
  });
});

describe('landing hero products', () => {
  const card = (n: number, photo = true) => ({ id: id(n), imageUrl: photo ? `/api/media/${n}` : null });
  const setup = (byIds: any[], newest: any[]) => {
    const catalog = new CatalogService({} as any, {} as any);
    const list = jest.spyOn(catalog, 'listProducts').mockImplementation(async (q: any) => ({ items: q.ids ? byIds : newest }) as any);
    return { catalog, list };
  };
  const chosen = (...productIds: string[]) => ({ productMode: 'CHOSEN' as const, productIds });
  const rotation = { enabled: true, newest: 6 };

  it('shows exactly the products the admin listed, in the admin’s order', async () => {
    const { catalog, list } = setup([card(1), card(2), card(3)], [card(9)]);
    const { items } = await catalog.landingHeroItems(chosen(id(3), id(1), id(2)), rotation);
    expect(items.map((p: any) => p.id)).toEqual([id(3), id(1), id(2)]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toMatchObject({ ids: [id(3), id(1), id(2)], pageSize: 12 });
  });

  it('with an empty list, shows the newest products that have a photo, up to 12', async () => {
    const newest = [card(1, false), ...Array.from({ length: 15 }, (_, i) => card(i + 2))];
    const { catalog, list } = setup([], newest);
    const { items } = await catalog.landingHeroItems(chosen(), rotation);
    expect(list.mock.calls[0][0]).toMatchObject({ sort: 'newest' });
    expect(items).toHaveLength(12);
    expect(items.map((p: any) => p.id)).not.toContain(id(1));
    expect(items[0].id).toBe(id(2));
  });

  it('a list whose products are all no longer for sale falls back to the newest', async () => {
    const { catalog } = setup([], [card(7)]);
    expect((await catalog.landingHeroItems(chosen(id(4)), rotation)).items.map((p: any) => p.id)).toEqual([id(7)]);
  });

  it('keeps the admin’s list unused while the hero is on automatic', async () => {
    const { catalog, list } = setup([card(1)], [card(7), card(8)]);
    const { items } = await catalog.landingHeroItems({ productMode: 'AUTO', productIds: [id(1)] }, rotation);
    expect(items.map((p: any) => p.id)).toEqual([id(7), id(8)]);
    expect(list.mock.calls.some(([q]) => (q as any).ids)).toBe(false);
  });
});
