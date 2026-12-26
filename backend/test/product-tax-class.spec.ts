jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}) }));
import { AdminService } from '../src/admin/admin.service';
import { ProductInput, SellerService } from '../src/seller/seller.service';
import type { TaxClass } from '../src/tax/tax-calc';

/**
 * A tax class picked by the seller is never on sale without staff approval, even with mandatory moderation off and
 * whatever the order of the steps. The product row is kept in memory; the services are the real ones.
 */
const baseline: ProductInput = {
  title: 'Traje', categoryId: 'category', description: 'Traje formal de dos piezas',
  variants: [{ id: 'variant', sku: 'TRAJE', price: 10, stock: 0, weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }],
};

function store(row: { status: string; tax_class?: TaxClass | null; tax_class_pending?: boolean; published_at?: Date | null }) {
  const product = { id: 'product', title: baseline.title, description: baseline.description, category_id: 'category', item_condition: null, size_guide: null,
    tax_class: null as TaxClass | null, tax_class_pending: false, published_at: null as Date | null, ...row };
  const history: string[] = [];
  const db = {
    tx: (run: (c: unknown) => unknown) => run({}),
    one: jest.fn(async (sql: string) => {
      if (sql.includes('select md5')) return { h: 'same' };
      if (sql.includes('product_status_history')) return { from_status: 'ACTIVE' };
      if (sql.includes('from public.sellers where')) return { status: 'ACTIVE' };
      if (sql.includes('select 1 from public.products where slug') || sql.includes('lower(sku)')) return null;
      if (sql.includes('from public.products where') || sql.includes('from public.products p')) return { ...product, seller_status: 'ACTIVE' };
      return { id: 'variant' };
    }),
    many: jest.fn(async (sql: string) => (sql.includes('from public.inventory_locations') ? [{ id: 'main', priority: 10 }] : [])),
    exec: jest.fn(async (sql: string, args: any[]) => {
      if (sql.includes('update public.products set title')) [product.tax_class, , , product.tax_class_pending] = args.slice(7);
      if (sql.includes('set tax_class_pending = false')) product.tax_class_pending = false;
      if (sql.includes('update public.products set status')) {
        product.status = args[1];
        if (args[1] === 'ACTIVE') product.published_at ??= new Date();
        history.push(args[1]);
      }
      return 1;
    }),
  };
  const settings = { currency: () => 'USD', get: () => false };
  const seller = new SellerService(db as any, settings as any, {} as any, {} as any, {} as any, { enqueue: async () => undefined } as any, {} as any, {} as any);
  jest.spyOn(seller, 'setPrice').mockResolvedValue(undefined);
  jest.spyOn(seller, 'setStock').mockResolvedValue(undefined);
  const admin: AdminService = Object.assign(Object.create(AdminService.prototype), { db, sellers: seller, mail: { fire: () => undefined } });
  const save = (update: Partial<ProductInput>) => seller.saveProduct({ id: 'owner' } as any, 'seller', { ...baseline, ...update }, 'product');
  const act = (action: 'PAUSE' | 'RESUME') => seller.setProductStatus({ id: 'owner' } as any, 'seller', 'product', action);
  return { product, history, save, act, admin, db };
}

describe('tax class picked by the seller', () => {
  it('publishes at once a product that keeps the class of its category', async () => {
    const { product, save } = store({ status: 'DRAFT' });
    await save({ action: 'SAVE_DRAFT', taxClass: null });
    await save({ action: 'SUBMIT', taxClass: null });
    expect(product).toMatchObject({ status: 'ACTIVE', tax_class_pending: false });
  });

  it.each(['STANDARD', 'CLOTHING', 'REDUCED', 'EXEMPT'] as const)('reviews %s even when it was saved in a draft before', async (taxClass) => {
    const { product, save, admin } = store({ status: 'DRAFT' });
    await save({ action: 'SAVE_DRAFT', taxClass });
    expect(product).toMatchObject({ status: 'DRAFT', tax_class_pending: true });
    await save({ action: 'SUBMIT', taxClass });
    expect(product.status).toBe('PENDING_REVIEW');
    await admin.moderate({ id: 'admin' } as any, 'product', 'APPROVE');
    expect(product).toMatchObject({ status: 'ACTIVE', tax_class: taxClass, tax_class_pending: false });
  });

  it('a rejected class is reviewed again when it is sent again', async () => {
    const { product, save, admin } = store({ status: 'DRAFT' });
    await save({ action: 'SUBMIT', taxClass: 'EXEMPT' });
    await admin.moderate({ id: 'admin' } as any, 'product', 'REJECT', 'No es exento');
    await save({ action: 'SUBMIT', taxClass: 'EXEMPT' });
    expect(product).toMatchObject({ status: 'PENDING_REVIEW', tax_class_pending: true });
    // Back to the category's class before any approval: nothing left to review.
    product.status = 'REJECTED';
    await save({ action: 'SUBMIT', taxClass: null });
    expect(product).toMatchObject({ status: 'ACTIVE', tax_class_pending: false });
  });

  it('a change in a paused product is reviewed when it is resumed', async () => {
    const { product, save, act, db } = store({ status: 'PAUSED', published_at: new Date() });
    await save({ action: 'SAVE_DRAFT', taxClass: 'EXEMPT' });
    expect(product.status).toBe('PAUSED');
    await act('RESUME');
    expect(product.status).toBe('PENDING_REVIEW');
    expect(db.exec).toHaveBeenCalledWith(expect.stringContaining('insert into public.product_moderation_reviews'), ['product', 'owner'], expect.anything());
  });

  it('a live product goes to review on a change, also back to the category class, and never by an unrelated edit', async () => {
    const live = store({ status: 'ACTIVE', tax_class: 'EXEMPT', published_at: new Date() });
    await live.save({ action: 'SUBMIT', taxClass: 'EXEMPT', title: 'Traje azul' });
    await live.save({ action: 'SUBMIT' });
    expect(live.product.status).toBe('ACTIVE');
    await live.save({ action: 'SAVE_DRAFT', taxClass: null });
    expect(live.product).toMatchObject({ status: 'PENDING_REVIEW', tax_class: null, tax_class_pending: true });
  });

  it('lifting a suspension does not publish an unreviewed class', async () => {
    const pending = store({ status: 'SUSPENDED', tax_class: 'EXEMPT', tax_class_pending: true, published_at: new Date() });
    expect(await pending.admin.setProductSuspension({ id: 'admin' } as any, 'product', 'REACTIVATE')).toEqual({ ok: true, status: 'PENDING_REVIEW' });
    const approved = store({ status: 'SUSPENDED', tax_class: 'EXEMPT', published_at: new Date() });
    expect(await approved.admin.setProductSuspension({ id: 'admin' } as any, 'product', 'REACTIVATE')).toEqual({ ok: true, status: 'ACTIVE' });
  });
});
