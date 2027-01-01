'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing, Heart, X } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { fmtDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { PagedList } from '@/components/ui/paged-list';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { ProductCard, ProductImage } from '@/components/shop/product-card';
import { useToggleFavorite } from '@/components/shop/hooks';
import { t } from '@/lib/i18n';

/** The store took it down or is closed: its page no longer opens, so the card only lets the buyer remove it. */
function GoneCard({ p }: { p: any }) {
  const fav = useToggleFavorite();
  return (
    <div className="card flex flex-col p-2.5" data-favorite-gone>
      <ProductImage src={p.imageUrl} alt={p.title} className="aspect-[5/4] w-full rounded-xl bg-surface opacity-50" />
      <p className="mt-2 line-clamp-2 min-h-10 text-sm font-bold leading-5 text-muted">{p.title}</p>
      <p className="mt-1 text-sm text-muted">{t('No disponible')}</p>
      <div className="mt-auto pt-2"><Button size="sm" variant="secondary" className="w-full" loading={fav.isPending} onClick={() => fav.toggle(p.id)}><X /> {t('Quitar')}</Button></div>
    </div>
  );
}

export default function FavoritesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['favorites'], queryFn: () => get('/me/favorites') });
  const alerts = useQuery({ queryKey: ['my-alerts', 'all'], queryFn: () => get<any[]>('/me/alerts') });
  const pageSize = useSellerStatsRows().accountListRows;
  const [busy, setBusy] = useState<string | null>(null);
  if (q.isLoading) return <PageLoader />;
  const cancel = async (id: string) => {
    setBusy(id);
    try {
      await del(`/me/alerts/${id}`);
      toast.success(t('Aviso cancelado.'));
      qc.invalidateQueries({ queryKey: ['my-alerts'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <h1 className="text-3xl font-extrabold">{t('Mis favoritos')}</h1>
      <p className="text-muted">{t('Productos que guardaste para después. Si alguno baja de precio, te avisamos.')}</p>
      {!!alerts.data?.length && (
        <div className="card mt-6" data-my-alerts>
          <p className="flex items-center gap-2 border-b border-line px-5 py-4 font-bold"><Bell className="size-5 text-brand-600" /> {t('Avisos de stock')}</p>
          <PagedList always items={alerts.data} pageSize={pageSize} label="avisos">{(page) => <ul className="divide-y divide-line">
            {page.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm" data-my-alert={a.status}>
                {a.status === 'SENT' ? <BellRing className="size-4 text-emerald-600" /> : <Bell className="size-4 text-muted" />}
                {a.available === false ? <span className="min-w-0 flex-1 font-semibold text-muted">{a.title}{a.variant ? <span className="font-normal"> · {a.variant}</span> : null}</span> : <Link href={`/producto/${a.slug}`} className="min-w-0 flex-1 font-semibold hover:text-brand-700">{a.title}{a.variant ? <span className="font-normal text-muted"> · {a.variant}</span> : null}</Link>}
                <span className="text-xs text-muted max-sm:order-last max-sm:w-full max-sm:pl-7">{a.available === false ? t('No disponible') : a.status === 'SENT' ? (a.stock > 0 ? t('Te avisamos el {d}: ya está disponible', { d: fmtDate(a.notifiedAt) }) : t('Te avisamos el {d}, pero se volvió a agotar', { d: fmtDate(a.notifiedAt) })) : t('Esperando stock desde el {d}', { d: fmtDate(a.createdAt) })}</span>
                {a.status === 'ACTIVE' && <Button size="sm" variant="ghost" loading={busy === a.id} onClick={() => cancel(a.id)} aria-label={t('Cancelar aviso')}><X /></Button>}
              </li>
            ))}
          </ul>}</PagedList>
        </div>
      )}
      {queryFailed(q) ? <div className="card mt-6"><QueryError q={q} /></div> : !q.data?.length ? (
        <div className="card mt-6"><Empty icon={<Heart />} title={t('Aún no tienes favoritos')} description={t('Toca el corazón en cualquier producto para guardarlo aquí.')} action={<Button asChild><Link href="/catalogo">{t('Explorar productos')}</Link></Button>} /></div>
      ) : (
        // Pages of 12, 24…: whole rows with 2, 3 and 4 columns.
        <div className="mt-6"><PagedList always items={q.data as any[]} pageSize={Math.ceil(pageSize / 12) * 12} label="productos" className="grid grid-cols-2 gap-2 pb-4 sm:gap-3 md:grid-cols-3 md:gap-4 xl:grid-cols-4">{(page) => page.map((p) => (p.available === false ? <GoneCard key={p.id} p={p} /> : <ProductCard key={p.id} p={p} isFavorite showAddToCart />))}</PagedList></div>
      )}
    </div>
  );
}
