/** Daily notice to stores about products sold in several colors whose photos have no color. */
import { photoNoticeKey, photoNoticeProducts, type PhotoNoticeRow } from '../src/analytics/alerts.service';
import { normalizeProductAi, invalidProductAi } from '../src/catalog/product-ai-settings';

const row = (id: string, options: PhotoNoticeRow['options'], media_ids = ['m1']): PhotoNoticeRow => ({ id, seller_id: 's1', title: id, media_ids, options });

describe('photoNoticeProducts', () => {
  it('names products with two or more colors and photos without a color', () => {
    const rows = [
      row('two-colors', [{ name: 'Color', display_type: 'SWATCH', values: 2 }, { name: 'Talla', display_type: null, values: 3 }]),
      row('one-color', [{ name: 'Color', display_type: 'SWATCH', values: 1 }, { name: 'Talla', display_type: null, values: 3 }]),
      row('sizes-only', [{ name: 'Talla', display_type: null, values: 3 }]),
      row('swatches-unnamed', [{ name: 'Acabado', display_type: 'SWATCH', values: 3 }]),
      row('all-linked', [{ name: 'Colores', display_type: null, values: 2 }], []),
    ];
    expect(photoNoticeProducts(rows).map((r) => r.id)).toEqual(['two-colors', 'swatches-unnamed']);
  });
});

describe('photoNoticeKey', () => {
  it('is the same for the same products and photos in any order, and changes when they change', () => {
    const a = row('p1', [], ['m2', 'm1']);
    const b = row('p2', [], ['m3']);
    expect(photoNoticeKey('s1', [a, b])).toBe(photoNoticeKey('s1', [b, row('p1', [], ['m1', 'm2'])]));
    expect(photoNoticeKey('s1', [a, b])).not.toBe(photoNoticeKey('s1', [a]));
    expect(photoNoticeKey('s1', [a])).not.toBe(photoNoticeKey('s2', [a]));
  });
});

describe('photo notice settings', () => {
  it('defaults to on with 2 hours of grace and validates the admin input', () => {
    expect(normalizeProductAi({})).toMatchObject({ photoNoticeEnabled: true, photoNoticeGraceHours: 2 });
    expect(normalizeProductAi({ photoNoticeEnabled: false, photoNoticeGraceHours: 0 })).toMatchObject({ photoNoticeEnabled: false, photoNoticeGraceHours: 0 });
    expect(invalidProductAi({ photoNoticeGraceHours: 500 })).toMatch(/Fotos sin color/);
    expect(invalidProductAi({ photoNoticeEnabled: 'yes' })).not.toBeNull();
    expect(invalidProductAi({ photoNoticeEnabled: true, photoNoticeGraceHours: 24 })).toBeNull();
  });
});
