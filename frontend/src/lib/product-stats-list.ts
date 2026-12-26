/** Search and order of «Por producto» (Vendedor → Estadísticas); the whole list is already in the browser. */
export type StatsSortKey = 'title' | 'views' | 'visitors' | 'avgDwellSeconds' | 'addToCart' | 'favorites' | 'units' | 'conversion' | 'stock';
export interface StatsSort { key: StatsSortKey; desc: boolean }
/** Order the API sends. */
export const DEFAULT_STATS_SORT: StatsSort = { key: 'views', desc: true };

/** First click on a column: names A–Z, stock from the lowest (what ran out), the rest from the highest. A second click reverses it. */
export function nextStatsSort(cur: StatsSort, key: StatsSortKey): StatsSort {
  return cur.key === key ? { key, desc: !cur.desc } : { key, desc: key !== 'title' && key !== 'stock' };
}

const plain = (v: unknown) => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word must be in the name, in any order, without minding accents or capitals. Ties keep the API's order; «—» goes last both ways. */
export function productStatsList<T extends Record<string, any>>(items: readonly T[], search: string, sort: StatsSort): T[] {
  const words = plain(search).split(/\s+/).filter(Boolean);
  const found = items.filter((p) => { const name = plain(p.title); return words.every((w) => name.includes(w)); });
  const dir = sort.desc ? -1 : 1;
  return found.sort((a, b) => {
    if (sort.key === 'title') return dir * plain(a.title).localeCompare(plain(b.title), undefined, { numeric: true });
    const x = a[sort.key], y = b[sort.key];
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
    // Same units sold: the one that brought more money counts more.
    return dir * (Number(x) - Number(y) || (sort.key === 'units' ? Number(a.revenue) - Number(b.revenue) : 0));
  });
}
