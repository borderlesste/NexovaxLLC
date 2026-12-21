import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { SellerCategoryCommissionsController } from '../src/admin/category-commissions.controller';
import { CatalogController } from '../src/catalog/catalog.controller';

const seller: any = { id: 'u1', roles: ['SELLER'], sellers: [{ id: 's1', isOwner: true, areas: [] }] };
const settings = (v: Record<string, unknown>) => ({ get: jest.fn(async (k: string) => v[k]), all: jest.fn(async () => v) }) as any;

describe('commission breakdown switch (Admin → Configuración → Comisiones)', () => {
  it('off: the store gets no category rates', async () => {
    const commissions: any = { activeRates: jest.fn(async () => [{ category: 'Ropa', rate: 0.08 }]) };
    const c = new SellerCategoryCommissionsController(commissions, settings({ 'features.seller_commission_breakdown': false }));
    await expect(c.rates(seller)).resolves.toEqual([]);
    expect(commissions.activeRates).not.toHaveBeenCalled();
  });

  it('on: the store sees the category rates', async () => {
    const commissions: any = { activeRates: jest.fn(async () => [{ category: 'Ropa', rate: 0.08 }]) };
    const c = new SellerCategoryCommissionsController(commissions, settings({ 'features.seller_commission_breakdown': true }));
    await expect(c.rates(seller)).resolves.toHaveLength(1);
  });
});

describe('store directory switch (Admin → Configuración → General → Opciones)', () => {
  const make = (on: boolean) => {
    const catalog: any = { sellers: jest.fn(async () => [{ slug: 'a' }]) };
    return { catalog, c: new CatalogController(catalog, settings({ 'features.store_directory': on }), {} as any, {} as any, {} as any) };
  };
  it('off: the public listing answers 404', async () => {
    const { c, catalog } = make(false);
    await expect(c.sellers()).rejects.toMatchObject({ status: 404 });
    expect(catalog.sellers).not.toHaveBeenCalled();
  });
  it('on: the listing is served', async () => {
    await expect(make(true).c.sellers('x')).resolves.toEqual([{ slug: 'a' }]);
  });
});
