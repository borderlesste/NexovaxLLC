/**
 * Keeps what an admin is still editing when the server data behind a form is loaded again (another card was
 * saved, the window got focus…). Without this, any refetch replaced the whole form and dropped unsaved edits.
 */
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** One part of a form: keeps `current` if it was edited since `base`; otherwise takes the fresh value. */
export const keepEdited = <T,>(base: T, current: T, next: T): T => (same(current, base) ? next : current);

/**
 * `base`: server values the form started from; `current`: what is on screen; `next`: fresh server values.
 * A field nobody touched takes the fresh value; an edited one stays as typed.
 */
export function mergeEdits<T extends Record<string, any>>(base: Partial<T>, current: T, next: T): T {
  const out: Record<string, any> = { ...next };
  for (const k of Object.keys(current)) out[k] = keepEdited(base[k], current[k], next[k]);
  return out as T;
}

/** The same for a table: row by row (matched by `key`), field by field. Rows the server no longer has go away. */
export function mergeRowEdits<R extends Record<string, any>>(key: keyof R & string, base: R[], current: R[], next: R[]): R[] {
  const by = (rows: R[]) => new Map(rows.map((r) => [r[key], r]));
  const b = by(base);
  const c = by(current);
  return next.map((n) => {
    const cur = c.get(n[key]);
    const from = b.get(n[key]);
    return cur && from ? mergeEdits(from, cur, n) : n;
  });
}

/** Replaces one row (after saving it: what was sent is the new starting point of that row). */
export const withRow = <R extends Record<string, any>>(key: keyof R & string, rows: R[], row: R): R[] =>
  rows.map((r) => (r[key] === row[key] ? row : r));

/** Same form values, with numbers and what was typed for them ("50.00" and 50) counted as equal. */
export function sameValues(a: unknown, b: unknown) {
  const plain = (_: string, v: unknown) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);
  return JSON.stringify(a, plain) === JSON.stringify(b, plain);
}
