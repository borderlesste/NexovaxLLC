'use client';
import { useQuery } from '@tanstack/react-query';
import { Database } from 'lucide-react';
import { ApiError, get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card } from '@/components/ui/card';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

/** Same request for the counters of the menu and for every page of Admin → Hubs. */
export const hubsOverviewQuery = { queryKey: ['admin-hubs-overview'], queryFn: () => get('/admin/hubs/overview') };

/** What the API and its migrations already know. */
export const hubsReady = (d: any) => {
  const packages = d?.delivery?.ready === true;
  const money = d?.delivery?.money?.ready === true;
  // The API that knows the pilot sends its settings.
  return { packages, money, pilot: money && Array.isArray(d.delivery.settings.prepareCountries) };
};

/** Frame of each page of Admin → Hubs (administrators only): title, and what is missing while the section is not ready. */
export function HubAdminSection({ title, needs, children }: { title: string; needs?: 'packages' | 'money' | 'pilot'; children: (overview: any) => React.ReactNode }) {
  const q = useQuery(hubsOverviewQuery);
  const d = q.data;
  const oldApi = q.error instanceof ApiError && q.error.status === 404;
  const missing = oldApi ? t('La API todavía no tiene esta sección. Ejecuta la migración de los Hubs en Supabase y luego haz el Manual Deploy en Render.')
    : d?.ready === false ? t('Ejecuta en Supabase la migración 20261224030000 (Hubs) y recarga esta página en un minuto.')
    : !d || !needs || hubsReady(d)[needs] ? null
    : !hubsReady(d).packages ? t('Para preparar la entrega de paquetes, ejecuta en Supabase la migración 20261224050000 y recarga esta página en un minuto.')
    : !hubsReady(d).money ? t('Para preparar los pagos a los Hubs, ejecuta en Supabase la migración 20261224070000 y recarga esta página en un minuto.')
    : t('La API todavía no tiene esta sección. Haz el Manual Deploy en Render y recarga esta página.');
  return (
    <>
      <PageHeader crumbs={[{ label: t('Hubs') }, { label: title }]} title={title} description={t('Puntos que reciben, guardan y entregan paquetes dentro de su país.')} />
      {q.isLoading ? <PageLoader />
        : missing ? <Card data-hubs-not-ready><Empty icon={<Database />} title={t('Falta un paso para activar los Hubs')} description={missing} /></Card>
        : queryFailed(q) ? <QueryError q={q} /> : children(d)}
    </>
  );
}
