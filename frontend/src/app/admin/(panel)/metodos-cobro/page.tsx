'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Empty, PageLoader, Segmented } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { PagedArea } from '@/components/ui/paged-list';
import { PayoutMethodRow } from '@/components/admin/payout-method-row';

type Status = 'pending' | 'verified' | 'rejected' | 'all';

/** Admin → Métodos de cobro: the payout methods of every store in one queue, the one waiting longest first. */
export default function PayoutMethodsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('pending');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => { const h = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(h); }, [search]);
  // Another tab or search starts on its first page.
  const listKey = `${status}|${term}`;
  const [at, setAt] = useState({ page: 1, listKey });
  const page = at.listKey === listKey ? at.page : 1;
  const q = useQuery({
    queryKey: ['admin-payout-methods', status, term, page],
    // While paging, the page on screen stays until the next one arrives.
    placeholderData: (prev: any, prevQuery) => (prevQuery?.queryKey[1] === status && prevQuery.queryKey[2] === term ? prev : undefined),
    queryFn: () => get<any>(`/admin/payout-accounts?status=${status}&page=${page}${term ? `&q=${encodeURIComponent(term)}` : ''}`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-payout-methods'] });
    qc.invalidateQueries({ queryKey: ['admin-attention'] });
    qc.invalidateQueries({ queryKey: ['admin-dashboard'] });
    qc.invalidateQueries({ queryKey: ['admin-seller'] });
  };
  const counts = q.data?.counts;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas') }, { label: t('Métodos de cobro') }]} title={t('Métodos de cobro')}
        description={t('Cuentas donde las tiendas reciben su dinero. Abre los datos, comprueba el titular y verifica o rechaza: sin un método verificado la tienda no puede pedir retiros.')} />
      <Card>
        <Segmented className="px-3" value={status} onChange={setStatus} options={[
          { value: 'pending', label: t('Por verificar'), count: counts?.pending },
          { value: 'verified', label: t('Verificados'), count: counts?.verified },
          { value: 'rejected', label: t('Rechazados'), count: counts?.rejected },
          { value: 'all', label: t('Todos') },
        ]} />
        <div className="p-4"><Input placeholder={t('Buscar por tienda, titular o nombre de la cuenta...')} aria-label={t('Buscar por tienda, titular o nombre de la cuenta...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-md" /></div>
        {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.items?.length ? (
          <PagedArea always label="métodos de cobro" className={cn('border-t border-line transition-opacity', q.isPlaceholderData && 'opacity-60')}
            pager={{ page: q.data.page, pages: Math.max(1, Math.ceil(q.data.total / q.data.pageSize)), pageSize: q.data.pageSize, total: q.data.total, resetKey: listKey, setPage: (p) => setAt({ page: p, listKey }) }}>
            <ul className="divide-y divide-line" data-payout-methods>
              {q.data.items.map((a: any) => <PayoutMethodRow key={a.id} method={{ ...a, store: { id: a.sellerId, name: a.seller } }} onDone={refresh} />)}
            </ul>
          </PagedArea>
        ) : <Empty icon={<CreditCard />} title={term ? t('Ningún método de cobro coincide con la búsqueda') : status === 'pending' ? t('No hay métodos de cobro por verificar') : t('No hay métodos de cobro')} />}
      </Card>
    </>
  );
}
