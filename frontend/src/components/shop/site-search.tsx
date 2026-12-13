'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { Package, Search, Store } from 'lucide-react';
import { CategoryIcon } from '@/components/shop/category-icon';
import { get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { logSearch, markSearchSource, type SearchSource } from '@/lib/search-analytics';

/**
 * Product search with suggestions (products, stores and categories; product titles match in every language).
 * Lives on the home page and the catalog, not in the header. Ctrl/⌘ + K focuses the one on the page
 * (marked with data-site-search), or opens it in a dialog where the page has none (see SearchShortcut).
 */
export function SiteSearch({ className, size = 'md', initial = '', autoFocus, onDone, pageBox = true, source }: {
  className?: string;
  /** false for the header copy, so Ctrl+K and the header's observer only look at the page's own box. */
  pageBox?: boolean;
  size?: 'md' | 'lg';
  initial?: string;
  autoFocus?: boolean;
  onDone?: () => void;
  /** Where the search is typed, for Admin → Búsquedas (default: header copy, home page or catalog). */
  source?: SearchSource;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const src: SearchSource = source ?? (!pageBox ? 'HEADER' : pathname === '/' ? 'HOME' : 'CATALOG');
  const [q, setQ] = useState(initial);
  const [open, setOpen] = useState(false);
  useEffect(() => setQ(initial), [initial]);
  const sugg = useQuery({
    queryKey: ['suggest', q],
    queryFn: () => get(`/search/suggest?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length >= 2,
    staleTime: 30_000,
  });
  // Typed and left without searching (Admin → Búsquedas, source TYPED): most visitors never press
  // Buscar, so what they wrote is saved once they leave the box. The API applies the admin settings
  // (on/off, minimum characters) and the count is the suggestions they saw (0 = nothing offered).
  const done = useRef(false);
  const typed = useRef<{ q: string; found: number } | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushTyped = () => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
    const v = typed.current;
    typed.current = null;
    if (v && !done.current && v.q.trim().length >= 2) logSearch(v.q, v.found, 'TYPED');
  };
  useEffect(() => {
    const v = q.trim();
    if (typed.current && typed.current.q !== q) typed.current = null;
    // Only once the suggestions for this exact text arrived, so "0" really means nothing was offered.
    if (v.length < 2 || v === initial.trim() || !sugg.isSuccess || !sugg.data) {
      if (v.length < 2 || v === initial.trim()) typed.current = null;
      return;
    }
    done.current = false;
    const d = sugg.data;
    typed.current = { q, found: (d.products?.length ?? 0) + (d.stores?.length ?? 0) + (d.categories?.length ?? 0) };
  }, [q, initial, sugg.isSuccess, sugg.data]);
  useEffect(() => {
    const onHide = () => flushTyped();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      flushTyped();
    };
  }, []);
  const go = (term: string) => {
    done.current = true;
    typed.current = null;
    setOpen(false);
    onDone?.();
    markSearchSource(src);
    router.push(`/catalogo?q=${encodeURIComponent(term.trim())}`);
  };
  const s = sugg.data;
  const hasSugg = s && (s.products.length || s.stores.length || s.categories.length);
  // Opening a suggestion is a search too (its results are the suggestions shown).
  const pick = () => {
    done.current = true;
    typed.current = null;
    if (s) logSearch(q, s.products.length + s.stores.length + s.categories.length, 'SUGGEST', s.products.map((p: any) => p.slug));
    onDone?.();
  };
  const lg = size === 'lg';
  return (
    <div className={cn('relative', className)}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) go(q);
        }}
      >
        <Search className={cn('pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted', lg ? 'left-4 size-5' : 'left-3 size-4')} />
        <input
          data-site-search={pageBox ? '' : undefined}
          type="search"
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            setOpen(true);
            if (leaveTimer.current) clearTimeout(leaveTimer.current);
          }}
          onBlur={() => {
            setTimeout(() => setOpen(false), 150);
            // Wait for a click on a suggestion or "Ver todos" before counting it as typed-only.
            leaveTimer.current = setTimeout(flushTyped, 1500);
          }}
          placeholder={t('Buscar productos, marcas o tiendas...')}
          aria-label={t('Buscar')}
          className={cn(
            'w-full rounded-lg border border-line bg-white placeholder:text-muted/80 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100 [&::-webkit-search-cancel-button]:hidden',
            lg ? 'h-12 pl-12 pr-28 text-base shadow-sm sm:h-14 sm:pr-32' : 'h-10 pl-9 pr-20 text-sm',
          )}
        />
        <button
          type="submit"
          className={cn(
            'absolute top-1/2 -translate-y-1/2 rounded-md bg-brand-600 font-semibold text-white hover:bg-brand-700',
            lg ? 'right-1.5 h-9 px-4 text-sm sm:h-11 sm:px-6' : 'right-1 h-8 px-3 text-xs',
          )}
        >
          {t('Buscar')}
        </button>
      </form>
      {open && q.trim().length >= 2 && hasSugg ? (
        <div className={cn('absolute left-0 right-0 z-40 overflow-hidden rounded-xl border border-line bg-white text-left shadow-xl', lg ? 'top-[calc(100%+6px)]' : 'top-12')}>
          {s.products.map((p: any) => (
            <Link key={p.slug} href={`/producto/${p.slug}`} onClick={pick} className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-brand-50">
              <Package className="size-4 shrink-0 text-muted" /> {p.title}
            </Link>
          ))}
          {s.stores.map((st: any) => (
            <Link key={st.slug} href={`/tienda/${st.slug}`} onClick={pick} className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-brand-50">
              <Store className="size-4 shrink-0 text-muted" /> {st.name}
            </Link>
          ))}
          {s.categories.map((c: any) => (
            <Link key={c.slug} href={`/catalogo/categorias/${c.slug}`} onClick={pick} className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-brand-50">
              <CategoryIcon slug={c.slug} className="size-4 shrink-0 text-muted" /> {c.name}
            </Link>
          ))}
          <button onMouseDown={() => go(q)} className="w-full border-t border-line px-4 py-2 text-left text-sm font-semibold text-brand-700 hover:bg-brand-50">
            {t('Ver todos los resultados para “')}{q}”
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Ctrl/⌘ + K anywhere in the shop: focuses the page's search box (home, catalog) or, on pages without one,
 * opens the search in a dialog. Nothing is drawn in the header.
 */
export function SearchShortcut() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const last = useRef(pathname);
  useEffect(() => {
    if (last.current !== pathname) setOpen(false);
    last.current = pathname;
  }, [pathname]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) return;
      e.preventDefault();
      const box = document.querySelector<HTMLInputElement>('input[data-site-search]');
      if (box) {
        box.scrollIntoView({ block: 'center', behavior: 'smooth' });
        box.focus();
      } else setOpen(true);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
        <Dialog.Content className="fixed left-1/2 top-24 z-50 w-[min(640px,92vw)] -translate-x-1/2 rounded-xl bg-white p-4 shadow-2xl">
          <Dialog.Title className="mb-3 text-sm font-semibold text-muted">{t('¿Qué estás buscando?')}</Dialog.Title>
          {open && <SiteSearch size="lg" autoFocus source="SHORTCUT" onDone={() => setOpen(false)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * True while the page has its own search box (home, catalog) and it has scrolled out of view above the screen:
 * the header then shows a compact copy, so the search never gets lost while scrolling. Pages without a box: false.
 */
export function usePageSearchScrolledAway() {
  const pathname = usePathname();
  const [away, setAway] = useState(false);
  useEffect(() => {
    setAway(false);
    // A scroll listener, not an IntersectionObserver: a jump past the box (restored scroll, a long fling) never
    // makes it intersect, so an observer would miss it. Checked once per frame at most.
    let frame = 0;
    const check = () => {
      frame = 0;
      const box = document.querySelector<HTMLElement>('input[data-site-search]');
      // Header height (72 px): "away" means hidden behind or above the sticky header.
      setAway(!!box && box.getBoundingClientRect().bottom < 72);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    check();
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [pathname]);
  return away;
}
