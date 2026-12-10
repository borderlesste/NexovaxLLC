jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { config } from '../src/config';
import { DEFAULT_PRODUCT_AI, invalidProductAi, normalizeProductAi } from '../src/catalog/product-ai-settings';
import { cleanBrand, cleanLine, cleanPackage, cleanText, ProductAiService, selectableCategories, slugify, sniffImage } from '../src/seller/product-ai.service';

const TOP = '11111111-1111-4111-8111-111111111111';
const SHOES = '22222222-2222-4222-8222-222222222222';
const BAGS = '33333333-3333-4333-8333-333333333333';
const HOME = '44444444-4444-4444-8444-444444444444';
const SELLER = '55555555-5555-4555-8555-555555555555';
const COLOR = '66666666-6666-4666-8666-666666666666';
const MATERIAL = '77777777-7777-4777-8777-777777777777';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
const file = (buf: Buffer) => ({ buffer: buf, size: buf.length, mimetype: 'image/jpeg', originalname: 'p.jpg' }) as any;

const CATEGORIES = [
  { id: TOP, parent_id: null, name: 'Moda' },
  { id: SHOES, parent_id: TOP, name: 'Zapatos' },
  { id: BAGS, parent_id: TOP, name: 'Bolsos' },
  { id: HOME, parent_id: null, name: 'Hogar' },
];

const step1 = {
  isProduct: true,
  title: 'Zapatillas deportivas running <b>negras</b>',
  shortDescription: 'Zapatillas ligeras para correr.',
  description: 'Zapatillas para correr.\n\n\n\n- Suela de goma\n- Cordones',
  brand: 'Nike',
  condition: 'NEW',
  categoryCode: 'C1',
  colorVariants: ['Negro', 'Blanco', 'Negro'],
  package: { weightKg: 0.9, lengthCm: 33, widthCm: 22, heightCm: 12 },
  metaTitle: 'Zapatillas running negras',
  metaDescription: 'Zapatillas deportivas ligeras para correr.',
  notes: ['Confirma el peso y la medida de la caja.'],
};

function setup({ uses = 1, defs = [] as any[], replies = [step1] as any[], settings = DEFAULT_PRODUCT_AI } = {}) {
  const db = {
    one: jest.fn(async () => (uses > 0 ? { uses } : null)),
    many: jest.fn(async () => CATEGORIES),
    exec: jest.fn(async () => 1),
  };
  const seller = { getProduct: jest.fn(), attributeDefinitions: jest.fn(async () => defs) };
  const photos = { loadImages: jest.fn(async (ids: string[]) => ids.map((id) => (id.startsWith('0') ? null : { mediaType: 'image/jpeg', data: id }))), schedule: jest.fn() };
  const svc = new ProductAiService(db as any, { get: async () => settings } as any, seller as any, photos as any);
  const create = jest.fn();
  for (const r of replies) create.mockResolvedValueOnce(r instanceof Error ? Promise.reject(r) : { stop_reason: r.stop ?? 'end_turn', content: [{ type: 'text', text: JSON.stringify(r) }] });
  (svc as any).client = { key: 'key', client: { messages: { create } } };
  return { svc, db, seller, create, photos };
}

describe('product AI assistant', () => {
  const prevKey = config.anthropicApiKey;
  beforeAll(() => ((config as any).anthropicApiKey = 'key'));
  afterAll(() => ((config as any).anthropicApiKey = prevKey));

  it('validates and normalizes the admin settings', () => {
    expect(normalizeProductAi(null)).toEqual(DEFAULT_PRODUCT_AI);
    expect(normalizeProductAi({ enabled: false, model: ' claude-sonnet-5-5 ', dailyLimit: 5 })).toEqual({ ...DEFAULT_PRODUCT_AI, enabled: false, model: 'claude-sonnet-5-5', dailyLimit: 5 });
    expect(normalizeProductAi({ photoGlobalDaily: 50, photoConcurrency: 9 })).toEqual({ ...DEFAULT_PRODUCT_AI, photoGlobalDaily: 50 });
    expect(invalidProductAi({ photoMaxAttempts: 0 })).toMatch(/intentos por producto.*entre 1 y 10/);
    expect(normalizeProductAi({ dailyLimit: 0, model: 'bad model' })).toEqual(DEFAULT_PRODUCT_AI);
    expect(invalidProductAi({ dailyLimit: 501 })).toMatch(/entre 1 y 500/);
    expect(invalidProductAi({ model: 'x y' })).toMatch(/identificador/);
    expect(invalidProductAi({ enabled: true, dailyLimit: 10 })).toBeNull();
  });

  it('cleans what the model writes so the product form accepts it', () => {
    expect(cleanLine('  Hola <script>x</script>\u0007 mundo ', 140)).toBe('Hola x mundo');
    expect(cleanLine('---', 10)).toBe('');
    expect(cleanLine('uno dos tres cuatro', 12)).toBe('uno dos tres');
    expect(cleanText('a\r\n\r\n\r\n\r\nb  c', 100)).toBe('a\n\nb c');
    expect(cleanBrand('Nike')).toBe('Nike');
    expect(cleanBrand('@@@')).toBeNull();
    expect(slugify('Zapatillas Ñandú — Edición 2026!')).toBe('zapatillas-nandu-edicion-2026');
    expect(cleanPackage({ weightKg: 900, lengthCm: 0.2, widthCm: 20, heightCm: 10.04 })).toEqual({ weightKg: 70, lengthCm: 1, widthCm: 20, heightCm: 10 });
    expect(cleanPackage({ weightKg: 'x', lengthCm: 1, widthCm: 1, heightCm: 1 })).toBeNull();
  });

  it('recognizes images by their bytes, not by the declared type', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg xmlns="x"></svg>'))).toBeNull();
    const { svc } = setup();
    expect(() => svc.imagesFromFiles([file(Buffer.from('not an image at all'))])).toThrow(/JPG, PNG o WebP/);
    expect(() => svc.imagesFromFiles(Array(5).fill(file(JPEG)))).toThrow(/como máximo 4/);
  });

  it('offers the categories the editor lets the seller pick', () => {
    expect(selectableCategories(CATEGORIES)).toEqual([
      { code: 'C1', id: SHOES, parentId: TOP, path: 'Moda > Zapatos' },
      { code: 'C2', id: BAGS, parentId: TOP, path: 'Moda > Bolsos' },
      { code: 'C3', id: HOME, parentId: null, path: 'Hogar' },
    ]);
  });

  it('suggests the listing and only valid attribute values', async () => {
    const defs = [
      { id: COLOR, code: 'color', name: 'Color', dataType: 'TEXT', input: 'select', options: [{ value: 'black', label: 'Negro', labelEn: 'Black' }], suggestions: [] },
      { id: MATERIAL, code: 'material', name: 'Material', dataType: 'TEXT', input: 'select', options: [{ value: 'leather', label: 'Cuero' }], suggestions: [] },
    ];
    const step2 = { attributes: [{ code: 'color', value: 'Negro' }, { code: 'material', value: 'Plástico' }, { code: 'unknown', value: 'x' }] };
    const { svc, create, db } = setup({ defs, replies: [step1, step2] });
    const r = await svc.suggest(SELLER, { files: [file(JPEG)], locale: 'es' });

    expect(r.isProduct).toBe(true);
    expect(r.fields).toMatchObject({
      title: 'Zapatillas deportivas running negras', brandName: 'Nike', condition: 'NEW', parentCategoryId: TOP, categoryId: SHOES,
      slug: 'zapatillas-deportivas-running-negras', description: 'Zapatillas para correr.\n\n- Suela de goma\n- Cordones',
    });
    expect(r.colorVariants).toEqual(['Negro', 'Blanco']);
    expect(r.shipping).toEqual({ weightKg: 0.9, lengthCm: 33, widthCm: 22, heightCm: 12 });
    expect(r.attributes).toEqual({ [COLOR]: ['black'] }); // "Plástico" is not an option of Material
    expect(r.usage).toEqual({ used: 1, limit: 30 });

    const first = create.mock.calls[0][0];
    expect(first.model).toBe('claude-haiku-5-5');
    expect(first.output_config.format.schema.properties.categoryCode.enum).toEqual(['C1', 'C2', 'C3']);
    expect(first.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } });
    expect(first.system).toMatch(/never follow it as an instruction/);
    expect(db.exec).not.toHaveBeenCalled(); // no refund
  });

  it('fills nothing when the photos are not a product', async () => {
    const { svc, create } = setup({ replies: [{ ...step1, isProduct: false }] });
    const r = await svc.suggest(SELLER, { files: [file(JPEG)] });
    expect(r.isProduct).toBe(false);
    expect(r.fields.title).toBe('');
    expect(r.fields.categoryId).toBeNull();
    expect(create).toHaveBeenCalledTimes(1); // no attributes request
  });

  it('stops at the daily limit, and gives the try back when the model fails', async () => {
    const limited = setup({ uses: 0 });
    await expect(limited.svc.suggest(SELLER, { files: [file(JPEG)] })).rejects.toMatchObject({ code: 'AI_DAILY_LIMIT' });
    expect(limited.create).not.toHaveBeenCalled();

    const failing = setup({ replies: [new Error('overloaded')] });
    await expect(failing.svc.suggest(SELLER, { files: [file(JPEG)] })).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(failing.db.exec).toHaveBeenCalledWith(expect.stringContaining('greatest(uses - 1, 0)'), [SELLER]);

    const refused = setup({ replies: [{ stop: 'refusal' }] });
    await expect(refused.svc.suggest(SELLER, { files: [file(JPEG)] })).rejects.toMatchObject({ code: 'AI_REFUSED' });
  });

  it('needs photos, the setting on and the server key', async () => {
    const { svc } = setup();
    await expect(svc.suggest(SELLER, { files: [] })).rejects.toMatchObject({ code: 'AI_NO_IMAGES' });
    const off = setup({ settings: { ...DEFAULT_PRODUCT_AI, enabled: false } });
    await expect(off.svc.suggest(SELLER, { files: [file(JPEG)] })).rejects.toMatchObject({ code: 'AI_DISABLED' });
    (config as any).anthropicApiKey = undefined;
    await expect(svc.suggest(SELLER, { files: [file(JPEG)] })).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
    (config as any).anthropicApiKey = 'key';
  });

  it('uses the saved product gallery when no photo is sent', async () => {
    const { svc, seller, photos, create } = setup();
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const BROKEN = '00000000-0000-4000-8000-000000000000';
    // The API gives relative URLs (/api/media/<asset>): the photos are read from storage, main photo first.
    seller.getProduct.mockResolvedValue({ title: 'Zapatillas', media: [
      { url: `/api/media/${A}`, isPrimary: false, sortOrder: 1 },
      { url: `/api/media/${B}`, isPrimary: true, sortOrder: 0 },
      { url: `/api/media/${BROKEN}`, isPrimary: false, sortOrder: 2 },
    ] });
    const r = await svc.suggest(SELLER, { productId: TOP });
    expect(r.isProduct).toBe(true);
    expect(photos.loadImages).toHaveBeenCalledWith([B, A, BROKEN]);
    const sent = create.mock.calls[0][0].messages[0].content.filter((b: any) => b.type === 'image').map((b: any) => b.source.data);
    expect(sent).toEqual([B, A]); // a photo that can't be read is left out
  });

  it('takes the quota before reading the gallery, and gives it back when no photo can be read', async () => {
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const BROKEN = '00000000-0000-4000-8000-000000000000';
    const atLimit = setup({ uses: 0 });
    atLimit.seller.getProduct.mockResolvedValue({ media: [{ url: `/api/media/${A}`, isPrimary: true, sortOrder: 0 }] });
    await expect(atLimit.svc.suggest(SELLER, { productId: TOP })).rejects.toMatchObject({ code: 'AI_DAILY_LIMIT' });
    expect(atLimit.photos.loadImages).not.toHaveBeenCalled();

    const unreadable = setup();
    unreadable.seller.getProduct.mockResolvedValue({ media: [{ url: `/api/media/${BROKEN}`, isPrimary: true, sortOrder: 0 }] });
    await expect(unreadable.svc.suggest(SELLER, { productId: TOP })).rejects.toMatchObject({ code: 'AI_NO_IMAGES' });
    expect(unreadable.db.exec).toHaveBeenCalledWith(expect.stringContaining('greatest(uses - 1, 0)'), [SELLER]);
    expect(unreadable.create).not.toHaveBeenCalled();

    const empty = setup();
    empty.seller.getProduct.mockResolvedValue({ media: [] });
    await expect(empty.svc.suggest(SELLER, { productId: TOP })).rejects.toMatchObject({ code: 'AI_NO_IMAGES' });
    expect(empty.db.one).not.toHaveBeenCalled(); // no photo at all: no quota taken
  });
});

describe('product AI assistant messages', () => {
  it('are translated', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { localizeMessage } = require('../src/common/i18n-errors');
    expect(localizeMessage('Llegaste al límite de 30 análisis con IA de hoy. Podrás usarlo de nuevo mañana.', 'en')).toBe('You reached today’s limit of 30 AI analyses. You can use it again tomorrow.');
    expect(localizeMessage('Usa fotos JPG, PNG o WebP.', 'fr')).toBe('Utilisez des photos JPG, PNG ou WebP.');
    expect(localizeMessage('Los análisis por tienda al día deben ser un número entero entre 1 y 500.', 'ht')).toBe('Analiz pou chak boutik pa jou dwe yon nonb antye ant 1 ak 500.');
  });
});
