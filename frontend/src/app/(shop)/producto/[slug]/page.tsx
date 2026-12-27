import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { serverFind, serverGet } from '@/lib/server-api';
import { getSeo, pageMetadata } from '@/lib/seo';
import { getT } from '@/lib/i18n/server';
import { ProductDetail } from './product-detail';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  // Undefined: the API failed. The page itself answers with an error then, so nothing here may say «no encontrado».
  const p = await serverFind<any>(`/products/${encodeURIComponent(slug)}`, 60).catch(() => undefined);
  if (p === undefined) return {};
  const t = await getT();
  if (!p) return { title: t('Producto no encontrado'), robots: { index: false, follow: true } };
  return pageMetadata({
    title: p.seo?.title || p.title,
    description: p.seo?.description || p.shortDescription || p.description,
    path: `/producto/${p.slug}`,
    images: (p.images ?? []).slice(0, 4).map((i: any) => i.url),
    imageAlt: p.images?.[0]?.alt || p.title,
  });
}

/** Plain text from the seller's description (it may hold simple HTML/Markdown). */
const plain = (s?: string | null) => (s ?? '').replace(/<[^>]*>/g, ' ').replace(/[*_#`>]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Product structured data (schema.org) so search results can show price, stock, shipping, returns and
 * rating. The API builds it from the same data and settings as the Google Merchant feed (shipping rates,
 * handling/transit days, the marketplace return policy, brand/GTIN/MPN); this page only adds the rating.
 * If the API can't answer, a basic version is built from the product itself.
 */
function productJsonLd(p: any, base: string, api: Record<string, any> | null) {
  const data: Record<string, unknown> = api
    ? { ...api }
    : {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: p.title,
        description: (plain(p.description) || plain(p.shortDescription) || p.title).slice(0, 5000),
        sku: p.variants?.[0]?.sku ?? undefined,
        image: (p.images ?? []).slice(0, 5).map((i: any) => `${base}${i.url}`),
        brand: p.brand?.name ? { '@type': 'Brand', name: p.brand.name } : undefined,
        category: p.category?.name ?? undefined,
        offers: p.price
          ? {
              '@type': 'Offer',
              url: `${base}/producto/${p.slug}`,
              price: String(p.price),
              priceCurrency: p.currency ?? 'USD',
              availability: Number(p.stock) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
              seller: p.seller?.name ? { '@type': 'Organization', name: p.seller.name } : undefined,
            }
          : undefined,
      };
  if (p.reviewCount > 0) data.aggregateRating = { '@type': 'AggregateRating', ratingValue: Number(p.rating).toFixed(1), reviewCount: p.reviewCount };
  // Escape "<" so product text can never close the script tag.
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ldPath = `/products/${encodeURIComponent(slug)}/structured-data`;
  const [p, first, seo] = await Promise.all([
    serverFind<any>(`/products/${encodeURIComponent(slug)}`, 0),
    serverGet<Record<string, any>>(ldPath, 300),
    getSeo(),
  ]);
  if (!p) notFound();
  // The basic fallback lacks shipping and returns (Search Console flags it), so try the API once more first.
  const ld = first ?? (await serverGet<Record<string, any>>(ldPath, 0));
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: productJsonLd(p, seo.base, ld) }} />
      <ProductDetail key={p.id} initial={p} />
    </>
  );
}
