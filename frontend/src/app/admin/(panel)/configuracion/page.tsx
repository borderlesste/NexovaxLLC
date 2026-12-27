import { redirect } from 'next/navigation';

/** The menu opens each page of Configuración; earlier links (/admin/configuracion?tab=payments) keep working. */
const PAGES: Record<string, string> = {
  general: 'general', home: 'portada', taxes: 'impuestos', commissions: 'comisiones', shipping: 'envios', payments: 'pagos', currencies: 'monedas', notifications: 'notificaciones',
  disputes: 'disputas', help: 'ayuda', seo: 'seo', google: 'google', security: 'seguridad', roles: 'roles',
};

export default async function SettingsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { tab } = await searchParams;
  redirect(`/admin/configuracion/${(typeof tab === 'string' && Object.hasOwn(PAGES, tab) && PAGES[tab]) || 'general'}`);
}
