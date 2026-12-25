import { redirect } from 'next/navigation';

/** The menu opens each page of Hubs; earlier links (/admin/hubs?tab=money, also in sent notifications) keep working. */
const PAGES: Record<string, string> = { applications: 'solicitudes', hubs: 'hubs-aprobados', packages: 'paquetes', money: 'pagos', pilot: 'piloto', settings: 'ajustes' };

export default async function HubsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { tab } = await searchParams;
  redirect(`/admin/hubs/${(typeof tab === 'string' && Object.hasOwn(PAGES, tab) && PAGES[tab]) || 'solicitudes'}`);
}
