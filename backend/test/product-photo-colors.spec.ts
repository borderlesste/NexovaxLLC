jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { config } from '../src/config';
import { DEFAULT_PRODUCT_AI } from '../src/catalog/product-ai-settings';
import { parseColorLinks, ProductPhotoColorsService } from '../src/seller/product-photo-colors.service';

const COLORS = [
  { valueId: 'yellow', label: 'Amarillo', swatch: '#F5C518', variantId: 'v-yellow' },
  { valueId: 'black', label: 'Negro', swatch: '#111111', variantId: 'v-black' },
  { valueId: 'red', label: 'Rojo', swatch: '#D62828', variantId: 'v-red' },
];

type Run = { fingerprint: string; status: string; attempts: number; claim_token: string | null; fresh: boolean };

function setup({
  media = [] as any[], linkedMeanwhile = false, answer = { photos: [] as any[] } as any, settings = DEFAULT_PRODUCT_AI as any,
  storeLeft = 99, globalLeft = 99, stopReason = 'end_turn', text = undefined as string | undefined,
} = {}) {
  const updates: [string, string][] = [];
  const state = { run: null as Run | null, colors: COLORS, storeLeft, globalLeft, batches: [] as any[], refunds: 0 };
  let lock = Promise.resolve();
  const db = {
    // Transactions run one at a time (like the row locks they take); a thrown error rolls back the budget.
    tx: (run: (c: unknown) => Promise<unknown>) => {
      const go = lock.then(async () => {
        const before = { storeLeft: state.storeLeft, globalLeft: state.globalLeft };
        try {
          return await run({});
        } catch (e) {
          Object.assign(state, before);
          throw e;
        }
      });
      lock = go.then(() => undefined, () => undefined);
      return go;
    },
    many: jest.fn(async (sql: string) => {
      if (sql.includes('from public.product_media m')) return media.map((m) => ({ asset_status: 'READY', ...m }));
      if (sql.includes('from public.product_options')) return [{ id: 'opt-color', name: 'Color', display_type: 'SWATCH' }];
      if (sql.includes('from public.product_option_values')) return state.colors;
      return [];
    }),
    one: jest.fn(async (sql: string, args: any[] = []) => {
      if (sql.includes('from public.products p join public.sellers')) return { seller_id: 'seller' };
      if (sql.includes('variant_id is not null')) return linkedMeanwhile ? { x: 1 } : null;
      if (sql.includes('select fingerprint, status, attempts')) return state.run;
      if (sql.includes('select claim_token from')) return state.run;
      if (sql.includes('nx_product_photo_ai_usage') && !sql.includes("'global'")) return state.storeLeft-- > 0 ? { uses: 1 } : null;
      if (sql.includes('nx_product_photo_ai_usage')) return state.globalLeft-- > 0 ? { uses: 1 } : null;
      if (sql.includes('count(*)::int as n')) return { n: 0 };
      if (sql.includes('insert into public.nx_photo_color_batches')) {
        if (state.batches.some((b) => b.status === 'RUNNING')) throw new Error('duplicate key');
        const b = { id: `b${state.batches.length}`, status: 'RUNNING', total: 0, done: 0, analyzed: 0, products: 0, photos: 0, no_match: 0, skipped: 0, failed: 0, stale: 0 };
        state.batches.push(b);
        return b;
      }
      if (sql.includes('from public.nx_photo_color_batches order by')) return state.batches[state.batches.length - 1] ?? null;
      return null;
    }),
    exec: jest.fn(async (sql: string, args: any[] = []) => {
      if (sql.includes('insert into public.nx_product_photo_color_runs')) {
        state.run ??= { fingerprint: args[1], status: 'SKIPPED', attempts: 0, claim_token: null, fresh: false };
        return 1;
      }
      if (sql.includes("status = 'RUNNING', reason = null")) {
        const r = state.run!;
        r.attempts = r.fingerprint === args[1] && ['FAILED', 'RUNNING'].includes(r.status) ? r.attempts + 1 : 1;
        Object.assign(r, { fingerprint: args[1], status: 'RUNNING', claim_token: args[2], fresh: true });
        return 1;
      }
      if (sql.includes('update public.nx_product_photo_color_runs set status')) {
        const r = state.run!;
        if (sql.includes('claim_token = $2') && r.claim_token !== args[1]) return 0;
        Object.assign(r, { status: sql.includes('claim_token = $2') ? args[2] : args[1], claim_token: null, fresh: false });
        return 1;
      }
      if (sql.includes('nx_product_photo_ai_usage set uses')) {
        state.refunds++;
        return 1;
      }
      if (sql.includes('update public.product_media set variant_id')) {
        updates.push([args[0], args[1]]);
        return 1;
      }
      return 0;
    }),
  };
  const svc = new ProductPhotoColorsService(db as any, { get: async () => ({ ...DEFAULT_PRODUCT_AI, ...settings }) } as any, {} as any);
  jest.spyOn(svc, 'loadImages').mockImplementation(async (ids) => ids.map((id) => (id === 'asset-broken' ? null : { mediaType: 'image/jpeg', data: id })));
  const create = jest.fn(async () => ({ stop_reason: stopReason, content: [{ type: 'text', text: text ?? JSON.stringify(answer) }] }));
  (svc as any).client = { key: 'key', client: { messages: { create } } };
  return { svc, db, updates, create, state };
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
    expect(await svc.link('product')).toEqual({ outcome: 'linked', photos: 3 });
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
    expect(await svc.link('product')).toEqual({ outcome: 'linked', photos: 2 });
    expect(updates).toEqual([['black', 'v-black'], ['yellow', 'v-yellow']]);
  });

  it("never touches a product whose photos the seller already linked", async () => {
    const already = setup({ media: [photo('red', 'v-red'), photo('black')] });
    expect((await already.svc.link('product')).reason).toBe('ALREADY_LINKED');
    expect(already.create).not.toHaveBeenCalled();

    const meanwhile = setup({ media: [photo('red'), photo('black')], linkedMeanwhile: true, answer: { photos: [{ photo: 1, color: 3 }] } });
    expect((await meanwhile.svc.link('product')).reason).toBe('ALREADY_LINKED');
    expect(meanwhile.updates).toEqual([]);
  });

  it('does nothing when the assistant is off or there is a single photo', async () => {
    const off = setup({ media: [photo('red'), photo('black')], settings: { ...DEFAULT_PRODUCT_AI, enabled: false } });
    expect((await off.svc.link('product')).reason).toBe('DISABLED');
    const single = setup({ media: [photo('red')] });
    expect((await single.svc.link('product')).reason).toBe('NOT_ENOUGH');
    expect(off.create).not.toHaveBeenCalled();
    expect(single.create).not.toHaveBeenCalled();
  });

  it('waits for the last change before analyzing', async () => {
    jest.useFakeTimers();
    try {
      const { svc } = setup();
      const link = jest.spyOn(svc, 'link').mockResolvedValue({ outcome: 'skipped', photos: 0 });
      svc.schedule('p');
      await jest.advanceTimersByTimeAsync(15_000);
      svc.schedule('p');
      await jest.advanceTimersByTimeAsync(15_000);
      expect(link).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(6_000);
      expect(link).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  // ------------------------------------------------------------------ audit 2026-12-10 (F1–F6)
  const two = () => [photo('red'), photo('black')];

  it('F1: never calls Claude without a photo analysis left in the store or marketplace budget', async () => {
    const store = setup({ media: two(), storeLeft: 0 });
    expect(await store.svc.link('product')).toEqual({ outcome: 'skipped', reason: 'STORE_BUDGET', photos: 0 });
    const global = setup({ media: two(), globalLeft: 0 });
    expect(await global.svc.link('product')).toEqual({ outcome: 'skipped', reason: 'GLOBAL_BUDGET', photos: 0 });
    expect(global.state.storeLeft).toBe(99); // the store's reservation was rolled back with it
    const off = setup({ media: two(), settings: { photoColorsEnabled: false } });
    expect((await off.svc.link('product')).reason).toBe('DISABLED');
    expect(store.create).not.toHaveBeenCalled();
    expect(global.create).not.toHaveBeenCalled();
    expect(off.create).not.toHaveBeenCalled();
  });

  it('F1: the same budget stops repeated analyses (one per reservation)', async () => {
    const { svc, create, state } = setup({ media: two(), storeLeft: 1, answer: { photos: [] } });
    await svc.link('product');
    state.colors = [...COLORS].reverse(); // new inputs, but no analysis left today
    expect((await svc.link('product')).reason).toBe('STORE_BUDGET');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('F2: photos and colors that matched nothing are not analyzed again; a relevant change is', async () => {
    const { svc, create, state } = setup({ media: two(), answer: { photos: [{ photo: 1, color: 0 }] } });
    expect(await svc.link('product')).toEqual({ outcome: 'no_match', photos: 0 });
    expect((await svc.link('product')).reason).toBe('DONE_BEFORE');
    expect((await svc.link('product', 'batch')).reason).toBe('DONE_BEFORE');
    expect(create).toHaveBeenCalledTimes(1);
    state.colors = [...COLORS, { valueId: 'blue', label: 'Azul', swatch: '#0000FF', variantId: 'v-blue' }];
    await svc.link('product');
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('F3: two runs of the same product at once make one call to Claude', async () => {
    const { svc, create, updates } = setup({ media: two(), answer: { photos: [{ photo: 1, color: 3 }] } });
    const [a, b] = await Promise.all([svc.link('product'), svc.link('product', 'batch')]);
    expect(create).toHaveBeenCalledTimes(1);
    expect([a.outcome, b.outcome].sort()).toEqual(['linked', 'skipped']);
    expect([a.reason, b.reason]).toContain('IN_PROGRESS');
    expect(updates).toEqual([['red', 'v-red']]);
  });

  it('F3: analyses on one server wait for a free slot (photoConcurrency)', async () => {
    const { svc, create } = setup({ media: two(), settings: { photoConcurrency: 1 } });
    let inFlight = 0;
    let most = 0;
    create.mockImplementation(async () => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"photos":[]}' }] };
    });
    // Different products: each has its own claim (the mock keeps one run row, so reset it between claims).
    const runs = await Promise.all(['p1', 'p2', 'p3'].map(async (p, i) => {
      await new Promise((r) => setTimeout(r, i));
      return (svc as any).limited(1, () => create());
    }));
    expect(runs).toHaveLength(3);
    expect(most).toBe(1);
  });

  it('F5: an answer about colors that changed meanwhile is not written', async () => {
    const { svc, create, updates, state } = setup({ media: two(), answer: { photos: [{ photo: 1, color: 3 }] } });
    create.mockImplementationOnce(async () => {
      state.colors = COLORS.map((c) => (c.valueId === 'red' ? { ...c, variantId: 'v-green', label: 'Verde' } : c));
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ photos: [{ photo: 1, color: 3 }] }) }] };
    });
    expect(await svc.link('product', 'batch')).toEqual({ outcome: 'stale', photos: 0 });
    expect(updates).toEqual([]);
    expect(state.run?.status).toBe('STALE');
  });

  it.each([
    ['refusal', undefined, 'REFUSAL'],
    ['max_tokens', undefined, 'TRUNCATED'],
    ['end_turn', 'not json', 'INVALID_ANSWER'],
  ])('F6: a %s answer is a failure, not «no match», and is retried a limited number of times', async (stopReason, text, reason) => {
    const { svc, create, state } = setup({ media: two(), stopReason, text, settings: { photoMaxAttempts: 2 } });
    expect(await svc.link('product')).toEqual({ outcome: 'failed', reason, photos: 0 });
    expect(state.run?.status).toBe('FAILED');
    await svc.link('product');
    expect((await svc.link('product')).reason).toBe('GAVE_UP');
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('F6: unreadable photos fail without calling Claude and give the reservation back', async () => {
    const { svc, create, state } = setup({ media: [photo('broken'), photo('black')] });
    expect(await svc.link('product')).toEqual({ outcome: 'failed', reason: 'PHOTOS_UNREADABLE', photos: 0 });
    expect(create).not.toHaveBeenCalled();
    expect(state.refunds).toBe(1);
  });

  it('F4: two batch starts at once create one batch; the other gets it', async () => {
    const { svc } = setup();
    jest.spyOn(svc as any, 'runBatch').mockResolvedValue(undefined);
    const [a, b] = await Promise.all([svc.startBackfill('admin'), svc.startBackfill('admin')]);
    expect([a.started, b.started].filter(Boolean)).toHaveLength(1);
    expect(a.id ?? b.id).toBe('b0');
    expect((a.started ? (b as any) : (a as any)).reason).toBe('RUNNING');
  });
});
