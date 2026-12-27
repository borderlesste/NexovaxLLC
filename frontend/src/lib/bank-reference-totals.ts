export type CountableReference = { amount: string; currency: string; environment: string | null; countedAmount?: string };

/** What a row adds to the totals: the API says so (tests and payouts not paid or undone add nothing). */
export const countedAmount = (r: CountableReference) => Number(r.countedAmount ?? (r.environment === 'TEST' ? 0 : r.amount));

/** Sums per currency, in the order they appear; currencies that add nothing are left out. */
export function referenceTotals(rows: CountableReference[]): [currency: string, total: number][] {
  const by = new Map<string, number>();
  for (const r of rows) {
    const v = countedAmount(r);
    if (v) by.set(r.currency, (by.get(r.currency) ?? 0) + v);
  }
  return [...by];
}
