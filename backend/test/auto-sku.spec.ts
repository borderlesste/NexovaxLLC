jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ownStem, skuCode, skuPrefix, skuSuffix, skuValue } from '../src/seller/auto-sku';
import { SellerService } from '../src/seller/seller.service';
import { ProductDto } from '../src/seller/seller.controller';

describe('automatic SKUs', () => {
  it('builds readable parts from the product name and the option values', () => {
    expect(skuPrefix('Zapatillas deportivas running')).toBe('ZAP');
    expect(skuPrefix('Ñandú de peluche')).toBe('NAN');
    expect(skuPrefix('3 en 1 cargador')).toBe('EN');
    expect(skuPrefix('!!!')).toBe('PRD');
    expect(skuCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    expect(skuValue('Negro')).toBe('NEG');
    expect(skuValue('Azul claro')).toBe('AZUC');
    expect(skuValue('40')).toBe('40');
    expect(skuValue('XL')).toBe('XL');
    expect(skuSuffix(['Negro', '40'])).toBe('NEG-40');
    expect(skuSuffix([])).toBe('');
    expect(ownStem('ZAP-7K2Q-NEG-40')).toBe('ZAP-7K2Q');
    expect(ownStem('ZAP-7K2Q')).toBe('ZAP-7K2Q');
    expect(ownStem('MI-SKU-PROPIO-1')).toBeNull();
  });

  const variant = (sku?: string) => ({ sku, optionValues: { Color: 'Negro' }, price: 10, stock: 1, weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1 });
  const product = (variants: any[]) => ({ title: 'Zapatillas', categoryId: 'x', description: 'Descripción larga', variants }) as any;
  const svc = Object.create(SellerService.prototype) as SellerService;

  it('lets the editor leave the SKU empty, but not the spreadsheet import', () => {
    expect(() => svc.validateProduct(product([variant(''), variant(undefined)]), { autoSku: true })).toThrow(/misma combinación/); // same options, not the SKU
    expect(() => svc.validateProduct(product([variant('')]), { autoSku: true })).not.toThrow();
    expect(() => svc.validateProduct(product([variant('')]))).toThrow(/necesita un SKU/);
    expect(() => svc.validateProduct(product([{ ...variant(''), price: 0 }]), { autoSku: true })).toThrow('El precio de Negro debe ser mayor que cero.');
  });

  it('accepts a blank SKU in the product form', () => {
    const dto = plainToInstance(ProductDto, { title: 'Zapatillas', categoryId: '11111111-1111-4111-8111-111111111111', description: 'Descripción larga', variants: [{ sku: '  ', price: 10, stock: 1 }] });
    const errors = validateSync(dto);
    expect(JSON.stringify(errors)).not.toMatch(/SKU/);
    expect(dto.variants[0].sku).toBeUndefined();
    const bad = validateSync(plainToInstance(ProductDto, { title: 'Zapatillas', categoryId: '11111111-1111-4111-8111-111111111111', description: 'Descripción larga', variants: [{ sku: 'a b', price: 10, stock: 1 }] }));
    expect(JSON.stringify(bad)).toMatch(/SKU/);
  });
});

describe('saving a product without SKUs', () => {
  function fixture(existingVariants: { id: string; sku: string; combination_key: string }[] = []) {
    const inserted: string[] = [];
    const updated: string[] = [];
    const stems: string[] = [];
    const db = {
      tx: (run: (c: unknown) => unknown) => run({}),
      one: jest.fn(async (sql: string, args: any[]) => {
        if (sql.includes('from public.sellers where')) return { status: 'ACTIVE' };
        if (sql.includes('select 1 from public.products where slug')) return null;
        if (sql.includes("like lower($2) || '-%'")) { stems.push(args[1]); return stems.length === 1 ? { taken: 1 } : null; } // first stem is used by another product
        if (sql.includes('lower(sku) = lower($2)')) return null; // no other variant of the store uses it
        if (sql.includes('from public.product_variants where product_id = $1 and combination_key')) return existingVariants.find((v) => v.combination_key === args[1]) ?? null;
        if (sql.includes('insert into public.product_variants')) { inserted.push(args[2]); return { id: `v${inserted.length}` }; }
        if (sql.includes('from public.products where id')) return { id: 'product', title: 'Zapatillas', description: 'Descripción larga', category_id: 'category', status: 'DRAFT' };
        return { id: 'row' };
      }),
      many: jest.fn(async (sql: string) => (sql.includes('select sku from public.product_variants where product_id') ? existingVariants.map((v) => ({ sku: v.sku })) : sql.includes('from public.inventory_locations') ? [{ id: 'main', priority: 10 }] : [])),
      exec: jest.fn(async (sql: string, args: any[]) => {
        if (sql.includes('update public.product_variants set sku')) updated.push(args[1]);
        return 1;
      }),
    };
    const settings = { currency: () => 'USD', get: () => true };
    const seller = new SellerService(db as any, settings as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any, {} as any, {} as any);
    jest.spyOn(seller, 'setPrice').mockResolvedValue(undefined);
    jest.spyOn(seller, 'setStock').mockResolvedValue(undefined);
    jest.spyOn(seller, 'getProduct').mockResolvedValue({} as any);
    return { seller, inserted, updated, stems };
  }
  const input = (variants: any[]) => ({
    title: 'Zapatillas running', categoryId: 'category', description: 'Descripción larga',
    options: [{ name: 'Color', values: [{ label: 'Negro' }, { label: 'Blanco' }] }],
    variants: variants.map((v) => ({ price: 10, stock: 1, weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1, ...v })),
  });

  it('gives a new product one free stem and a SKU per variant; a typed SKU is kept', async () => {
    const { seller, inserted, stems } = fixture();
    await seller.saveProduct({ id: 'owner' } as any, 'seller', input([
      { sku: '', optionValues: { Color: 'Negro' } },
      { sku: 'MI-SKU-1', optionValues: { Color: 'Blanco' } },
    ]) as any).catch(() => undefined);
    expect(stems).toHaveLength(2); // the first stem was taken by another product
    expect(inserted[0]).toBe(`${stems[1]}-NEG`);
    expect(inserted[0]).toMatch(/^ZAP-[A-Z0-9]{4}-NEG$/);
    expect(inserted[1]).toBe('MI-SKU-1');
  });

  it('keeps the SKU of a saved variant and reuses its stem for a new color', async () => {
    const { seller, inserted, updated, stems } = fixture([{ id: 'v-old', sku: 'ZAP-7K2Q-NEG', combination_key: 'color=negro' }]);
    await seller.saveProduct({ id: 'owner' } as any, 'seller', input([
      { sku: '', optionValues: { Color: 'Negro' } },
      { sku: '', optionValues: { Color: 'Blanco' } },
    ]) as any, 'product').catch(() => undefined);
    expect(updated[0]).toBe('ZAP-7K2Q-NEG');
    expect(inserted).toEqual(['ZAP-7K2Q-BLA']);
    expect(stems).toHaveLength(0);
  });
});

describe('automatic SKU messages', () => {
  it('are translated, and an exact sentence wins over the pattern', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { localizeMessage } = require('../src/common/i18n-errors');
    expect(localizeMessage('El precio de la variante debe ser mayor que cero.', 'en')).toBe('The variant’s price must be greater than zero.');
    expect(localizeMessage('No se pudo generar el SKU. Escribe uno manualmente.', 'pt')).toBe('Não foi possível gerar o SKU. Digite um manualmente.');
  });
});
