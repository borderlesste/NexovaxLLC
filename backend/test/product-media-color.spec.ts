jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}) }));
import { SellerService, ProductInput } from '../src/seller/seller.service';

/** A photo linked to a color keeps that color when the seller removes the size it was saved on. */
function fixture() {
  const product = { id: 'product', title: 'Zapatillas', description: 'Zapatillas para correr', status: 'DRAFT', category_id: 'category', tax_class: null, item_condition: null, size_guide: null };
  const execs: { sql: string; args: any[] }[] = [];
  const db = {
    tx: (run: (c: unknown) => unknown) => run({}),
    one: jest.fn(async (sql: string, args: any[]) => {
      if (sql.includes('select md5')) return { h: 'same' };
      if (sql.includes('from public.sellers where')) return { status: 'ACTIVE' };
      if (sql.includes('select 1 from public.products where slug') || sql.includes('lower(sku)')) return null;
      if (sql.includes('from public.products where') || sql.includes('from public.products p')) return product;
      if (sql.includes('insert into public.product_options')) return { id: `opt-${args[1]}` };
      if (sql.includes('insert into public.product_option_values')) return { id: `val-${args[1]}` };
      if (sql.includes('product_variants') && args?.[0] === 'red-40') return { id: 'red-40' };
      return { id: 'variant' };
    }),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('from public.inventory_locations')) return [{ id: 'main', priority: 10, label: 'Almacén principal', main: true }];
      if (sql.includes('not (id = any($2::uuid[]))')) return [{ id: 'red-39' }];
      return [];
    }),
    exec: jest.fn(async (sql: string, args: any[]) => { execs.push({ sql, args }); return 1; }),
  };
  const settings = { currency: () => 'USD', get: () => true };
  const seller = new SellerService(db as any, settings as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any, {} as any, {} as any);
  jest.spyOn(seller, 'setPrice').mockResolvedValue(undefined);
  jest.spyOn(seller, 'setStock').mockResolvedValue(undefined);
  return { seller, execs };
}

const input = (options: ProductInput['options'], optionValues: Record<string, string> = { Color: 'Rojo', Talla: '40' }): ProductInput => ({
  title: 'Zapatillas', categoryId: 'category', description: 'Zapatillas para correr', options,
  variants: [{ id: 'red-40', sku: 'ZR-RED-40', price: 59, stock: 3, weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1, optionValues }],
});

describe('photos follow their color when a size is removed', () => {
  it('moves photos of a removed variant to a kept variant of the same color', async () => {
    const { seller, execs } = fixture();
    await seller.saveProduct({ id: 'owner' } as any, 'seller', input([
      { name: 'Color', values: [{ label: 'Rojo', swatch: '#dc2626' }] },
      { name: 'Talla', values: [{ label: '40' }] },
    ]), 'product');
    const relink = execs.find((e) => e.sql.includes('update public.product_media pm set variant_id'));
    expect(relink).toBeDefined();
    const [productId, removed, colorOptions, kept] = relink!.args;
    expect(productId).toBe('product');
    expect(removed).toEqual(['red-39']);
    expect(colorOptions).toEqual(['opt-color']); // the size option never decides the photo
    expect(kept).toEqual(['red-40']);
    expect(relink!.sql).toContain('gone.option_id = any($3::uuid[])');
  });

  it('a color option without swatches is recognised by its name', async () => {
    const { seller, execs } = fixture();
    await seller.saveProduct({ id: 'owner' } as any, 'seller', input([{ name: 'Color', values: [{ label: 'Rojo' }] }, { name: 'Talla', values: [{ label: '40' }] }]), 'product');
    expect(execs.find((e) => e.sql.includes('update public.product_media pm'))!.args[2]).toEqual(['opt-color']);
  });

  it('without a color option the photo is unlinked, as before', async () => {
    const { seller, execs } = fixture();
    await seller.saveProduct({ id: 'owner' } as any, 'seller', input([{ name: 'Talla', values: [{ label: '40' }] }], { Talla: '40' }), 'product');
    expect(execs.find((e) => e.sql.includes('update public.product_media pm'))!.args[2]).toEqual([]);
  });
});
