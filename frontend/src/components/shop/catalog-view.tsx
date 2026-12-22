'use client';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { get } from '@/lib/api';
import { ProductGrid } from './product-card';
import { CategoryIcon } from './category-icon';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { Empty, ErrorBox, Pagination, Skeleton, Checkbox } from '@/components/ui/misc';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn, currencySymbol } from '@/lib/utils';
import { t, getIntlLocale, getLocale } from '@/lib/i18n';
import { SiteSearch } from '@/components/shop/site-search';
import { logSearch } from '@/lib/search-analytics';
import { rememberPath } from '@/lib/analytics';

const SORTS = [
  ['relevance', 'Más relevantes'],
  ['newest', 'Más recientes'],
  ['best_selling', 'Más vendidos'],
  ['price_asc', 'Precio: menor a mayor'],
  ['price_desc', 'Precio: mayor a menor'],
  ['rating', 'Mejor valorados'],
];

function findPath(tree: any[], slug: string, path: any[] = []): any[] | null {
  for (const c of tree) {
    if (c.slug === slug) return [...path, c];
    const r = findPath(c.children ?? [], slug, [...path, c]);
    if (r) return r;
  }
  return null;
}

export function CatalogView({ categorySlug }: { categorySlug?: string }) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [showFilters, setShowFilters] = useState(false);
  const params = useMemo(() => {
    const p = new URLSearchParams(sp.toString());
    if (categorySlug) p.set('category', categorySlug);
    // Products per page come from the admin setting (API default); the page is ?page= in the URL.
    p.delete('pageSize');
    return p;
  }, [sp, categorySlug]);
  const set = (k: string, v?: string | null) => {
    const p = new URLSearchParams(sp.toString());
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    router.push(`${pathname}?${p.toString()}`, { scroll: false });
  };
  const q = useQuery({ queryKey: ['products', params.toString()], queryFn: () => get(`/products?${params.toString()}`), placeholderData: (prev) => prev });
  // Search analytics (Admin → Búsquedas): the term and how many products it found, once the results arrive.
  const term = sp.get('q')?.trim() ?? '';
  const found = q.isSuccess && !q.isPlaceholderData ? Number(q.data?.total ?? 0) : null;
  useEffect(() => {
    if (term && found != null) logSearch(term, found);
  }, [term, found]);
  // A search typed on this same page only changes ?q=, not the path, so the layout does not see it:
  // remember it here, or opening a product from these results would not count as a click on the search.
  const query = sp.toString();
  useEffect(() => rememberPath(window.location.pathname, window.location.search), [query]);
  const pageHref = (n: number) => {
    const p = new URLSearchParams(sp.toString());
    if (n > 1) p.set('page', String(n));
    else p.delete('page');
    const qs = p.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  const requestedPage = Number(sp.get('page')) || 1;
  // Attribute filters (size, color, material…) available for the current category/search/price.
  const facetParams = useMemo(() => {
    const p = new URLSearchParams(params.toString());
    for (const k of [...p.keys()]) if (k.startsWith('f_') || ['page', 'pageSize', 'sort'].includes(k)) p.delete(k);
    return p.toString();
  }, [params]);
  const facets = useQuery({ queryKey: ['facets', facetParams], queryFn: () => get<Facet[]>(`/products/facets?${facetParams}`), staleTime: 60_000 });
  const selected = (code: string) => sp.getAll(`f_${code}`).flatMap((v) => v.split(','));
  const toggle = (code: string, value: string) => {
    const p = new URLSearchParams(sp.toString());
    const cur = selected(code);
    const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
    p.delete(`f_${code}`);
    for (const v of next) p.append(`f_${code}`, v);
    p.delete('page');
    router.push(`${pathname}?${p.toString()}`, { scroll: false });
  };
  const optLabel = (o: FacetOption) => (getLocale() === 'en' ? o.labelEn : o.label);
  const active = (facets.data ?? []).flatMap((f) => selected(f.code).map((v) => ({ f, v, label: optLabel(f.options.find((o) => o.code === v) ?? { code: v, label: v, labelEn: v, count: 0 }) })));
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => get('/categories'), staleTime: 300_000 });
  const path = categorySlug && cats.data ? findPath(cats.data, categorySlug) ?? [] : [];
  const current = path[path.length - 1];
  const siblings = current ? (current.children?.length ? current.children : path.length > 1 ? path[path.length - 2].children : cats.data) : cats.data;
  const [min, setMin] = useState(sp.get('minPrice') ?? '');
  const [max, setMax] = useState(sp.get('maxPrice') ?? '');
  const title = current?.name ?? (sp.get('q') ? t('Resultados para “{a}”', { a: sp.get('q') }) : sp.get('onSale') ? t('Ofertas') : sp.get('preorder') ? t('Próximamente') : sp.get('flash') ? t('Ofertas relámpago') : t('Todos los productos'));

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-4 lg:px-8">
      <Breadcrumbs items={[{ label: t('Catálogo'), href: '/catalogo' }, ...path.map((c: any) => ({ label: t(c.name), href: `/catalogo/categorias/${c.slug}` }))]} />
      <SiteSearch initial={sp.get('q') ?? ''} className="mt-3 max-w-2xl" />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold sm:text-3xl">{title}</h1>
          <p className="mt-1 text-sm text-muted">{q.data ? `${q.data.total.toLocaleString(getIntlLocale())} ${t('productos')}` : t('Cargando…')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" className="lg:hidden" onClick={() => setShowFilters((v) => !v)}><SlidersHorizontal /> {t('Filtros')}</Button>
          <span className="hidden text-sm font-semibold sm:inline">{t('Ordenar por:')}</span>
          <Select value={sp.get('sort') ?? 'relevance'} onChange={(e) => set('sort', e.target.value)} className="w-52">
            {SORTS.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
          </Select>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Desktop: the panel is out of the flow, so the product list alone sets the height of the page (28rem at
            least) and no blank space is left under a short list. It is never taller than that list nor than the
            screen (it scrolls inside), and it follows a long list down. top-36 leaves room for the header plus its
            search row; 17rem is what sits above the panel before scrolling, so all of it shows from the start. */}
        <aside className={cn('lg:relative lg:min-h-[28rem]', !showFilters && 'hidden lg:block')}>
          <div className="lg:absolute lg:inset-0">
            <div className="card h-fit space-y-6 p-5 scrollbar-thin lg:sticky lg:top-36 lg:max-h-[min(100%,max(20rem,calc(100dvh-17rem)))] lg:overflow-y-auto" data-filters>
              <div className="flex items-center justify-between">
                <p className="text-lg font-bold">{t('Filtros')}</p>
                <Link href={categorySlug ? pathname : '/catalogo'} className="text-sm font-semibold text-brand-700 underline">{t('Limpiar filtros')}</Link>
              </div>
              <div>
                <p className="mb-2 text-sm font-bold">{t('Categoría')}</p>
                <ul className="max-h-72 space-y-0.5 overflow-y-auto pr-1 text-sm scrollbar-thin">
                  {(siblings ?? []).map((c: any) => (
                    <li key={c.id}>
                      <Link href={`/catalogo/categorias/${c.slug}${sp.toString() ? `?${sp.toString()}` : ''}`} className={cn('flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-brand-50', c.slug === categorySlug && 'bg-brand-50 font-semibold text-brand-700')}>
                        <span className="flex items-center gap-2 truncate"><CategoryIcon slug={c.slug} className="size-4 shrink-0 text-brand-500" /> <span className="truncate">{c.name}</span></span>
                        <span className="text-xs text-muted">{c.productCount}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="mb-2 text-sm font-bold">{`${t('Precio')} (${currencySymbol()})`}</p>
                <div className="flex items-center gap-2">
                  <Input inputMode="numeric" placeholder={t('Mín.')} value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, ''))} />
                  <span className="text-muted">–</span>
                  <Input inputMode="numeric" placeholder={t('Máx.')} value={max} onChange={(e) => setMax(e.target.value.replace(/[^\d]/g, ''))} />
                </div>
                <Button variant="soft" size="sm" className="mt-2 w-full" onClick={() => {
                  const p = new URLSearchParams(sp.toString());
                  min ? p.set('minPrice', min) : p.delete('minPrice');
                  max ? p.set('maxPrice', max) : p.delete('maxPrice');
                  p.delete('page');
                  router.push(`${pathname}?${p.toString()}`);
                }}>{t('Aplicar precio')}</Button>
              </div>
              <div className="space-y-2">
                <p className="text-sm font-bold">{t('Disponibilidad')}</p>
                <Checkbox checked={sp.get('inStock') === 'true'} onChange={(v) => set('inStock', v ? 'true' : null)} label={t('Solo disponibles')} />
                <Checkbox checked={sp.get('onSale') === 'true'} onChange={(v) => set('onSale', v ? 'true' : null)} label={t('En oferta')} />
              </div>
              {(facets.data ?? []).map((f) => <FacetGroup key={f.code} facet={f} selected={selected(f.code)} onToggle={(v) => toggle(f.code, v)} label={optLabel} />)}
              {/* Fades the cut edge, so it is clear that there are more filters below (some systems hide the scrollbar). */}
              <div aria-hidden className="pointer-events-none sticky bottom-0 -mb-5 -mt-6 hidden h-6 bg-gradient-to-t from-white lg:block" />
            </div>
          </div>
        </aside>
        <section>
          {active.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-2" data-active-filters>
              {active.map(({ f, v, label }) => (
                <button key={`${f.code}:${v}`} onClick={() => toggle(f.code, v)} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100">
                  {f.name}: {label} <X className="size-3" />
                </button>
              ))}
            </div>
          )}
          {q.isError && <ErrorBox message={t("No se pudo cargar el catálogo.")} onRetry={() => q.refetch()} />}
          {q.isLoading && (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-80" />)}
            </div>
          )}
          {q.data && q.data.items.length === 0 && requestedPage > 1 && (
            <div className="card"><Empty title={t('Esta página no existe')} description={t('No hay productos en esta página.')} action={<Link href={pageHref(1)} className="font-semibold text-brand-700 underline">{t('Ir a la primera página')}</Link>} /></div>
          )}
          {q.data && q.data.items.length === 0 && requestedPage <= 1 && (
            <div className="card"><Empty title={t('No encontramos productos')} description={t('Prueba con otros filtros o términos de búsqueda.')} /></div>
          )}
          {q.data && q.data.items.length > 0 && (
            <>
              <ProductGrid items={q.data.items} cols="xl:grid-cols-4" showAddToCart />
              <div className="card mt-4">
                <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} href={pageHref} label={t('productos')} />
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

interface FacetOption { code: string; label: string; labelEn: string; count: number }
interface Facet { code: string; name: string; type: 'list' | 'boolean'; options: FacetOption[] }

/** One attribute filter group. Starts folded unless it has a value applied; long lists show their first 6 values. */
function FacetGroup({ facet, selected, onToggle, label }: { facet: Facet; selected: string[]; onToggle: (v: string) => void; label: (o: FacetOption) => string }) {
  const [open, setOpen] = useState(selected.length > 0);
  const [all, setAll] = useState(false);
  const shown = all ? facet.options : facet.options.slice(0, 6);
  return (
    <div className="border-t border-line pt-4" data-facet={facet.code}>
      <button className="flex w-full items-center justify-between text-sm font-bold" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span>{t(facet.name)}{selected.length ? <span className="ml-1.5 rounded-full bg-brand-100 px-1.5 text-[11px] text-brand-700">{selected.length}</span> : null}</span>
        <ChevronDown className={cn('size-4 text-muted transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-2 space-y-1.5">
          {shown.map((o) => (
            <label key={o.code} className="flex cursor-pointer items-center justify-between gap-2 text-sm" data-facet-option={o.code}>
              <span className="flex min-w-0 items-center gap-2">
                <input type="checkbox" className="size-4 shrink-0 accent-brand-600" checked={selected.includes(o.code)} onChange={() => onToggle(o.code)} />
                <span className="truncate">{label(o)}</span>
              </span>
              <span className="text-xs text-muted">{o.count}</span>
            </label>
          ))}
          {facet.options.length > 6 && (
            <button className="text-xs font-semibold text-brand-700" onClick={() => setAll((v) => !v)}>{all ? t('Ver menos') : t('Ver todos ({n})', { n: facet.options.length })}</button>
          )}
        </div>
      )}
    </div>
  );
}
