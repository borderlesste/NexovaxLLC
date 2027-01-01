/**
 * Bounded pagination. OFFSET makes PostgreSQL walk every skipped row, so a request like
 * `?page=1000000` would be an expensive query anyone can repeat: pages are capped
 * (MAX_PAGE) and non-numeric input falls back to the first page instead of a 500.
 */
export const MAX_PAGE = 200;
/** Staff lists are behind a role check and show few rows per page, so they can go further. */
export const STAFF_MAX_PAGE = 5000;

const int = (v: unknown) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : NaN;
};

export function clampPage(v: unknown, max = MAX_PAGE): number {
  const n = int(v);
  return Number.isNaN(n) ? 1 : Math.min(Math.max(n, 1), max);
}

export function clampPageSize(v: unknown, fallback: number, max: number): number {
  const n = int(v);
  return Number.isNaN(n) ? fallback : Math.min(Math.max(n, 1), max);
}

/** The page to serve: one past the end gives the last one instead of an empty list. */
export const pageWithin = (page: unknown, total: number, pageSize: number) => Math.min(clampPage(page, STAFF_MAX_PAGE), Math.max(1, Math.ceil(total / pageSize)));

/**
 * Reads one page of a query whose rows carry the full count (`count(*) over()`). A page past the end brings no
 * rows, so no count either, and the screen would say that the list is empty: it happens every time somebody
 * approves or suspends the only row of the last page. The last page that exists is served instead.
 */
export async function readPage<T>(page: unknown, pageSize: number, read: (offset: number) => Promise<T[]>, o: { max?: number; count?: (row: T) => unknown } = {}) {
  const count = o.count ?? ((r: any) => r.total);
  const totalOf = (rows: T[]) => (rows[0] ? Number(count(rows[0])) || 0 : 0);
  const asked = clampPage(page, o.max ?? STAFF_MAX_PAGE);
  const rows = await read((asked - 1) * pageSize);
  if (rows.length || asked === 1) return { rows, page: asked, pageSize, total: totalOf(rows) };
  const first = await read(0);
  const last = pageWithin(asked, totalOf(first), pageSize);
  if (last === 1) return { rows: first, page: 1, pageSize, total: totalOf(first) };
  const rest = await read((last - 1) * pageSize);
  return { rows: rest, page: last, pageSize, total: totalOf(first) };
}

/** LIKE pattern for what a person typed: `%`, `_` and `\` are searched as such, not as wildcards. */
export const likeText = (v: string) => `%${v.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
