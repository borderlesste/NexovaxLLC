import { clampPage } from '../common/paging';

/** Filters of Admin → Finanzas → Facturación, the same in its two tabs. Days are `YYYY-MM-DD`, both included. */
export interface InvoiceSearch {
  q?: string;
  from?: string;
  to?: string;
  page?: string;
}

const day = (v: unknown) => {
  if (typeof v !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
};
const like = (v: string) => `%${v.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

/**
 * - `text`: LIKE pattern for store names (compare with nx_search_norm, so accents and case don't matter).
 * - `number`: LIKE pattern for document numbers, only when something with a digit was typed («v» is not a number).
 * - `exact`: that number as typed, to list «V-12» before «V-120». «#V-12» and the old «RD-1001» are understood too.
 */
export function invoiceFilters(q: InvoiceSearch) {
  const text = (typeof q.q === 'string' ? q.q : '').trim().slice(0, 100);
  const number = /\d/.test(text) ? text.toUpperCase().replace(/^#\s*/, '').replace(/^RD-/, 'NX-') : null;
  return { text: text ? like(text) : null, number: number && like(number), exact: number, from: day(q.from), to: day(q.to) };
}

/** SQL: `column` falls between the two days ($from, $to), cut at midnight of the accounting time zone. */
export const inDays = (column: string, from: string, to: string, tz: string) =>
  `(${from}::date is null or ${column} >= ${from}::date::timestamp at time zone ${tz}::text)
          and (${to}::date is null or ${column} < (${to}::date + 1)::timestamp at time zone ${tz}::text)`;

/** The page to serve: one past the end gives the last one instead of an empty list. */
export const pageWithin = (page: unknown, total: number, pageSize: number) => Math.min(clampPage(page), Math.max(1, Math.ceil(total / pageSize)));
