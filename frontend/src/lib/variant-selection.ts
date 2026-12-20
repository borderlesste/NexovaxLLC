/**
 * Variant choice on the product page: which variant a click selects, which photo shows it,
 * and whether an option value can still be bought. Pure functions so they can be tested alone.
 */
export type SelVariant = { id: string; stock: number; optionValues?: Record<string, string> | null };
export type SelOption = { id: string };
export type SelPhoto = { url: string; variantId?: string | null };
export type Selection = Record<string, string>;

const valueOf = (v: SelVariant, optionId: string) => v.optionValues?.[optionId];

/**
 * The variant to select after the shopper picks `valueId` for `optionId`.
 * - `buyable` (a color click): a buyable variant of that value first, keeping as many of the other
 *   choices as possible, so clicking a color never lands on "combination unavailable" while that
 *   color has stock. A color with nothing to buy selects its closest variant, shown as sold out.
 * - `keep` (a size click): the variant that keeps the other choices (the color) first, buyable or not.
 * Ties keep the seller's variant order.
 */
export function pickVariant(
  variants: SelVariant[], options: SelOption[], selected: Selection,
  optionId: string, valueId: string, buyable: (v: SelVariant) => boolean, mode: 'buyable' | 'keep' = 'buyable',
): SelVariant | undefined {
  const candidates = variants.filter((v) => valueOf(v, optionId) === valueId);
  const kept = (v: SelVariant) => options.filter((o) => o.id !== optionId && selected[o.id] && valueOf(v, o.id) === selected[o.id]).length;
  const canBuy = (v: SelVariant) => Number(buyable(v));
  return [...candidates].sort((a, b) => mode === 'buyable'
    ? (canBuy(b) - canBuy(a)) || (kept(b) - kept(a))
    : (kept(b) - kept(a)) || (canBuy(b) - canBuy(a)))[0];
}

/**
 * The option whose value decides the photo: the color option when there is one, else the option
 * whose values tell the linked photos apart (e.g. a "Modelo" option the seller linked photos to).
 */
export function photoOptionId(options: SelOption[], variants: SelVariant[], photos: SelPhoto[], colorOptionId?: string): string | undefined {
  if (colorOptionId) return colorOptionId;
  const linked = photos.map((p) => variants.find((v) => v.id === p.variantId)).filter((v): v is SelVariant => !!v);
  let best: string | undefined;
  let bestCount = 1;
  for (const o of options) {
    const count = new Set(linked.map((v) => valueOf(v, o.id)).filter(Boolean)).size;
    if (count > bestCount) { best = o.id; bestCount = count; }
  }
  return best;
}

/**
 * The photo to show for the current selection: the photo linked to the selected variant, else a photo
 * linked to any variant of the selected color (sizes share their color's photo), else a general photo
 * (not linked to a variant), else the cover. A color's own photo always wins over another color's.
 */
export function photoFor<P extends SelPhoto>(photos: P[], variants: SelVariant[], selected: Selection, variantId: string | undefined, photoOption: string | undefined): P | undefined {
  const exact = variantId ? photos.find((p) => p.variantId === variantId) : undefined;
  if (exact) return exact;
  if (photoOption && selected[photoOption]) {
    const sameValue = new Set(variants.filter((v) => valueOf(v, photoOption) === selected[photoOption]).map((v) => v.id));
    const shared = photos.find((p) => p.variantId && sameValue.has(p.variantId));
    if (shared) return shared;
  }
  return photos.find((p) => !p.variantId) ?? photos[0];
}

/**
 * The option value a photo shows: the value of `photoOption` on the variant the photo is linked to.
 * Undefined for a general photo (not linked to a variant) or when the product has no photo option;
 * the product page then keeps the shopper's last choice.
 */
export function photoValue(photo: SelPhoto | undefined, variants: SelVariant[], photoOption: string | undefined): string | undefined {
  if (!photo?.variantId || !photoOption) return undefined;
  return valueOf(variants.find((v) => v.id === photo.variantId) ?? { id: '', stock: 0 }, photoOption);
}
