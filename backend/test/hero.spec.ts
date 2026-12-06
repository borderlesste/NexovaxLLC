jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}) }));
import { HERO_MAX_PRODUCTS, inChosenOrder, normalizeLandingHero, normalizeStoreHero } from '../src/catalog/hero';
import { normalizeHomeLayout } from '../src/catalog/home-layout';
import { SellerService } from '../src/seller/seller.service';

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
    const seller = new SellerService(db as any, {} as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any);
    jest.spyOn(seller, 'store').mockResolvedValue({ ok: true } as any);
    const r = await seller.updateStoreHero('seller', { enabled: true, title: 'Verano', subtitle: '', productIds: [id(3), id(2), id(1)] });
    expect(r).toEqual({ ok: true });
    const save = execs.find((e) => e.sql.includes('set hero = $2::jsonb'));
    expect(save!.args[0]).toBe('seller');
    expect(JSON.parse(save!.args[1])).toEqual({ enabled: true, title: 'Verano', subtitle: '', productIds: [id(3), id(1)] });
  });

  it('a hero without products does not query the catalog', async () => {
    const db = { one: jest.fn(), many: jest.fn(async () => []), exec: jest.fn(async (_sql: string, _args: any[]) => 1) };
    const seller = new SellerService(db as any, {} as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any);
    jest.spyOn(seller, 'store').mockResolvedValue({} as any);
    await seller.updateStoreHero('seller', { enabled: false, title: '', subtitle: '', productIds: [] });
    expect(db.many).not.toHaveBeenCalled();
    expect(JSON.parse(db.exec.mock.calls[0][1][1])).toEqual({ enabled: false, title: '', subtitle: '', productIds: [] });
  });
});
