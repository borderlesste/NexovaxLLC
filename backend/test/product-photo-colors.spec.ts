jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { config } from '../src/config';
import { DEFAULT_PRODUCT_AI } from '../src/catalog/product-ai-settings';
import { parseColorLinks, ProductPhotoColorsService } from '../src/seller/product-photo-colors.service';

const COLORS = [
  { valueId: 'yellow', label: 'Amarillo', swatch: '#F5C518', variantId: 'v-yellow' },
  { valueId: 'black', label: 'Negro', swatch: '#111111', variantId: 'v-black' },
  { valueId: 'red', label: 'Rojo', swatch: '#D62828', variantId: 'v-red' },
];

function setup({ media = [] as any[], linkedMeanwhile = false, answer = { photos: [] as any[] } as any, settings = DEFAULT_PRODUCT_AI } = {}) {
  const updates: [string, string][] = [];
  const db = {
    tx: (run: (c: unknown) => unknown) => run({}),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('from public.product_media')) return media;
      if (sql.includes('from public.product_options')) return [{ id: 'opt-color', name: 'Color', display_type: 'SWATCH' }];
      if (sql.includes('from public.product_option_values')) return COLORS;
      if (sql.includes('from public.assets')) return media.map((m) => ({ id: m.asset_id, storage_bucket: 'b', storage_key: m.asset_id, status: 'READY' }));
      return [];
    }),
    one: jest.fn(async (sql: string) => (sql.includes('variant_id is not null') && linkedMeanwhile ? { x: 1 } : null)),
    exec: jest.fn(async (sql: string, args: any[]) => {
      if (sql.includes('update public.product_media set variant_id')) updates.push([args[0], args[1]]);
      return sql.includes('update public.product_media') ? 1 : 0;
    }),
  };
  const svc = new ProductPhotoColorsService(db as any, { get: async () => settings } as any, {} as any);
  jest.spyOn(svc, 'loadImages').mockImplementation(async (ids) => ids.map((id) => (id === 'asset-broken' ? null : { mediaType: 'image/jpeg', data: id })));
  const create = jest.fn(async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] }));
  (svc as any).client = { key: 'key', client: { messages: { create } } };
  return { svc, db, updates, create };
}

const photo = (id: string, variant_id: string | null = null) => ({ id, asset_id: `asset-${id}`, variant_id });

describe('linking product photos to their colors', () => {
  const prevKey = config.anthropicApiKey;
  beforeAll(() => ((config as any).anthropicApiKey = 'key'));
  afterAll(() => ((config as any).anthropicApiKey = prevKey));

  it('reads the answer strictly', () => {
    const m = parseColorLinks({ photos: [{ photo: 1, color: 3 }, { photo: 2, color: 0 }, { photo: 3, color: 9 }, { photo: 1, color: 2 }, { photo: 4, color: 1 }, { photo: 9, color: 1 }] }, 4, 3);
    expect([...m]).toEqual([[0, 2], [3, 0]]);
    expect(parseColorLinks(null, 3, 3).size).toBe(0);
  });

  it('links each photo to the variant of the color it shows, and leaves unsure photos general', async () => {
    // Photos in the store order: red, black, yellow, size chart (the colors are listed yellow, black, red).
    const { svc, updates, create } = setup({
      media: [photo('red'), photo('black'), photo('yellow'), photo('chart')],
      answer: { photos: [{ photo: 1, color: 3 }, { photo: 2, color: 2 }, { photo: 3, color: 1 }, { photo: 4, color: 0 }] },
    });
    expect(await svc.link('product')).toBe(3);
    expect(updates).toEqual([['red', 'v-red'], ['black', 'v-black'], ['yellow', 'v-yellow']]);
    const content = (create.mock.calls[0] as any)[0].messages[0].content;
    expect(content.filter((b: any) => b.type === 'image')).toHaveLength(4);
    expect(content[content.length - 1].text).toContain('1. Amarillo (#F5C518)\n2. Negro (#111111)\n3. Rojo (#D62828)');
  });

  it('numbers only the photos it could read', async () => {
    const { svc, updates } = setup({
      media: [photo('broken'), photo('black'), photo('yellow')],
      answer: { photos: [{ photo: 1, color: 2 }, { photo: 2, color: 1 }] },
    });
    expect(await svc.link('product')).toBe(2);
    expect(updates).toEqual([['black', 'v-black'], ['yellow', 'v-yellow']]);
  });

  it("never touches a product whose photos the seller already linked", async () => {
    const already = setup({ media: [photo('red', 'v-red'), photo('black')] });
    expect(await already.svc.link('product')).toBe(0);
    expect(already.create).not.toHaveBeenCalled();

    const meanwhile = setup({ media: [photo('red'), photo('black')], linkedMeanwhile: true, answer: { photos: [{ photo: 1, color: 3 }] } });
    expect(await meanwhile.svc.link('product')).toBe(0);
    expect(meanwhile.updates).toEqual([]);
  });

  it('does nothing when the assistant is off or there is a single photo', async () => {
    const off = setup({ media: [photo('red'), photo('black')], settings: { ...DEFAULT_PRODUCT_AI, enabled: false } });
    expect(await off.svc.link('product')).toBe(0);
    const single = setup({ media: [photo('red')] });
    expect(await single.svc.link('product')).toBe(0);
    expect(off.create).not.toHaveBeenCalled();
    expect(single.create).not.toHaveBeenCalled();
  });

  it('waits for the last change before analyzing', () => {
    jest.useFakeTimers();
    try {
      const { svc } = setup();
      const link = jest.spyOn(svc, 'link').mockResolvedValue(0);
      svc.schedule('p');
      jest.advanceTimersByTime(15_000);
      svc.schedule('p');
      jest.advanceTimersByTime(15_000);
      expect(link).not.toHaveBeenCalled();
      jest.advanceTimersByTime(6_000);
      expect(link).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
