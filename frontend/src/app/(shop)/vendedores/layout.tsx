import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { serverFind } from '@/lib/server-api';
import { getT } from '@/lib/i18n/server';
import { pageMetadata } from '@/lib/seo';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return pageMetadata({ title: t('Tiendas del marketplace'), description: t('Descubre las tiendas registradas en el marketplace. Cada insignia indica solo lo que nuestro equipo verificó.'), path: '/vendedores' });
}

/** The directory exists only while the admin keeps it on (Admin → Configuración → General → Opciones → Directorio de tiendas). */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const cfg = await serverFind<{ storeDirectory?: boolean }>('/config/public', 60);
  if (cfg?.storeDirectory !== true) notFound();
  return children;
}
