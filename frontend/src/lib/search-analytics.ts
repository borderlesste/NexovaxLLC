'use client';
import { api, post } from './api';
import { analyticsAllowed } from './consent';

/**
 * Search analytics for the admin (Admin → Búsquedas). Sends the term, the number of results and
 * where it was typed; the API stores it without any identity. Then marks the first product opened
 * from that search and, if it is bought, the purchase. Errors are ignored: it never blocks shopping.
 */
/** TYPED: written in a search box and left without pressing Buscar or opening a suggestion. */
export type SearchSource = 'HOME' | 'CATALOG' | 'HEADER' | 'SHORTCUT' | 'SUGGEST' | 'TYPED';

const SRC = 'nx.search.src';
const LAST = 'nx.search.last';
const PENDING = 'nx.search.pending';
const CLICKS = 'nx.search.clicks';
/** Only absorbs double firing (re-render, back button); the real rule is the API's (Admin → Búsquedas → Ajustes). */
const DEDUPE_MS = 60_000;
const CLICK_MS = 24 * 3600_000;
const PURCHASE_MS = 7 * 24 * 3600_000;

type Pending = { id: string | null; at: number; slugs?: string[] };
let inflight: Promise<string | null> | null = null;

const norm = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const read = <T,>(s: Storage | undefined, k: string): T | null => {
  try {
    return s ? (JSON.parse(s.getItem(k) ?? 'null') as T) : null;
  } catch {
    return null;
  }
};
const write = (s: Storage | undefined, k: string, v: unknown) => {
  try {
    if (v == null) s?.removeItem(k);
    else s?.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
};
const session = () => (typeof window === 'undefined' ? undefined : window.sessionStorage);
/** Click → purchase links live for the tab only, or 7 days with analytics consent. */
const clickStore = () => (typeof window === 'undefined' ? undefined : analyticsAllowed() ? window.localStorage : window.sessionStorage);

/** Hash added by Admin → Búsquedas and Vendedor → Estadísticas to their term links: opening them to check results is not a search. */
export const ADMIN_PREVIEW_HASH = '#vista-previa';
const PREVIEW = 'nx.search.preview';
/** The term opened from the admin report (kept for the tab, so filtering or paging it is not counted either). */
function isAdminPreview(s: Storage | undefined, key: string) {
  if (typeof window !== 'undefined' && window.location.hash === ADMIN_PREVIEW_HASH) write(s, PREVIEW, key);
  return read<string>(s, PREVIEW) === key;
}

/** Where the next catalog search came from (set just before navigating to /catalogo?q=). */
export function markSearchSource(source: SearchSource) {
  write(session(), SRC, source);
}

/**
 * Records a search (the API counts the same term from the same connection once per the minutes set in
 * Admin → Búsquedas → Ajustes).
 * `slugs`: products offered directly (suggestions) whose opening counts as a click on this search.
 */
export function logSearch(term: string, results: number, source?: SearchSource, slugs?: string[]) {
  const key = norm(term);
  if (key.length < 2) return;
  const s = session();
  if (isAdminPreview(s, key)) return;
  const src = source ?? read<SearchSource>(s, SRC) ?? 'CATALOG';
  write(s, SRC, null);
  const last = read<{ term: string; at: number }>(s, LAST);
  if (last && last.term === key && Date.now() - last.at < DEDUPE_MS && src !== 'SUGGEST') return;
  write(s, LAST, { term: key, at: Date.now() });
  const pending: Pending = { id: null, at: Date.now(), slugs };
  write(s, PENDING, pending);
  // keepalive: a search typed just before closing the tab still arrives.
  inflight = api<{ id: string | null }>('/search/log', {
    method: 'POST',
    keepalive: true,
    json: { term: term.trim().slice(0, 200), results: Math.max(0, Math.round(results)), source: src },
  })
    .then((r) => {
      const cur = read<Pending>(s, PENDING);
      if (cur && cur.at === pending.at) write(s, PENDING, { ...cur, id: r?.id ?? null });
      return r?.id ?? null;
    })
    .catch(() => null);
}

/** Product page: if the visitor came from the last search (results list or a suggestion), mark the click. */
export async function trackSearchClick(productId: string, slug: string, cameFromResults: boolean) {
  const s = session();
  const p = read<Pending>(s, PENDING);
  if (!p || Date.now() - p.at > CLICK_MS) return;
  if (!cameFromResults && !p.slugs?.includes(slug)) return;
  write(s, PENDING, null);
  const id = p.id ?? (await inflight?.catch(() => null)) ?? null;
  if (!id) return;
  post(`/search/log/${id}/click`, { productId }).catch(() => undefined);
  const store = clickStore();
  const clicks = read<Record<string, { id: string; at: number }>>(store, CLICKS) ?? {};
  clicks[productId] = { id, at: Date.now() };
  write(store, CLICKS, clicks);
}

/** Order confirmation: tell the API which searches led to this purchase (it checks the order's products). */
export function trackSearchPurchase(orderId: string) {
  const s = session();
  if (read(s, `nx.search.bought.${orderId}`)) return;
  write(s, `nx.search.bought.${orderId}`, 1);
  for (const store of [window.sessionStorage, window.localStorage]) {
    const clicks = read<Record<string, { id: string; at: number }>>(store, CLICKS);
    if (!clicks) continue;
    // Kept until they expire: the API only marks searches whose clicked product is in this order.
    const fresh = Object.entries(clicks).filter(([, c]) => Date.now() - c.at < PURCHASE_MS);
    write(store, CLICKS, fresh.length ? Object.fromEntries(fresh) : null);
    const ids = [...new Set(fresh.map(([, c]) => c.id))].slice(-20);
    if (ids.length) post('/search/log/purchase', { orderId, searchIds: ids }).catch(() => undefined);
  }
}
