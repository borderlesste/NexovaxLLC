/** One page of a list that is already in memory. The page is clamped, so a list that got shorter never shows an empty page. */
export function pageOf<T>(items: readonly T[], page: number, pageSize: number) {
  const size = Math.max(1, Math.floor(Number(pageSize)) || 1);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
  return { page: current, pages, pageSize: size, total: items.length, rows: items.slice((current - 1) * size, current * size) };
}
