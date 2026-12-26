jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { SellerService } from '../src/seller/seller.service';

/** «Publicar» on a product that is already live and needs no review used to return before queueing the new texts. */
describe('editing a live product queues its translation', () => {
  it.each(['SUBMIT', undefined])('action %s', async (action) => {
    const enqueue = jest.fn(async () => undefined);
    const db = {
      tx: (run: (c: unknown) => unknown) => run({}),
      one: jest.fn(async (sql: string) => {
        if (sql.includes('from public.sellers where')) return { status: 'ACTIVE' };
        if (sql.includes('select 1 from public.products where slug')) return null;
        if (sql.includes('lower(sku) = lower($2)')) return null;
        if (sql.includes('select status from public.products')) return { status: 'ACTIVE' };
        if (sql.includes('from public.products where id')) return { id: 'product', title: 'Jeans', description: 'Descripción larga', category_id: 'category', status: 'ACTIVE' };
        return { id: 'row', h: 'same' };
      }),
      many: jest.fn(async (sql: string) => (sql.includes('from public.inventory_locations') ? [{ id: 'main', priority: 10 }] : [])),
      exec: jest.fn(async () => 1),
    };
    const settings = { currency: () => 'USD', get: async () => false };
    const seller = new SellerService(db as any, settings as any, {} as any, {} as any, {} as any, { enqueue } as any, {} as any, {} as any);
    jest.spyOn(seller, 'setPrice').mockResolvedValue(undefined as any);
    jest.spyOn(seller, 'setStock').mockResolvedValue(undefined as any);
    jest.spyOn(seller, 'getProduct').mockResolvedValue({} as any);
    await seller.saveProduct({ id: 'owner' } as any, 'seller', {
      title: 'Jeans', categoryId: 'category', description: 'Descripción larga', sizeGuide: 'Size 7-8/M', action,
      variants: [{ sku: 'JEANS-1', price: 10, stock: 1, weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }],
    } as any, 'product');
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
