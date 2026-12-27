import Link from 'next/link';
import { ArrowRight, Globe2, Link2, Headphones, LayoutGrid, ShieldCheck, ShoppingCart, Store, Truck } from 'lucide-react';
import { serverGet } from '@/lib/server-api';
import { rotateHome } from '@/lib/home-rotation';
import { Recommendations } from '@/components/shop/recommendations';
import { ProductGrid } from '@/components/shop/product-card';
import { HeroMarquee } from '@/components/shop/hero-marquee';
import { getServerLocale, getT } from '@/lib/i18n/server';
import { SectionHeading, StoreCards } from '@/components/shop/home-blocks';
import { PriceRanges, RecentlyViewed } from '@/components/shop/home-client';
import { CategoryIcon } from '@/components/shop/category-icon';
import { SiteSearch } from '@/components/shop/site-search';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/misc';

export const revalidate = 30;

/** Product cards on the home page sit closer together than in the catalog. */
const HOME_GAP = 'gap-2 md:gap-2.5';
const HOME_GRID = `grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 ${HOME_GAP}`;

/** Default hero wording (Spanish source text, translated with t); the admin's own text replaces it per language. */
const HERO_DEFAULTS = {
  badge: 'Un carrito único para tus compras internacionales',
  title: 'Compra en tiendas de todo el mundo y recíbelo en tu puerta',
  subtitle: 'Explora productos seleccionados de tiendas registradas, con el costo de envío antes de pagar, seguimiento paso a paso e impuestos claros desde el primer momento.',
  shopLabel: 'Comprar ahora',
  sellLabel: 'Vender en NexovaX',
  shareLabel: 'Comparte y gana',
} as const;

/**
 * Default wording that must differ from the shared translation of the Spanish source: «Comprar ahora» is «Buy now» on
 * the product page, but the hero button opens the catalog, so English reads «Shop now». The admin text still wins.
 */
const HERO_LOCALE_DEFAULTS: Partial<Record<keyof typeof HERO_DEFAULTS, Partial<Record<string, string>>>> = {
  shopLabel: { en: 'Shop now' },
};

/** Colours the admin can pick for the «Comparte y gana» button (Admin → Portada). */
const SHARE_TONE: Record<string, string> = {
  pink: 'bg-pink-600 text-white hover:bg-pink-700',
  accent: 'bg-accent-500 text-brand-950 hover:bg-accent-600',
  brand: 'bg-brand-800 text-white hover:bg-brand-900',
};

/**
 * Landing hero (Admin → Configuración → Portada). The chosen products slide to the left on the right-hand side and
 * pass under the text, fading out as they reach it. `fallback` feeds the strip when the API predates the hero
 * setting (no `hero` in /home).
 */
async function Hero({ hero, fallback }: { hero?: any; fallback: any[] }) {
  const t = await getT();
  const locale = await getServerLocale();
  const pick = (field: keyof typeof HERO_DEFAULTS) =>
    ({ es: hero?.[field], en: hero?.[`${field}En`], fr: hero?.[`${field}Fr`], ht: hero?.[`${field}Ht`], pt: hero?.[`${field}Pt`] } as Record<string, string | undefined>)[locale]?.trim() ||
    HERO_LOCALE_DEFAULTS[field]?.[locale] ||
    t(HERO_DEFAULTS[field]);
  const items: any[] = hero ? hero.items ?? [] : fallback;
  return (
    <section className="relative overflow-hidden bg-gradient-to-br from-white via-brand-50 to-brand-100">
      <div className="absolute -right-24 -top-32 size-[420px] rounded-full bg-brand-200/50 blur-3xl" />
      {/* Wide screens: the strip fills the right of the hero and runs under the text, faint there so the text stays
          readable, and in full where the text ends. */}
      <HeroMarquee
        items={items}
        className="absolute inset-y-0 right-0 hidden w-[78%] items-center lg:flex [mask-image:linear-gradient(to_right,transparent,rgb(0_0_0/0.18)_30%,#000_52%)]"
        imageClassName="size-36 xl:size-40"
      />
      {/* This layer spans the whole hero above the strip: clicks go through it to the photos, except on the text. */}
      <div className="pointer-events-none relative mx-auto max-w-[1400px] px-4 py-5 lg:px-8 lg:py-8">
        <div className="pointer-events-auto relative z-10 lg:max-w-[50%]">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-accent-50 px-2.5 py-1 text-xs font-semibold text-accent-700">
            <Globe2 className="size-3.5" /> {pick('badge')}
          </span>
          <h1 className="mt-2.5 text-xl font-extrabold leading-tight tracking-tight text-balance text-brand-950 sm:text-[26px]">{pick('title')}</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">{pick('subtitle')}</p>
          {/* Phones: buy and sell side by side, «Comparte y gana» full width below; wider screens: one row. */}
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-center" data-hero-buttons>
            <Button asChild className="min-w-0">
              <Link href="/catalogo" data-hero-shop><ShoppingCart /> <span className="truncate">{pick('shopLabel')}</span></Link>
            </Button>
            <Button asChild className="min-w-0 bg-accent-500 text-brand-950 hover:bg-accent-600">
              <Link href="/vende-en-nexovax" data-hero-sell><Store /> <span className="truncate">{pick('sellLabel')}</span></Link>
            </Button>
            {hero?.shareEnabled !== false && (
              <Button asChild className={`col-span-2 min-w-0 ${SHARE_TONE[hero?.shareTone] ?? SHARE_TONE.pink}`}>
                <Link href="/comparte-y-gana" data-hero-share><Link2 /> <span className="truncate">{pick('shareLabel')}</span></Link>
              </Button>
            )}
          </div>
        </div>
      </div>
      {/* Small screens: the same strip below the buttons, fading at both edges. */}
      <HeroMarquee
        items={items}
        className="relative -mt-1 pb-3 lg:hidden [mask-image:linear-gradient(to_right,transparent,#000_12%,#000_88%,transparent)]"
        imageClassName="size-24 sm:size-28"
      />
    </section>
  );
}

/** Default title of each section (Spanish source text, translated with t). */
const DEFAULT_TITLES: Record<string, string> = {
  search: '¿Qué estás buscando?',
  categories: 'Explora por categorías',
  flash_deals: 'Ofertas relámpago',
  best_sellers: 'Más vendidos',
  featured: 'Productos destacados',
  new_arrivals: 'Novedades',
  recently_viewed: 'Vistos recientemente',
  deals: 'Ofertas de la semana',
  category_rows: 'Lo mejor en {category}',
  top_stores: 'Tiendas destacadas',
  preorders: 'Próximamente',
  price_ranges: 'Por rango de precio',
  seller_banner: '¿Tienes una marca o tienda? Llega a compradores globales',
  guarantees: 'Tu compra, respaldada de principio a fin',
};

/** Layout of API builds that don't send `sections` yet: the four sections the home page always had. */
function legacySections(data: any) {
  return [
    { key: 'search' },
    { key: 'recommended', limit: 12 },
    ...(data?.featuredEnabled !== false ? [{ key: 'featured', limit: 12, items: data?.featured ?? [] }] : []),
    { key: 'deals', limit: 6, items: data?.deals ?? [] },
    { key: 'seller_banner' },
    { key: 'guarantees' },
  ];
}

const SECTION = 'mt-7 lg:mt-9';

/**
 * API builds from before the search section: the search box takes the category tiles' place (the API does the
 * same with layouts saved before it existed), so the home page never goes without it.
 */
function withSearch(sections: any[], apiKnowsSearch: boolean) {
  if (apiKnowsSearch || sections.some((s) => s.key === 'search')) return sections;
  const at = sections.findIndex((s) => s.key === 'categories');
  const out = sections.filter((s) => s.key !== 'categories');
  out.splice(at >= 0 ? at : 0, 0, { key: 'search' });
  return out;
}

export default async function HomePage() {
  const t = await getT();
  const locale = await getServerLocale();
  const [home, cfg] = await Promise.all([serverGet<any>('/home', 30), serverGet<{ storeDirectory?: boolean }>('/config/public', 60)]);
  // The products of this visit: the newest first, the rest change every time (Admin → Configuración → Portada).
  const data = rotateHome(home);
  // «Ver todas las tiendas» only when the public store directory is on (Admin → Configuración → General → Opciones).
  const storeDirectory = cfg?.storeDirectory === true;
  const categories = data?.categories ?? [];
  const featured = data?.featured ?? [];
  const sections: any[] = withSearch(data?.sections ?? legacySections(data), typeof data?.searchSection === 'boolean');
  /** Admin title for the visitor's language, else the default title translated. */
  const titleOf = (s: any, vars?: Record<string, string>) => {
    const custom = { es: s.title, en: s.titleEn, fr: s.titleFr, ht: s.titleHt, pt: s.titlePt }[locale]?.trim();
    const raw = custom || t(DEFAULT_TITLES[s.key] ?? '', vars);
    return vars ? raw.replace(/\{(\w+)\}/g, (m: string, k: string) => vars[k] ?? m) : raw;
  };
  const productRow = (s: any, opts: { subtitle?: string; href?: string; link?: string; extra?: React.ReactNode }) =>
    s.items?.length ? (
      <section key={s.key} className={SECTION} data-home-section={s.key}>
        <SectionHeading title={titleOf(s)} subtitle={opts.subtitle} href={opts.href} linkLabel={opts.link} extra={opts.extra} />
        <ProductGrid items={s.items} showAddToCart gap={HOME_GAP} />
      </section>
    ) : null;

  const render = (s: any) => {
    switch (s.key) {
      case 'search':
        return (
          // No panel around it: just the title and the box, close to the hero and to the next section.
          <section key={s.key} className="mt-4 -mb-3 text-center lg:mt-5 lg:-mb-4" data-home-section={s.key}>
            <h2 className="text-lg font-extrabold text-brand-950 sm:text-2xl">{titleOf(s)}</h2>
            <SiteSearch size="lg" className="mx-auto mt-3 max-w-3xl text-left" />
          </section>
        );
      case 'categories':
        return categories.length ? (
          <section key={s.key} className={SECTION} data-home-section={s.key}>
            <SectionHeading title={titleOf(s)} href="/catalogo" linkLabel={t('Ver todas las categorías')} />
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-10">
              {categories.slice(0, s.limit ?? 9).map((c: any) => (
                <Link key={c.id} href={`/catalogo/categorias/${c.slug}`} className="card flex flex-col items-center gap-2 px-2 py-4 text-center transition hover:-translate-y-0.5 hover:border-brand-200">
                  <CategoryIcon slug={c.slug} className="size-8 text-brand-600" strokeWidth={1.6} />
                  <span className="line-clamp-1 text-sm font-semibold">{t(c.name)}</span>
                </Link>
              ))}
              <Link href="/catalogo" className="card flex flex-col items-center gap-2 px-2 py-4 text-center transition hover:-translate-y-0.5">
                <LayoutGrid className="size-8 text-brand-600" strokeWidth={1.6} />
                <span className="text-sm font-semibold">{t('Más categorías')}</span>
              </Link>
            </div>
          </section>
        ) : null;
      case 'recommended': {
        const custom = { es: s.title, en: s.titleEn, fr: s.titleFr, ht: s.titleHt, pt: s.titlePt }[locale]?.trim();
        return <Recommendations key={s.key} context="home" limit={s.limit ?? 12} title={custom || undefined} className={SECTION} reserveSpace showAddToCart gridClassName={HOME_GRID} />;
      }
      case 'flash_deals':
        return productRow(s, { subtitle: t('Rebajas de las tiendas por tiempo limitado: el precio vuelve a la normalidad al terminar la cuenta'), href: '/catalogo?flash=true', link: t('Ver todo') });
      case 'best_sellers':
        return productRow(s, { subtitle: t('Lo más comprado en los últimos {n} días', { n: s.days ?? 30 }), href: '/catalogo?sort=best_selling', link: t('Ver todo') });
      case 'featured':
        return s.items?.length ? productRow(s, { href: '/catalogo', link: t('Ver más productos') }) : null;
      case 'new_arrivals':
        return productRow(s, { subtitle: t('Recién publicados por las tiendas'), href: '/catalogo?sort=newest', link: t('Ver todo') });
      case 'recently_viewed': {
        const custom = { es: s.title, en: s.titleEn, fr: s.titleFr, ht: s.titleHt, pt: s.titlePt }[locale]?.trim();
        return <RecentlyViewed key={s.key} title={custom || undefined} limit={s.limit ?? 12} gap={HOME_GAP} className={SECTION} />;
      }
      case 'deals':
        return productRow(s, { href: '/catalogo?onSale=true', link: t('Ver ofertas') });
      case 'category_rows':
        return s.rows?.length ? (
          <div key={s.key} data-home-section={s.key}>
            {s.rows.map((r: any) => (
              <section key={r.category.id} className={SECTION}>
                <SectionHeading title={titleOf(s, { category: t(r.category.name) })} href={`/catalogo/categorias/${r.category.slug}`} linkLabel={t('Ver todo')} />
                <ProductGrid items={r.items} showAddToCart gap={HOME_GAP} />
              </section>
            ))}
          </div>
        ) : null;
      case 'top_stores':
        return s.stores?.length ? (
          <section key={s.key} className={SECTION} data-home-section={s.key}>
            <SectionHeading title={titleOf(s)} subtitle={t('Vendedores con las mejores valoraciones')} href={storeDirectory ? '/vendedores' : undefined} linkLabel={storeDirectory ? t('Ver todas las tiendas') : undefined} />
            <StoreCards stores={s.stores} labels={{ products: (n) => t('{n} productos', { n }), noReviews: t('Sin valoraciones'), identity: t('Identidad verificada'), payout: t('Cobro verificado') }} />
          </section>
        ) : null;
      case 'preorders':
        return productRow(s, { subtitle: t('Resérvalos antes de que lleguen'), href: '/catalogo?preorder=true', link: t('Ver todo') });
      case 'price_ranges': {
        const custom = { es: s.title, en: s.titleEn, fr: s.titleFr, ht: s.titleHt, pt: s.titlePt }[locale]?.trim();
        return s.ranges?.length ? <PriceRanges key={s.key} title={custom || undefined} ranges={s.ranges} gap={HOME_GAP} className={SECTION} /> : null;
      }
      case 'seller_banner':
        return (
          <section key={s.key} className={SECTION}>
            <Link href="/vende-en-nexovax" className="card relative flex flex-col items-start gap-5 overflow-hidden bg-gradient-to-r from-brand-50 to-white p-6 transition hover:shadow-lg sm:flex-row sm:items-center" data-seller-banner>
              <div className="grid size-16 shrink-0 place-items-center rounded-2xl bg-white text-brand-600 shadow-sm"><Store className="size-8" /></div>
              <div className="flex-1">
                <h3 className="text-xl font-extrabold">{titleOf(s)}</h3>
                <p className="mt-1 text-sm text-muted">{t('Abre tu espacio en minutos, gestiona tus envíos internacionales desde un solo panel y vende sin complicaciones técnicas.')}</p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white">{t('Empezar a vender')} <ArrowRight className="size-4" /></span>
            </Link>
          </section>
        );
      case 'guarantees':
        return (
          <section key={s.key} className={SECTION} data-guarantees>
            <div className="mb-4 max-w-3xl">
              <h2 className="text-2xl font-extrabold">{titleOf(s)}</h2>
              <p className="mt-1 text-muted">{t('Comprar fuera de tu país no debería ser complicado. Nosotros nos encargamos de que todo sea transparente.')}</p>
            </div>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[
                [Truck, 'Costos claros sin sorpresas', 'Visualiza el costo de envío e impuestos antes de pagar, con seguimiento por USPS, UPS, DHL, entre otros.'],
                [ShieldCheck, 'Protección al comprador', 'Si tu pedido no llega o es distinto a lo descrito, nuestro equipo interviene para reembolsar tu dinero.'],
                [Store, 'Tiendas registradas', 'Cada tienda se registra en el marketplace, sus reseñas son públicas y verificamos su cuenta de cobro antes de pagarle. Sus insignias indican solo lo que comprobamos.'],
                [Headphones, 'Atención cercana en tu idioma', '¿Tienes dudas con un pedido o una devolución? Te acompañamos en 5 idiomas en cada paso.'],
              ].map(([Icon, title, d]: any) => (
                <div key={title} className="flex items-start gap-3">
                  <Icon className="size-9 shrink-0 text-brand-600" strokeWidth={1.6} />
                  <div>
                    <p className="font-bold">{t(title)}</p>
                    <p className="text-sm text-muted">{t(d)}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <Hero hero={data?.hero} fallback={featured.length ? featured : data?.popular ?? data?.newest ?? []} />
      <div className="mx-auto max-w-[1400px] px-4 lg:px-8">
        {sections.map(render)}
        {!sections.some((s) => s.items?.length || s.rows?.length || s.ranges?.length) && !categories.length && (
          <div className={`${SECTION} card`}><Empty title={t('Pronto verás productos aquí')} description={t('Los vendedores están preparando su catálogo.')} /></div>
        )}
      </div>
    </>
  );
}
