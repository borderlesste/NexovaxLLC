import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { CategoryCommissionsService, categoryCommissionGroupCode } from '../src/admin/category-commissions.service';

const past = new Date(Date.now() - 86_400_000).toISOString();
const cats = [
  { id: 'root', parent_id: null, name: 'Ropa', status: 'ACTIVE', depth: 1, path: 'Ropa' },
  { id: 'men', parent_id: 'root', name: 'Hombre', status: 'ACTIVE', depth: 2, path: 'Ropa › Hombre' },
  { id: 'women', parent_id: 'root', name: 'Mujer', status: 'ACTIVE', depth: 2, path: 'Ropa › Mujer' },
  { id: 'toys', parent_id: null, name: 'Juguetes', status: 'ACTIVE', depth: 1, path: 'Juguetes' },
];
const rule = (category_id: string, rate: string, include_desc = true) => ({ category_id, include_desc, id: `v-${category_id}`, rate, status: 'ACTIVE', effective_from: past, effective_to: null, notes: null, by: 'Ana' });

function svc(rules: any[]) {
  const db: any = {
    one: jest.fn(async () => ({ rate: '0.1000' })),
    many: jest.fn(async (sql: string) => (sql.includes('with recursive tree') ? cats : rules)),
  };
  return new CategoryCommissionsService(db);
}

describe('commission by category', () => {
  it('a category rate covers its subcategories; the closest own rate wins; the rest pay the global rate', async () => {
    const d = await svc([rule('root', '0.0800'), rule('women', '0.0500')]).list();
    const by = Object.fromEntries(d.categories.map((c) => [c.id, [c.effectiveRate, c.rateFrom]]));
    expect(by).toEqual({ root: [0.08, 'CATEGORY'], men: [0.08, 'PARENT'], women: [0.05, 'CATEGORY'], toys: [0.1, 'GLOBAL'] });
    expect(d.rules.map((r) => r.categoryId)).toEqual(['root', 'women']);
  });

  it('without «incluir subcategorías» the children keep the global rate', async () => {
    const d = await svc([rule('root', '0.0800', false)]).list();
    expect(d.categories.find((c) => c.id === 'men')).toMatchObject({ effectiveRate: 0.1, rateFrom: 'GLOBAL' });
  });

  it('builds a valid rule group code', () => {
    expect(categoryCommissionGroupCode('0a1b-2c3d')).toMatch(/^[A-Z0-9]+([._-][A-Z0-9]+)*$/);
  });
});
