'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { t } from '@/lib/i18n';
import { fmtDay } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';

export type InvoiceTab = 'comisiones' | 'pedidos';
type Filters = { tab: InvoiceTab; q: string; from: string; to: string; test: boolean; page: number };
export type InvoiceSearchState = ReturnType<typeof useInvoiceSearch>;

const toParams = (f: Filters) => {
  const p = new URLSearchParams();
  if (f.tab === 'pedidos') p.set('tab', f.tab);
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.test) p.set('test', '1');
  if (f.page > 1) p.set('page', String(f.page));
  return p;
};

/**
 * Filters of Admin → Finanzas → Facturación. Both tabs share them, and they live in the address, so reloading or
 * coming back from an invoice shows the same list.
 */
export function useInvoiceSearch() {
  const sp = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => ({
    tab: sp.get('tab') === 'pedidos' ? 'pedidos' : 'comisiones', q: sp.get('q') ?? '', from: sp.get('from') ?? '', to: sp.get('to') ?? '',
    test: sp.get('test') === '1', page: Math.max(1, Math.trunc(Number(sp.get('page'))) || 1),
  }));
  // What the lists ask for: the same filters, once the person stops typing.
  const [applied, setApplied] = useState(filters);
  useEffect(() => { const h = setTimeout(() => setApplied(filters), 300); return () => clearTimeout(h); }, [filters]);
  const address = toParams(applied).toString();
  useEffect(() => { window.history.replaceState(null, '', address ? `?${address}` : window.location.pathname); }, [address]);
  /** Any other filter starts on its first page, at once for the tabs, the pages and the dates. */
  const set = (change: Partial<Filters>) => {
    const next = { ...filters, page: 1, ...change };
    setFilters(next);
    if (!('q' in change)) setApplied(next);
  };
  return {
    filters,
    set,
    address,
    /** Filters of the API, without the page: also what tells one list from another. */
    query: toParams({ ...applied, tab: 'comisiones', page: 1, test: applied.tab === 'pedidos' && applied.test }).toString(),
    page: applied.page,
    filtered: !!(applied.q.trim() || applied.from || applied.to),
    /** Link to an invoice that knows how to come back to this list. */
    invoiceHref: (path: string) => (address ? `${path}?volver=${encodeURIComponent(address)}` : path),
  };
}

/** Address of the list an invoice was opened from (see `invoiceHref`); without one, `fallback`. */
export function useInvoiceListHref(fallback: string) {
  const back = useSearchParams().get('volver');
  return back ? `/admin/finanzas/facturas?${new URLSearchParams(back)}` : fallback;
}

/** Day of an invoice in the accounting time zone: the one the date filters are cut with. */
export const invoiceDay = (d: string | null, timeZone: string) => (d ? fmtDay(d, { day: '2-digit', month: 'short', year: 'numeric', timeZone }) : '—');

export function InvoiceFilters({ search, placeholder, dateHint, children }: { search: InvoiceSearchState; placeholder: string; dateHint: string; children?: React.ReactNode }) {
  const { filters: f, set } = search;
  return (
    <div className="grid gap-3 p-5" data-invoice-filters>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('Buscar')} className="min-w-60 flex-1"><Input icon={<Search />} type="search" maxLength={100} placeholder={placeholder} value={f.q} onChange={(e) => set({ q: e.target.value })} /></Field>
        <Field label={t('Desde')} className="min-w-36 flex-1 sm:w-40 sm:flex-none"><Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></Field>
        <Field label={t('Hasta')} className="min-w-36 flex-1 sm:w-40 sm:flex-none"><Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></Field>
        {!!(f.q || f.from || f.to) && <Button variant="ghost" onClick={() => set({ q: '', from: '', to: '' })}><X /> {t('Limpiar filtros')}</Button>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted"><span>{dateHint}</span>{children}</div>
    </div>
  );
}
