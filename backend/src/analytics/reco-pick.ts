/**
 * Weighted random sample without replacement (Efraimidis–Spirakis): each item gets the key u^(1/w)
 * and the `count` largest keys win, so a higher score is more likely but never certain. The picked
 * items keep the pool's order (best first). Items with no weight only fill places nothing else can.
 */
export function pickWeighted<T>(pool: T[], count: number, weight: (item: T) => number, random: () => number = Math.random): T[] {
  if (pool.length <= count) return pool.slice();
  const keyed = pool.map((item, i) => {
    const w = weight(item);
    const key = Number.isFinite(w) && w > 0 ? Math.log(Math.max(random(), Number.MIN_VALUE)) / w : -Infinity;
    return { i, key };
  });
  keyed.sort((a, b) => b.key - a.key || a.i - b.i);
  return keyed.slice(0, count).sort((a, b) => a.i - b.i).map((k) => pool[k.i]);
}
