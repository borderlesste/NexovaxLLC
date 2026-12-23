/**
 * Home page rotation: which products each visit sees. GET /home is cached, so it sends every rotating section a
 * `pool` larger than what it shows and this picks from it each time the page is rendered on the server. Without a
 * pool (rotation turned off in Admin → Configuración → Portada, or an older API) everything stays as sent.
 */
type Item = { id: string };
/** Longest hero strip (HERO_MAX_PRODUCTS in backend/src/catalog/hero.ts). */
const HERO_ITEMS = 12;
/** A section skips products already shown above it only if it keeps at least this many (same rule as the API). */
const MIN_FRESH = 4;

/** The first `pinned` items plus others at random up to `count`, in the pool's own order. */
export function drawItems<T>(pool: T[], count: number, pinned = 0, random: () => number = Math.random): T[] {
  const head = Math.min(pinned, count);
  const rest = pool.map((_, i) => i).slice(head);
  // Partial Fisher–Yates: only the places that will show are drawn.
  const places = Math.max(0, Math.min(count - head, rest.length));
  for (let i = 0; i < places; i++) {
    const j = i + Math.floor(random() * (rest.length - i));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [...pool.slice(0, head), ...rest.slice(0, places).sort((a, b) => a - b).map((i) => pool[i])];
}

/** A copy of the GET /home answer with this visit's products (the answer itself is shared by the cache). */
export function rotateHome<T extends Record<string, any> | null>(home: T, random: () => number = Math.random): T {
  const rotation = home?.rotation;
  if (!home || !rotation?.enabled) return home;
  const newest = Number(rotation.newest) || 0;
  const shown = new Set<string>();
  const unseen = <I extends Item>(items: I[]) => {
    if (!rotation.avoidRepeats) return items;
    const fresh = items.filter((p) => !shown.has(p.id));
    return fresh.length >= Math.min(MIN_FRESH, items.length) ? fresh : items;
  };
  const mark = <I extends Item>(items: I[]) => (items.forEach((p) => shown.add(p.id)), items);
  const draw = (x: any, limit: number, pinned = 0) => ({ ...x, items: drawItems(unseen(x.pool as Item[]), limit, pinned, random), pool: undefined });

  const sections = (home.sections ?? []).map((s: any) => {
    if (s.rows)
      return {
        ...s,
        rows: s.rows.map((r: any) => {
          const row = r.pool ? draw(r, s.limit) : r;
          mark(row.items);
          return row;
        }),
      };
    // Price tabs: only one shows at a time and they overlap («less than 10» is inside «less than 25»).
    if (s.ranges) return { ...s, ranges: s.ranges.map((r: any) => (r.pool ? draw(r, s.limit) : r)) };
    if (!s.items) return s;
    if (!s.pool) return mark(s.items), s;
    // Rankings and countdowns keep their order, so all of their places are pinned.
    const out = draw(s, s.limit, !s.rotates ? s.limit : s.key === 'new_arrivals' ? newest : 0);
    mark(out.items);
    return out;
  });
  const hero = home.hero?.pool ? { ...home.hero, items: drawItems(home.hero.pool as Item[], HERO_ITEMS, newest, random), pool: undefined } : home.hero;
  return { ...home, hero, sections };
}
