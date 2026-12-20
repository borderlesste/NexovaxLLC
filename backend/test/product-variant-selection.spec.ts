/**
 * Product page: a color click shows that color's photo and its own stock decides Buy / Add to cart.
 * Pure helpers from the web app (frontend/src/lib/variant-selection.ts).
 */
import { photoFor, photoOptionId, photoValue, pickVariant, type SelVariant } from '../../frontend/src/lib/variant-selection';

const COLOR = 'opt-color';
const SIZE = 'opt-size';
const options = [{ id: COLOR }, { id: SIZE }];
const v = (id: string, color: string, size: string, stock: number): SelVariant => ({ id, stock, optionValues: { [COLOR]: color, [SIZE]: size } });
// Red: 39 and 40 in stock. Blue: only 41 in stock. Black: sold out.
const variants = [
  v('red-39', 'red', '39', 3), v('red-40', 'red', '40', 2),
  v('blue-39', 'blue', '39', 0), v('blue-41', 'blue', '41', 5),
  v('black-39', 'black', '39', 0), v('black-40', 'black', '40', 0),
];
const photos = [
  { url: 'cover.jpg', variantId: null },
  { url: 'red.jpg', variantId: 'red-39' },
  { url: 'blue.jpg', variantId: 'blue-41' },
  { url: 'black.jpg', variantId: 'black-40' },
];
const buyable = (x: SelVariant) => x.stock > 0;

describe('pickVariant', () => {
  it('a color click keeps the size when that color has it in stock', () => {
    expect(pickVariant(variants, options, { [COLOR]: 'blue', [SIZE]: '41' }, COLOR, 'red', buyable)?.id).toBe('red-39');
    expect(pickVariant(variants, options, { [COLOR]: 'red', [SIZE]: '40' }, COLOR, 'red', buyable)?.id).toBe('red-40');
  });

  it('a color click moves to a size of that color with stock instead of an unavailable combination', () => {
    // Red 40 selected; blue has no 40 and blue 39 is sold out: blue 41 is the one to buy.
    expect(pickVariant(variants, options, { [COLOR]: 'red', [SIZE]: '39' }, COLOR, 'blue', buyable)?.id).toBe('blue-41');
    expect(pickVariant(variants, options, { [COLOR]: 'red', [SIZE]: '40' }, COLOR, 'blue', buyable)?.id).toBe('blue-41');
  });

  it('a sold-out color selects one of its variants (shown as sold out), keeping the size', () => {
    const picked = pickVariant(variants, options, { [COLOR]: 'red', [SIZE]: '40' }, COLOR, 'black', buyable);
    expect(picked?.id).toBe('black-40');
    expect(picked?.stock).toBe(0);
  });

  it('a size click keeps the selected color even when that size is sold out in it', () => {
    expect(pickVariant(variants, options, { [COLOR]: 'blue', [SIZE]: '41' }, SIZE, '39', buyable, 'keep')?.id).toBe('blue-39');
  });
});

describe('photoFor', () => {
  const photoOpt = photoOptionId(options, variants, photos, COLOR);
  const sel = (color: string, size: string) => ({ [COLOR]: color, [SIZE]: size });

  it("shows each color's own photo, also for sizes without a photo of their own", () => {
    expect(photoFor(photos, variants, sel('red', '39'), 'red-39', photoOpt)?.url).toBe('red.jpg');
    expect(photoFor(photos, variants, sel('red', '40'), 'red-40', photoOpt)?.url).toBe('red.jpg');
    expect(photoFor(photos, variants, sel('blue', '41'), 'blue-41', photoOpt)?.url).toBe('blue.jpg');
    expect(photoFor(photos, variants, sel('black', '39'), 'black-39', photoOpt)?.url).toBe('black.jpg');
  });

  it('switches photo when the color changes even if the combination does not exist', () => {
    expect(photoFor(photos, variants, sel('blue', '40'), undefined, photoOpt)?.url).toBe('blue.jpg');
  });

  it('a color without a photo shows the general photo, never another color', () => {
    const more = [...variants, v('green-39', 'green', '39', 4)];
    expect(photoFor(photos, more, sel('green', '39'), 'green-39', photoOpt)?.url).toBe('cover.jpg');
  });

  it('finds the photo option when the color option is not named as a color', () => {
    expect(photoOptionId(options, variants, photos, undefined)).toBe(COLOR);
    expect(photoFor(photos, variants, sel('red', '40'), 'red-40', photoOptionId(options, variants, photos, undefined))?.url).toBe('red.jpg');
  });
});

describe('moving through the photos selects the color each photo shows', () => {
  const photoOpt = photoOptionId(options, variants, photos, COLOR);
  // What the product page does on each arrow / thumbnail: the photo's color, then the same pick as a color click.
  const browse = (selected: Record<string, string>, url: string) => {
    const value = photoValue(photos.find((p) => p.url === url), variants, photoOpt);
    if (!photoOpt || !value || value === selected[photoOpt]) return { selected, variant: variants.find((x) => x.optionValues?.[COLOR] === selected[COLOR] && x.optionValues?.[SIZE] === selected[SIZE]) };
    const picked = pickVariant(variants, options, selected, photoOpt, value, buyable, 'buyable');
    const next = { ...selected, ...(picked?.optionValues ?? {}) };
    return { selected: next, variant: picked };
  };

  it('reaching the photo of a sold-out color selects it as sold out (buttons off)', () => {
    const r = browse({ [COLOR]: 'red', [SIZE]: '40' }, 'black.jpg');
    expect(r.selected[COLOR]).toBe('black');
    expect(r.variant?.stock).toBe(0);
  });

  it('going back to the photo of an available color selects a variant with stock (buttons on)', () => {
    const r = browse({ [COLOR]: 'black', [SIZE]: '40' }, 'blue.jpg');
    expect(r.selected[COLOR]).toBe('blue');
    expect(buyable(r.variant!)).toBe(true);
  });

  it('a photo without a color keeps the last color chosen', () => {
    expect(photoValue(photos[0], variants, photoOpt)).toBeUndefined();
    const r = browse({ [COLOR]: 'black', [SIZE]: '40' }, 'cover.jpg');
    expect(r.selected[COLOR]).toBe('black');
    expect(r.variant?.stock).toBe(0);
  });

  it('a photo linked to a variant that is gone counts as a photo without a color', () => {
    expect(photoValue({ url: 'x.jpg', variantId: 'deleted' }, variants, photoOpt)).toBeUndefined();
  });
});
