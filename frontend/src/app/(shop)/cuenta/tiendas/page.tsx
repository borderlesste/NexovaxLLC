'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Store, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { PagedList } from '@/components/ui/paged-list';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { t } from '@/lib/i18n';
import { usePublicConfig, useSellerStatsRows } from '@/lib/config';

export default function FollowedStoresPage() {
  const q = useQuery({ queryKey: ['following'], queryFn: () => get('/me/following') });
  // Without the public store directory, the way to find stores is through their products.
  const storeDirectory = usePublicConfig()?.storeDirectory === true;
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().accountListRows;
  const [busy, setBusy] = useState<string | null>(null);
  const unfollow = async (s: any) => {
    setBusy(s.id);
    try {
      const r = await post<{ following: boolean }>(`/me/following/${s.id}`);
      toast.success(r.following ? t('Ahora sigues esta tienda.') : t('Dejaste de seguir la tienda.'));
      void qc.invalidateQueries({ queryKey: ['store', s.slug] });
      await qc.invalidateQueries({ queryKey: ['following'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  if (q.isLoading) return <PageLoader />;
  return (
    <div>
      <h1 className="text-3xl font-extrabold">{t('Mis tiendas')}</h1>
      <p className="text-muted">{t('Tiendas que sigues.')}</p>
      {queryFailed(q) ? <div className="card mt-6"><QueryError q={q} /></div> : !q.data?.length ? (
        <div className="card mt-6"><Empty icon={<Users />} title={t('No sigues ninguna tienda')} action={<Button asChild>{storeDirectory ? <Link href="/vendedores">{t('Descubrir tiendas')}</Link> : <Link href="/catalogo">{t('Explorar productos')}</Link>}</Button>} /></div>
      ) : (
        <div className="card mt-6"><PagedList always items={q.data as any[]} pageSize={pageSize} label="tiendas" className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">{(page) => page.map((s) => {
          const body = (
            <>
              <div className="grid size-14 place-items-center overflow-hidden rounded-xl bg-brand-50">{s.logoUrl ? <img src={s.logoUrl} alt="" className="size-full object-cover" /> : <Store className="size-6 text-brand-600" />}</div>
              <div className="min-w-0"><p className="break-words font-bold">{s.name}</p><p className="truncate text-sm text-muted">{s.active === false ? t('No disponible') : s.shortDescription}</p></div>
            </>
          );
          return (
            <div key={s.id} className="flex items-center gap-2 self-start rounded-xl border border-line pr-3 transition hover:shadow-lg" data-followed-store={s.slug}>
              {s.active === false ? <div className="flex min-w-0 flex-1 items-center gap-4 p-4 opacity-60">{body}</div> : <Link href={`/tienda/${s.slug}`} className="flex min-w-0 flex-1 items-center gap-4 p-4">{body}</Link>}
              <Button size="sm" variant="ghost" loading={busy === s.id} onClick={() => unfollow(s)} title={t('Dejar de seguir')} aria-label={`${t('Dejar de seguir')}: ${s.name}`}><X /></Button>
            </div>
          );
        })}</PagedList></div>
      )}
    </div>
  );
}
