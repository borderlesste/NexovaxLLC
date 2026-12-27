import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { serverFind } from '@/lib/server-api';
import { getT } from '@/lib/i18n/server';
import { pageMetadata } from '@/lib/seo';
import { StoreView } from './store-view';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  // Undefined: the API failed. The page itself answers with an error then, so nothing here may say «no encontrada».
  const s = await serverFind<any>(`/stores/${encodeURIComponent(slug)}`, 60).catch(() => undefined);
  if (s === undefined) return {};
  const t = await getT();
  if (!s) return { title: t('Tienda'), robots: { index: false, follow: true } };
  return pageMetadata({
    title: s.name,
    description: s.shortDescription || s.description,
    path: `/tienda/${s.slug ?? slug}`,
    images: [s.bannerUrl, s.logoUrl],
    imageAlt: s.name,
    type: 'profile',
  });
}

export default async function StorePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const s = await serverFind<any>(`/stores/${encodeURIComponent(slug)}`, 0);
  if (!s) notFound();
  return <StoreView initial={s} />;
}
