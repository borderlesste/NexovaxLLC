'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Search, X } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { ProductImage } from '@/components/shop/product-card';

/** Same limit as the API (catalog/hero.ts). */
export const HERO_MAX_PRODUCTS = 12;

type Pick = { id: string; title: string; imageUrl?: string | null; seller?: string };

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const h = setTimeout(() => setD(v), ms);
    return () => clearTimeout(h);
  }, [v, ms]);
  return d;
}

/**
 * Products of a hero, in the order they slide past. `source` says where to search: every published product
 * (admin, landing hero) or the store's own (seller, store hero). Only published products appear on the page;
 * one that is no longer published stays listed here, marked, until it is removed or published again.
 */
export function HeroProductPicker({ value, onChange, source }: { value: string[]; onChange: (ids: string[]) => void; source: 'admin' | 'seller' }) {
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  // Names and photos of what is already chosen (the public listing returns only published products).
  const chosen = useQuery({
    queryKey: ['hero-picker-chosen', value.join(',')],
    queryFn: () => get<{ items: any[] }>(`/products?ids=${value.join(',')}&pageSize=${HERO_MAX_PRODUCTS}`),
    enabled: value.length > 0,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
  const results = useQuery({
    queryKey: ['hero-picker-search', source, q],
    queryFn: () =>
      get<{ items: any[] }>(source === 'admin' ? `/admin/products?status=ACTIVE&search=${encodeURIComponent(q)}` : `/seller/products?status=ACTIVE&pageSize=20&search=${encodeURIComponent(q)}`),
    staleTime: 30_000,
  });
  // Products picked from the search results are known before the public listing is fetched again.
  const [known, setKnown] = useState<Record<string, Pick>>({});
  const info = (id: string): Pick | undefined => known[id] ?? chosen.data?.items.find((p) => p.id === id);
  const full = value.length >= HERO_MAX_PRODUCTS;
  const add = (p: any) => {
    if (full || value.includes(p.id)) return;
    setKnown((k) => ({ ...k, [p.id]: { id: p.id, title: p.title, imageUrl: p.imageUrl, seller: p.seller?.name } }));
    onChange([...value, p.id]);
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= value.length) return;
    const next = [...value];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const btn = 'rounded p-1 text-muted hover:bg-surface hover:text-ink disabled:opacity-30';
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-hero-product-picker>
      <div className="rounded-xl border border-line bg-white">
        <p className="border-b border-line px-3 py-2 text-xs font-semibold text-muted">
          {t('Seleccionados ({n} de {max}), en el orden en que pasan', { n: value.length, max: HERO_MAX_PRODUCTS })}
        </p>
        {value.length ? (
          <ol className="max-h-80 divide-y divide-line overflow-y-auto">
            {value.map((id, i) => {
              const p = info(id);
              const missing = !p && !chosen.isFetching;
              return (
                <li key={id} className="flex items-center gap-2 px-2 py-1.5" data-hero-picked={id}>
                  <span className="w-5 shrink-0 text-center text-xs font-bold text-muted">{i + 1}</span>
                  <ProductImage src={p?.imageUrl} alt="" className="size-10 shrink-0 rounded-md bg-white" />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-sm', missing && 'text-muted')}>{p?.title ?? (missing ? t('Producto no publicado') : '…')}</span>
                    {missing && <span className="block text-xs text-amber-700">{t('No se muestra hasta que vuelva a estar publicado')}</span>}
                    {p && !p.imageUrl && <span className="block text-xs text-amber-700">{t('Sin foto: no se muestra en el hero')}</span>}
                  </span>
                  <button type="button" className={btn} onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('Subir')}><ArrowUp className="size-4" /></button>
                  <button type="button" className={btn} onClick={() => move(i, 1)} disabled={i === value.length - 1} aria-label={t('Bajar')}><ArrowDown className="size-4" /></button>
                  <button type="button" className={btn} onClick={() => onChange(value.filter((x) => x !== id))} aria-label={t('Quitar')}><X className="size-4" /></button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="p-3 text-sm text-muted">
            {source === 'admin' ? t('Ninguno: se muestran los productos destacados o, si no hay, los más populares.') : t('Elige los productos que pasan por el hero de tu tienda.')}
          </p>
        )}
      </div>
      <div className="rounded-xl border border-line bg-white">
        <div className="border-b border-line p-2">
          <Input icon={<Search />} placeholder={t('Buscar producto publicado…')} value={search} onChange={(e) => setSearch(e.target.value)} data-hero-picker-search />
        </div>
        <ul className="max-h-80 divide-y divide-line overflow-y-auto">
          {(results.data?.items ?? []).map((p: any) => {
            const picked = value.includes(p.id);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => add(p)}
                  disabled={picked || full}
                  data-hero-picker-result={p.id}
                >
                  <ProductImage src={p.imageUrl} alt="" className="size-10 shrink-0 rounded-md bg-white" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{p.title}</span>
                    {p.seller?.name && <span className="block truncate text-xs text-muted">{p.seller.name}</span>}
                  </span>
                  {picked ? <span className="text-xs text-muted">{t('Elegido')}</span> : <Plus className="size-4 text-brand-600" />}
                </button>
              </li>
            );
          })}
          {results.data && !results.data.items.length && <li className="p-3 text-sm text-muted">{t('No hay productos publicados que coincidan.')}</li>}
        </ul>
        {full && <p className="border-t border-line px-3 py-2 text-xs text-muted">{t('Llegaste al máximo de {max}. Quita uno para agregar otro.', { max: HERO_MAX_PRODUCTS })}</p>}
      </div>
    </div>
  );
}
