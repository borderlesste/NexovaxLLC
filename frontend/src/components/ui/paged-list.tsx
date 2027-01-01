'use client';
import { useEffect, useRef, useState } from 'react';
import { pageOf } from '@/lib/pager';
import { Pagination } from './misc';

/** Page state of a list already in memory. It goes back to page 1 when resetKey changes (period, filters). */
export function usePager<T>(items: readonly T[], pageSize: number, resetKey = '') {
  const [state, setState] = useState({ page: 1, resetKey });
  const view = pageOf(items, state.resetKey === resetKey ? state.page : 1, pageSize);
  return { ...view, resetKey, setPage: (page: number) => setState({ page, resetKey }) };
}

/**
 * Rows of one page plus its pager, for lists inside a card. The area keeps the height of the tallest page
 * already seen, so the buttons don't move while paging; it starts over when the list, page size or width change.
 * A list that fits in one page shows no pager, unless `always`. In a `flex flex-col` card the pager sits at the bottom.
 */
export function PagedArea({ pager, label, always, className, children }: { pager: Omit<ReturnType<typeof usePager>, 'rows'>; label: string; always?: boolean; className?: string; children: React.ReactNode }) {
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
