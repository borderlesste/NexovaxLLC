'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { pageOf } from '@/lib/pager';
import { Pagination } from './misc';

export type Pager = { page: number; pages: number; pageSize: number; total: number; resetKey: string; setPage: (page: number) => void };

/** Page state of a list already in memory. It goes back to page 1 when resetKey changes (period, filters). */
export function usePager<T>(items: readonly T[], pageSize: number, resetKey = '') {
  const [state, setState] = useState({ page: 1, resetKey });
  // Forget the old page, or going back to the first tab or search would land in the middle of the list.
  if (state.resetKey !== resetKey) setState({ page: 1, resetKey });
  const view = pageOf(items, state.resetKey === resetKey ? state.page : 1, pageSize);
  return { ...view, resetKey, setPage: (page: number) => setState({ page, resetKey }) };
}

type PageResult = { total: number; page?: number; pageSize?: number };

/**
 * A list the API sends page by page. `key` is the query key without the page (name, tab, filters): when it
 * changes the list starts over on page 1. While paging, the page on screen stays until the next one arrives.
 * `pageSize` is only for answers that don't say their own.
 */
export function usePagedQuery<D extends PageResult = any>(key: readonly unknown[], fetchPage: (page: number) => Promise<D>, { pageSize = 20, refetchInterval }: { pageSize?: number; refetchInterval?: number } = {}) {
  const resetKey = JSON.stringify(key);
  const [at, setAt] = useState({ page: 1, resetKey });
  if (at.resetKey !== resetKey) setAt({ page: 1, resetKey });
  const page = at.resetKey === resetKey ? at.page : 1;
  const q = useQuery<D>({
    queryKey: [...key, page],
    queryFn: () => fetchPage(page),
    refetchInterval,
    placeholderData: (prev, prevQuery) => (prevQuery && JSON.stringify(prevQuery.queryKey.slice(0, -1)) === resetKey ? prev : undefined),
  });
  const total = q.data?.total ?? 0;
  const size = q.data?.pageSize ?? pageSize;
  return { q, pager: { page: q.data?.page ?? page, pages: Math.max(1, Math.ceil(total / size)), pageSize: size, total, resetKey, setPage: (p: number) => setAt({ page: p, resetKey }) } };
}

/**
 * Rows of one page plus its pager, for lists inside a card. The area keeps the height of the tallest page
 * already seen, so the buttons don't move while paging; it starts over when the list, page size or width change.
 * A list that fits in one page shows no pager, unless `always`. In a `flex flex-col` card the pager sits at the bottom.
 */
export function PagedArea({ pager, label, always, className, children }: { pager: Pager; label: string; always?: boolean; className?: string; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const key = `${pager.resetKey}|${pager.pageSize}|${pager.total}`;
  const [held, setHeld] = useState({ key, height: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      setHeld((h) => (h.height ? { ...h, height: 0 } : h));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const paged = pager.pages > 1;
  const go = (page: number) => {
    setHeld({ key, height: box.current?.offsetHeight ?? 0 });
    pager.setPage(page);
  };
  return (
    <>
      <div ref={box} className={className} style={paged && held.key === key && held.height ? { minHeight: held.height } : undefined}>{children}</div>
      {(always || paged) && (
        <div className="@container mt-auto border-t border-line print:hidden" data-pager={label}>
          <Pagination compact always={always} page={pager.page} pageSize={pager.pageSize} total={pager.total} onPage={go} label={label} />
        </div>
      )}
    </>
  );
}

/** A list already in memory, shown one page at a time: the children receive the rows of the page. */
export function PagedList<T>({ items, pageSize, resetKey, label, always, className, children }: { items: readonly T[]; pageSize: number; resetKey?: string; label: string; always?: boolean; className?: string; children: (rows: T[]) => React.ReactNode }) {
  const pager = usePager(items, pageSize, resetKey);
  return <PagedArea pager={pager} label={label} always={always} className={className}>{children(pager.rows)}</PagedArea>;
}
