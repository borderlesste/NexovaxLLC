import { DEFAULT_STORE_LOCATIONS, normalizeStoreLocations, StoreLocationsSettings } from '../shipping/store-locations';
import { DEFAULT_STORE_PICKUP, normalizeStorePickup, StorePickupSettings } from '../shipping/store-pickup';
import { DEFAULT_SECURITY_CONTROLS, normalizeSecurityControls, SecurityControls } from '../common/security-controls';
import { DEFAULT_RECRUITMENT_KIT, normalizeRecruitmentKit, RecruitmentKit } from '../admin/recruitment-kit';
import { CapacitySettings, DEFAULT_CAPACITY, normalizeCapacity } from '../capacity/capacity-settings';
import { DEFAULT_SEARCH_ANALYTICS, normalizeSearchAnalytics, SearchAnalyticsSettings } from '../common/search-analytics-settings';
import { Locale, setMailRuntime } from '../mail/mail.templates';
import { DEFAULT_MONCASH, MoncashSettings, normalizeMoncash } from '../payments/moncash-settings';
import { Injectable } from '@nestjs/common';
import { DbService, Queryable } from '../db/db.service';
import { badRequest, conflict } from '../common/errors';
import { defaultHomeLayout, HomeLayout, normalizeHomeLayout } from '../catalog/home-layout';
import { DEFAULT_PRODUCT_TRANSLATION, normalizeProductTranslation, ProductTranslationSettings } from '../catalog/product-translation-settings';
import { DEFAULT_PRODUCT_AI, normalizeProductAi, ProductAiSettings } from '../catalog/product-ai-settings';
import { DEFAULT_FX_RATES, FxRateSettings, normalizeFxRates } from '../fx/fx-settings';
import { DEFAULT_RECEIPT_TAX_ID, normalizeReceiptTaxId, ReceiptTaxIdSettings } from '../orders/receipt-tax-id';
import { DEFAULT_SELLER_BALANCE, normalizeSellerBalance, SellerBalanceSettings } from '../seller/seller-balance-settings';
import { DEFAULT_PAYOUT_REJECTION_REASONS, normalizePayoutRejectionReasons, PayoutRejectionReason } from '../admin/payout-rejection-reasons';
import { AffiliatePayoutSettings, DEFAULT_AFFILIATE_PAYOUTS, normalizeAffiliatePayouts } from '../promotions/affiliate-payout-settings';
import { DEFAULT_HUB_DELIVERY, HubDeliverySettings, normalizeHubDelivery } from '../hubs/hub-delivery';
import { DEFAULT_HUB_MONEY, hubLaunchReady, HubMoneySettings, normalizeHubMoney } from '../hubs/hub-money';
import { DEFAULT_HUB_PROGRAM, HubProgramSettings, normalizeHubProgram } from '../hubs/hub-program';
import { DEFAULT_TAX_FORMS, normalizeTaxForms, TaxFormsSettings } from '../seller/tax-forms-settings';
import { CommissionInvoiceSettings, DEFAULT_COMMISSION_INVOICES, normalizeCommissionInvoices } from '../admin/commission-invoice-settings';
import { DEFAULT_PAYOUT_BATCHES, normalizePayoutBatches, PayoutBatchSettings } from '../admin/payout-batch-settings';
import { DEFAULT_PERIOD_CLOSE, normalizePeriodClose, PeriodCloseSettings } from '../admin/period-close-settings';
import { DEFAULT_ROLLING_RESERVE, normalizeRollingReserve, RollingReserveSettings } from '../seller/rolling-reserve-settings';

export interface ShippingRate {
  code: string;
  name: string;
  description: string;
  amount: number;
  estimated_days: number;
  requires_address: boolean;
  /**
   * Where the rate applies (default ANY): DOMESTIC = same country as the store,
   * INTERNATIONAL = another country, COUNTRIES = only the listed destinations
   * (optionally only some states/provinces when a single country is listed).
   */
  zone?: 'ANY' | 'DOMESTIC' | 'INTERNATIONAL' | 'COUNTRIES';
  countries?: string[];
  regions?: string[];
}

/** True when a marketplace flat rate covers the route. */
export function rateCoversRoute(r: ShippingRate, originCountry: string | null | undefined, dest: { country_code: string; region?: string | null } | null) {
  const zone = r.zone ?? 'ANY';
  if (zone === 'ANY') return true;
  if (!dest) return zone !== 'COUNTRIES' || !!r.countries?.length; // no address yet: show it as an estimate
  const to = dest.country_code.toUpperCase();
  if (zone === 'DOMESTIC') return !!originCountry && to === originCountry.toUpperCase();
  if (zone === 'INTERNATIONAL') return !!originCountry && to !== originCountry.toUpperCase();
  if (!(r.countries ?? []).map((c) => c.toUpperCase()).includes(to)) return false;
  if (r.regions?.length && (r.countries ?? []).length === 1) {
    const reg = (dest.region ?? '').trim().toLowerCase();
    return r.regions.some((x) => x.trim().toLowerCase() === reg);
  }
  return true;
}

export interface BankTransferSettings {
  enabled: boolean;
  bank_name: string;
  account_holder: string;
  account_number: string;
  routing_or_swift?: string | null;
  iban?: string | null;
  /** Text for the buyer: Spanish, plus one optional field per UI language (empty = Spanish). */
  instructions: string;
  instructionsEn?: string; instructionsFr?: string; instructionsHt?: string; instructionsPt?: string;
}

export interface HelpFaq { q: string; a: string; qEn?: string; aEn?: string; qFr?: string; aFr?: string; qHt?: string; aHt?: string; qPt?: string; aPt?: string }
export interface HelpSection { title: string; body: string; titleEn?: string; bodyEn?: string; titleFr?: string; bodyFr?: string; titleHt?: string; bodyHt?: string; titlePt?: string; bodyPt?: string }
export interface HelpCommissions { body: string; bodyEn?: string; bodyFr?: string; bodyHt?: string; bodyPt?: string; showRate: boolean; showPayoutMinimum: boolean }
export type SocialNetwork = 'facebook' | 'instagram' | 'youtube' | 'x' | 'tiktok' | 'linkedin' | 'whatsapp' | 'pinterest';
export interface SocialLink { network: SocialNetwork; url: string }

/** Site-wide SEO defaults (Admin → Configuración → SEO). Empty fields fall back as documented per field. */
export interface SeoSettings {
  /** og:site_name and the title suffix; empty → marketplace.name. */
  siteName: string;
  /** Home page title next to the site name (es + optional translations). */
  title: string; titleEn?: string; titleFr?: string; titleHt?: string; titlePt?: string;
  /** Title of every other page; %s is the page title. Empty → "%s · {siteName}". */
  titleTemplate: string;
  description: string; descriptionEn?: string; descriptionFr?: string; descriptionHt?: string; descriptionPt?: string;
  keywords: string;
  /** Public origin for canonical links, Open Graph URLs and the sitemap; empty → the web's env (NEXT_PUBLIC_SITE_URL). */
  canonicalUrl: string;
  /** Default share image (1200×630) for pages without their own. */
  ogImage: string;
  ogImageAlt: string;
  /** @handle of the marketplace on X/Twitter (twitter:site). */
  twitterHandle: string;
  twitterCard: 'summary_large_image' | 'summary';
  googleVerification: string;
  bingVerification: string;
  /** Asks search engines not to index the site (staging copies, pre-launch). */
  noindex: boolean;
}

/** Delivery-country context (NX-GEO-001): how the browsing destination is suggested. */
export interface GeoDeliverySettings {
  /** Use the country the hosting edge estimates from the visitor's IP (never the IP itself). */
  ipDetection: boolean;
  /** Show the "Enviar a" selector in the store header. */
  showSelector: boolean;
  /** Destinations offered in the selector (ISO alpha-2); empty = every country in the catalog. */
  countries: string[];
  /** Days a store's past live carrier quote to a country counts as proof the route works ("Disponible"). */
  laneHistoryDays?: number;
}

/** Google integrations (Admin → Configuración → Google): GA4 and the Merchant Center product feed. */
export interface GoogleSettings {
  /** Measures visits and e-commerce events with Google Analytics 4, only after the visitor accepts analytics cookies. */
  ga4Enabled: boolean;
  /** GA4 web stream measurement ID (G-XXXXXXXXXX). */
  ga4MeasurementId: string;
  /** Publishes the product feed at /feeds/google-merchant.xml for Merchant Center (free listings and Shopping ads). */
  merchantFeedEnabled: boolean;
  /** Countries whose flat shipping price goes in each item (g:shipping); empty = the marketplace's default country. */
  merchantShippingCountries: string[];
  /** Fallback condition for items whose seller has not specified one. */
  merchantCondition: 'new' | 'used' | 'refurbished';
  /** List out-of-stock products as out_of_stock instead of leaving them out. */
  merchantIncludeOutOfStock: boolean;
  /** Use the store name as brand when a product has no brand. */
  merchantStoreAsBrand: boolean;
  /** Business days stores take to dispatch an order (feed min/max_handling_time, product page handlingTime). */
  merchantHandlingMinDays: number;
  merchantHandlingMaxDays: number;
  /** Days the carrier takes once dispatched (feed min/max_transit_time, product page transitTime). */
  merchantTransitMinDays: number;
  merchantTransitMaxDays: number;
  /**
   * The Merchant Center account is a multi-seller (marketplace) account: each item carries
   * g:external_seller_id. Google converts the account on request; never send it to a normal account.
   */
  merchantMultiSeller: boolean;
  /** What identifies a store to Google: its internal id (never changes) or its public address (slug). */
  merchantSellerIdSource: 'ID' | 'SLUG';
  /** Publish one feed per store at /feeds/google-merchant/<store>.xml (Marketplace advanced account with sub-accounts). */
  merchantPerSellerFeeds: boolean;
  /** Store ids kept out of every feed (e.g. a store whose products Google disapproves). */
  merchantExcludedSellers: string[];
}

/**
 * Company behind the marketplace (Admin → Configuración → Ayuda y redes → Empresa y pie de página).
 * Shown in the footer, /sobre-nosotros and the legal texts. Empty fields are not shown.
 * Texts with En/Fr/Ht/Pt variants fall back to the built-in translation, then to Spanish.
 */
export interface CompanyInfo {
  /** Legal name of the company that operates the marketplace (e.g. "NEXOVAX LLC"). */
  legalName: string;
  /** Where it is organized and whose laws govern the terms (e.g. "Pensilvania, Estados Unidos"). */
  jurisdiction: string;
  /** Registered business address. */
  address: string;
  /** Business registration number (state entity number), when the company wants to show it. */
  registrationNumber: string;
  /** Tax ID of the operating company (EIN, NIF, RFC, RNC…), when it wants to show it. */
  taxId?: string;
  /** Legal representative / managing member. */
  legalRepresentative?: string;
  phone: string;
  /** Support hours, e.g. "Lunes a viernes, 9:00–18:00 (hora del Este, EE. UU.)". */
  supportHours: string; supportHoursEn?: string; supportHoursFr?: string; supportHoursHt?: string; supportHoursPt?: string;
  /** Short description under the logo in the footer; empty = the built-in text. */
  footerText: string; footerTextEn?: string; footerTextFr?: string; footerTextHt?: string; footerTextPt?: string;
}

export interface CatalogListingSettings {
  /** Products per page in /catalogo, category pages and search results (CATALOG_PAGE_SIZE_MIN..MAX). */
  pageSize: number;
  /**
   * How product photos sit in product cards (catalog, home, search, related, favorites):
   * COVER (default) fills the card, centered, trimming the edges if the proportion differs; CONTAIN shows
   * the whole photo on white. Never stretched either way.
   */
  imageFit: CatalogImageFit;
  /**
   * Photo guide shown to sellers in the product editor: the recommended size (its proportion is the
   * suggested width:height) and the minimum below which the editor warns of a low-resolution photo.
   * Pixels, CATALOG_IMAGE_PX_MIN..MAX; the minimum cannot exceed the recommended size.
   */
  imageGuide: { recommendedWidth: number; recommendedHeight: number; minWidth: number; minHeight: number };
  /**
   * Before upload, the seller's browser converts product photos to WebP and scales them down so the
   * longest side is at most maxSide px (never up). quality is 50..100. Off = photos go up as they are.
   */
  imageCompression: { enabled: boolean; maxSide: number; quality: number };
  /**
   * One video per product (MP4, WebM or MOV): off/on, longest duration in seconds and largest file in MB
   * (PRODUCT_VIDEO_SECONDS / PRODUCT_VIDEO_MB bounds; the MB ceiling is the bucket's own limit).
   */
  video: ProductVideoSettings;
  /** How the «También te puede interesar» / «Recomendado para ti» strips pick products. */
  recommendations: RecommendationSettings;
  /** Rows per page of the lists in Vendedor → Dashboard, Estadísticas, Inventario, Ofertas relámpago and Estado de cuenta, of the buyer's /cuenta/enlaces (sharedLinkRows) and every other list of the user's account (accountListRows), latest events of an order before «Ver todo» (orderEventRows), the finance and review lists of the admin panel (adminListRows) and the seller lists without a value of their own: products, orders, returns, coupons, payouts, invoices and team (sellerListRows). */
  sellerStats: SellerStatsRows;
}
export interface SellerStatsRows { productRows: number; listRows: number; opportunityChips: number; inventoryRows: number; movementRows: number; flashRows: number; statementRows: number; dashboardStockRows: number; dashboardActivityRows: number; sharedLinkRows: number; orderEventRows: number; adminListRows: number; sellerListRows: number; accountListRows: number }
export const SELLER_STATS_BOUNDS = { productRows: [5, 50], listRows: [3, 50], opportunityChips: [4, 60], inventoryRows: [5, 50], movementRows: [3, 50], flashRows: [5, 50], statementRows: [5, 50], dashboardStockRows: [5, 50], dashboardActivityRows: [5, 50], sharedLinkRows: [5, 50], orderEventRows: [3, 50], adminListRows: [5, 50], sellerListRows: [5, 50], accountListRows: [5, 50] } as const satisfies Record<keyof SellerStatsRows, readonly [number, number]>;
export const SELLER_STATS_DEFAULTS: SellerStatsRows = { productRows: 10, listRows: 5, opportunityChips: 12, inventoryRows: 10, movementRows: 6, flashRows: 10, statementRows: 10, dashboardStockRows: 10, dashboardActivityRows: 10, sharedLinkRows: 10, orderEventRows: 5, adminListRows: 10, sellerListRows: 10, accountListRows: 10 };
const SELLER_STATS_KEYS = Object.keys(SELLER_STATS_DEFAULTS) as (keyof SellerStatsRows)[];
const sellerStatsOk = (k: keyof SellerStatsRows, n: unknown) => Number.isInteger(n) && (n as number) >= SELLER_STATS_BOUNDS[k][0] && (n as number) <= SELLER_STATS_BOUNDS[k][1];
/** Missing or out-of-range values take the default. */
export function normalizeSellerStats(v: any): SellerStatsRows {
  return Object.fromEntries(SELLER_STATS_KEYS.map((k) => [k, sellerStatsOk(k, v?.[k]) ? v[k] : SELLER_STATS_DEFAULTS[k]])) as unknown as SellerStatsRows;
}
/** Problem with the admin's values, or null. */
export function invalidSellerStats(v: any): string | null {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return 'Ajustes de estadísticas del vendedor inválidos.';
  const names: Record<keyof SellerStatsRows, string> = { productRows: 'Filas en «Por producto»', listRows: 'Filas en las demás listas', opportunityChips: 'Búsquedas en «Oportunidades»', inventoryRows: 'Filas en «Inventario»', movementRows: 'Filas en «Movimientos recientes»', flashRows: 'Filas en «Ofertas relámpago»', statementRows: 'Filas en «Estado de cuenta»', dashboardStockRows: 'Filas en «Inventario y disponibilidad»', dashboardActivityRows: 'Filas en «Actividad reciente»', sharedLinkRows: 'Filas en «Mis enlaces»', orderEventRows: 'Eventos en «Historial de eventos»', adminListRows: 'Filas en las listas del administrador', sellerListRows: 'Filas en las listas del vendedor', accountListRows: 'Filas en las listas de la cuenta' };
  for (const k of SELLER_STATS_KEYS)
    if (v[k] != null && !sellerStatsOk(k, v[k])) return `${names[k]}: debe ser un número entero entre ${SELLER_STATS_BOUNDS[k][0]} y ${SELLER_STATS_BOUNDS[k][1]}.`;
  return null;
}
export interface RecommendationSettings {
  /** The shown products are drawn at random (weighted by score) from this many best candidates, so the strip changes between visits. */
  poolSize: number;
  /** Weight of «same category as what is being viewed» relative to «viewed together» (the old fixed value was 0.6). */
  categoryWeight: number;
  /** Two products are related by «viewed together» only when at least this many different people viewed both (nightly model). */
  minCoViewers: number;
  /** On the product page and the cart, products the viewer opened in the last N days score lower (0 = off). */
  seenDays: number;
  /** How much lower, in percent (100 = they only appear when nothing else is left). */
  seenPenalty: number;
}
export const RECO_BOUNDS = {
  poolSize: [4, 48], categoryWeight: [0, 5], minCoViewers: [1, 10], seenDays: [0, 30], seenPenalty: [0, 100],
} as const satisfies Record<keyof RecommendationSettings, readonly [number, number]>;
export const RECO_DEFAULTS: RecommendationSettings = { poolSize: 16, categoryWeight: 1.5, minCoViewers: 2, seenDays: 3, seenPenalty: 70 };
/** Admin-saved values clamped to their bounds; missing or broken values take the default. */
export function normalizeRecommendations(v: any): RecommendationSettings {
  const out: any = {};
  for (const k of Object.keys(RECO_DEFAULTS) as (keyof RecommendationSettings)[]) {
    const n = Number(v?.[k]);
    const [lo, hi] = RECO_BOUNDS[k];
    out[k] = Number.isFinite(n) && v?.[k] !== '' && v?.[k] != null ? Math.min(Math.max(k === 'categoryWeight' ? Math.round(n * 10) / 10 : Math.round(n), lo), hi) : RECO_DEFAULTS[k];
  }
  return out;
}
/** Problem with an admin's recommendation settings (out of bounds or not a number), or null. */
export function invalidRecommendations(v: any): string | null {
  if (v == null) return null;
  if (typeof v !== 'object') return 'Ajustes de recomendaciones inválidos.';
  const names: Record<keyof RecommendationSettings, string> = {
    poolSize: 'Candidatos entre los que se elige', categoryWeight: 'Peso de la misma categoría', minCoViewers: 'Personas mínimas para relacionar dos productos',
    seenDays: 'Días que cuenta lo ya visto', seenPenalty: 'Rebaja de lo ya visto',
  };
  for (const k of Object.keys(RECO_DEFAULTS) as (keyof RecommendationSettings)[]) {
    if (v[k] == null) continue;
    const n = v[k];
    const [lo, hi] = RECO_BOUNDS[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < lo || n > hi || (k !== 'categoryWeight' && !Number.isInteger(n)))
      return `${names[k]}: debe ser un número${k === 'categoryWeight' ? '' : ' entero'} entre ${lo} y ${hi}.`;
  }
  return null;
}
export interface ProductVideoSettings { enabled: boolean; maxSeconds: number; maxMb: number }
export const PRODUCT_VIDEO_SECONDS = [5, 300] as const;
/** The upper bound matches the file size limit of the nx-product-videos bucket (migration 20261221010000). */
export const PRODUCT_VIDEO_MB = [1, 100] as const;
export const PRODUCT_VIDEO_DEFAULTS: ProductVideoSettings = { enabled: true, maxSeconds: 60, maxMb: 50 };
export function normalizeProductVideo(v: any): ProductVideoSettings {
  const d = PRODUCT_VIDEO_DEFAULTS;
  const int = (x: unknown, [lo, hi]: readonly [number, number], def: number) => (Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi ? (x as number) : def);
  return {
    enabled: typeof v?.enabled === 'boolean' ? v.enabled : d.enabled,
    maxSeconds: int(v?.maxSeconds, PRODUCT_VIDEO_SECONDS, d.maxSeconds),
    maxMb: int(v?.maxMb, PRODUCT_VIDEO_MB, d.maxMb),
  };
}
export function invalidProductVideo(v: any): string | null {
  if (v == null) return null;
  if (typeof v !== 'object' || typeof v.enabled !== 'boolean') return 'Video del producto: valor inválido.';
  const ok = (x: unknown, [lo, hi]: readonly [number, number]) => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
  if (!ok(v.maxSeconds, PRODUCT_VIDEO_SECONDS)) return `Video del producto: la duración máxima debe ser un número entero entre ${PRODUCT_VIDEO_SECONDS[0]} y ${PRODUCT_VIDEO_SECONDS[1]} segundos.`;
  if (!ok(v.maxMb, PRODUCT_VIDEO_MB)) return `Video del producto: el tamaño máximo debe ser un número entero entre ${PRODUCT_VIDEO_MB[0]} y ${PRODUCT_VIDEO_MB[1]} MB.`;
  return null;
}
export const CATALOG_IMAGE_PX_MIN = 100;
export const CATALOG_IMAGE_PX_MAX = 6000;
export const CATALOG_IMAGE_FITS = ['CONTAIN', 'COVER'] as const;
export type CatalogImageFit = (typeof CATALOG_IMAGE_FITS)[number];
/** Bounds of catalog.listing.pageSize; the max is also the API cap for ?pageSize on /products. */
export const CATALOG_PAGE_SIZE_MIN = 4;
export const CATALOG_PAGE_SIZE_MAX = 60;

export interface PlatformSettings {
  'marketplace.name': string;
  'marketplace.base_url': string;
  'marketplace.support_email': string;
  'marketplace.currency': string;
  'marketplace.locale': string;
  'marketplace.default_country': string;
  'shipping.rates': ShippingRate[];
  'shipping.shippo_enabled': boolean;
  /** Store pickup: days to collect, reminder and extra time (Admin → Configuración → Envíos). */
  'shipping.pickup': StorePickupSettings;
  /** Several addresses per store, each with its own stock (Admin → Configuración → Envíos). */
  'shipping.locations': StoreLocationsSettings;
  'payments.bank_transfer': BankTransferSettings;
  /** MonCash at checkout and MonCash / NatCash as payout methods (Admin → Configuración → Pagos). */
  'payments.moncash': MoncashSettings;
  'features.featured_products': boolean;
  'features.seller_registration': boolean;
  'features.mandatory_moderation': boolean;
  'features.email_notifications': boolean;
  /** Only administrators can use the marketplace while it is on. */
  'features.maintenance_mode': boolean;
  /** First visit without a saved language: use the browser's language when it is one of the four supported. */
  'features.browser_language': boolean;
  /** Staff (support, moderators, admins) must verify an authenticator code to use the team panel. */
  'features.mfa_staff_required': boolean;
  /** Store owners must verify an authenticator code to manage payout accounts and withdrawals. */
  'features.mfa_seller_payouts_required': boolean;
  /** Daily notice (bell + e-mail) to each store owner listing variants at or below their «Stock mínimo». */
  'features.low_stock_notices': boolean;
  /** Followers of a store get a notice (bell + e-mail, at most one per store and day) when it publishes a new product. */
  'features.follower_new_product_notices': boolean;
  /** Public store directory (/vendedores) and every link to it (menu, footer, home, breadcrumbs). Store pages always work. */
  'features.store_directory': boolean;
  /** Seller panel and «new sale» e-mail show the platform commission (amount and %). Off = sellers see sales and net only. */
  'features.seller_commission_breakdown': boolean;
  'help.faq': HelpFaq[];
  'help.sellers': { sections: HelpSection[] };
  'help.commissions': HelpCommissions;
  'social.links': SocialLink[];
  'seo.defaults': SeoSettings;
  'geo.delivery': GeoDeliverySettings;
  'google.integrations': GoogleSettings;
  'company.info': CompanyInfo;
  /** Home page sections: order, on/off, titles and item counts (Admin → Configuración → Portada). */
  'home.layout': HomeLayout;
  /** Public catalog listings (/catalogo, categories, search): products per page. */
  'catalog.listing': CatalogListingSettings;
  /** Automatic translation of product texts into the marketplace languages (Admin → Configuración → General). */
  'catalog.translation': ProductTranslationSettings;
  /** AI assistant of the seller product editor: suggests the listing from the photos (Admin → Configuración → General). */
  'catalog.ai_assistant': ProductAiSettings;
  /** Daily exchange rates for showing prices in the buyer's currency (Admin → Configuración → Monedas). */
  'fx.rates': FxRateSettings;
  /** Seller entity types whose tax ID is printed on buyers' receipts (businesses only). */
  'receipts.seller_tax_id': ReceiptTaxIdSettings;
  /** Tunable security controls (payout hold, bank-transfer reservations, recovery e-mails). */
  'security.controls': SecurityControls;
  /** Search analytics for the admin (Admin → Búsquedas): on/off, retention, ignored words, report sizes. */
  'search.analytics': SearchAnalyticsSettings;
  /** Thresholds, alerts and plan limits of Admin → Capacidad. */
  'platform.capacity': CapacitySettings;
  /** Seller recruitment kit (Admin → Captación): channels and links, message templates, report rules. */
  'recruitment.kit': RecruitmentKit;
  /** Store balances: automatic debt recovery and manual adjustments (Admin → Configuración → Comisiones). */
  'finance.seller_balance': SellerBalanceSettings;
  'finance.tax_forms': TaxFormsSettings;
  'finance.rolling_reserve': RollingReserveSettings;
  'finance.period_close': PeriodCloseSettings;
  'finance.commission_invoices': CommissionInvoiceSettings;
  'finance.payout_batches': PayoutBatchSettings;
  /** Smallest amount paid to an affiliate (Admin → Configuración → Comisiones → Pagos a afiliados). */
  'finance.affiliate_payouts': AffiliatePayoutSettings;
  /** Causes to choose from when a payout method is rejected (Admin → Configuración → Comisiones → Motivos de rechazo). */
  'finance.payout_rejection_reasons': PayoutRejectionReason[];
  /** Pickup points: countries open to applications, documents, starting limits, declaration text (Admin → Hubs → Ajustes). */
  'hubs.program': HubProgramSettings;
  'hubs.delivery': HubDeliverySettings;
  /** Hubs: their part of the fee, days of wait, minimum payout, guarantee and launch checks. */
  'hubs.money': HubMoneySettings;
}

const DEFAULTS: PlatformSettings = {
  'marketplace.name': 'NEXOVAX',
  'marketplace.base_url': 'http://localhost:3000',
  'marketplace.support_email': 'soporte@nexovax.com',
  'marketplace.currency': 'USD',
  'marketplace.locale': 'es',
  'marketplace.default_country': 'US',
  'shipping.rates': [],
  'shipping.shippo_enabled': true,
  'shipping.pickup': DEFAULT_STORE_PICKUP,
  'shipping.locations': DEFAULT_STORE_LOCATIONS,
  'payments.bank_transfer': { enabled: false, bank_name: '', account_holder: '', account_number: '', instructions: '' },
  'payments.moncash': DEFAULT_MONCASH,
  'features.featured_products': true,
  'features.seller_registration': true,
  'features.mandatory_moderation': false,
  'features.email_notifications': true,
  'features.maintenance_mode': false,
  'features.browser_language': true,
  'features.mfa_staff_required': true,
  'features.mfa_seller_payouts_required': true,
  'features.low_stock_notices': true,
  'features.follower_new_product_notices': true,
  'features.store_directory': false,
  'features.seller_commission_breakdown': false,
  'help.faq': [
    { q: '¿Cómo compro en NEXOVAX?', a: 'Agrega productos al carrito desde cualquier tienda, ve a "Finalizar compra", elige tu dirección, el método de envío de cada tienda y paga con el método que prefieras.' },
    { q: '¿Qué métodos de pago aceptan?', a: 'En el checkout verás los métodos activos: tarjeta de crédito o débito, transferencia bancaria y PayPal cuando está habilitado. Con transferencia reservamos tu inventario por un tiempo limitado mientras validamos el pago.' },
    { q: '¿Cuánto cuesta el envío?', a: 'Depende del origen de la tienda y de tu dirección. Mostramos tarifas en vivo de transportadoras (USPS, UPS, DHL Express y otras) o las tarifas del marketplace, y el retiro en tienda cuando está disponible.' },
    { q: '¿Hacen envíos internacionales?', a: 'Sí. Las tiendas despachan desde distintos países; en el checkout verás las transportadoras disponibles para tu país. Los envíos internacionales pueden estar sujetos a impuestos y aranceles de importación del país de destino.' },
    { q: '¿Cómo se calculan los impuestos?', a: 'Aplicamos el impuesto al consumo del país de destino (IVA, VAT, GST, ITBIS…) sobre el precio de los productos. Verás el detalle antes de confirmar la compra.' },
    { q: '¿Cómo sigo mi pedido?', a: 'En "Mi cuenta → Mis pedidos" verás el estado, la transportadora, el número de guía y el historial de eventos de cada envío. Los envíos con etiqueta se actualizan automáticamente.' },
    { q: '¿Puedo devolver un producto?', a: 'Sí. Todas las tiendas siguen la misma política de NEXOVAX: solicita la devolución desde tu pedido dentro del plazo indicado en la Política de devoluciones. Si el problema es de la tienda, la tienda paga la etiqueta; si te equivocaste o cambiaste de opinión, pagas el envío de vuelta.' },
    { q: '¿Cómo vendo en NEXOVAX?', a: 'Crea una cuenta y completa el registro de tu tienda con tu país y tu identificación fiscal. Tu tienda queda activa al instante y tus productos se muestran en cuanto los publicas.' },
  ],
  'help.sellers': {
    sections: [
      { title: 'Registra tu tienda', body: 'Crea una cuenta y completa el registro de tu tienda con tu país, tu identificación fiscal y la dirección desde donde despachas. Tu tienda queda activa al instante; solo verificamos tu cuenta de cobro antes de habilitar retiros.' },
      { title: 'Publica tus productos', body: 'Agrega fotos, descripción, atributos, variantes, precio, inventario y medidas del paquete. Al publicar, el producto aparece en el catálogo al instante.' },
      { title: 'Envía tus pedidos', body: 'Compra la etiqueta desde tu panel (se descuenta del envío que pagó el cliente) o despacha por tu cuenta y registra la guía: en ese caso recibes lo que el cliente pagó por el envío.' },
      { title: 'Devoluciones', body: 'Todas las tiendas usan la política de devoluciones de NEXOVAX. Revisa las solicitudes, recibe e inspecciona los productos. Si la devolución se debe a un problema de tu tienda, la etiqueta y el reembolso se descuentan de tu saldo.' },
    ],
  },
  'help.commissions': {
    body: 'La comisión se calcula sobre el valor de los productos, sin envío ni impuestos. Los fondos de cada pedido pasan a tu saldo disponible una vez entregado el pedido y cumplido el periodo de retención, siempre que no tenga una devolución o reclamo abierto; luego puedes solicitar un retiro (o programarlo) a tu cuenta verificada.',
    showRate: true,
    showPayoutMinimum: true,
  },
  'social.links': [],
  'seo.defaults': {
    siteName: '', title: '', titleTemplate: '', description: '', keywords: '', canonicalUrl: '', ogImage: '', ogImageAlt: '',
    twitterHandle: '', twitterCard: 'summary_large_image', googleVerification: '', bingVerification: '', noindex: false,
  },
  'geo.delivery': { ipDetection: true, showSelector: true, countries: [], laneHistoryDays: 90 },
  'google.integrations': {
    ga4Enabled: false, ga4MeasurementId: '', merchantFeedEnabled: false, merchantShippingCountries: [],
    merchantCondition: 'new', merchantIncludeOutOfStock: false, merchantStoreAsBrand: false,
    merchantHandlingMinDays: 1, merchantHandlingMaxDays: 3, merchantTransitMinDays: 3, merchantTransitMaxDays: 7,
    merchantMultiSeller: false, merchantSellerIdSource: 'ID', merchantPerSellerFeeds: false, merchantExcludedSellers: [],
  },
  'company.info': { legalName: '', jurisdiction: '', address: '', registrationNumber: '', taxId: '', legalRepresentative: '', phone: '', supportHours: '', footerText: '' },
  'home.layout': defaultHomeLayout(),
  'catalog.listing': { pageSize: 12, imageFit: 'COVER', imageGuide: { recommendedWidth: 1500, recommendedHeight: 1200, minWidth: 800, minHeight: 640 }, imageCompression: { enabled: true, maxSide: 2000, quality: 85 }, video: PRODUCT_VIDEO_DEFAULTS, recommendations: RECO_DEFAULTS, sellerStats: SELLER_STATS_DEFAULTS },
  'catalog.translation': DEFAULT_PRODUCT_TRANSLATION,
  'catalog.ai_assistant': DEFAULT_PRODUCT_AI,
  'fx.rates': DEFAULT_FX_RATES,
  'receipts.seller_tax_id': DEFAULT_RECEIPT_TAX_ID,
  'security.controls': DEFAULT_SECURITY_CONTROLS,
  'search.analytics': DEFAULT_SEARCH_ANALYTICS,
  'platform.capacity': DEFAULT_CAPACITY,
  'recruitment.kit': DEFAULT_RECRUITMENT_KIT,
  'finance.seller_balance': DEFAULT_SELLER_BALANCE,
  'finance.tax_forms': DEFAULT_TAX_FORMS,
  'finance.rolling_reserve': DEFAULT_ROLLING_RESERVE,
  'finance.period_close': DEFAULT_PERIOD_CLOSE,
  'finance.commission_invoices': DEFAULT_COMMISSION_INVOICES,
  'finance.payout_batches': DEFAULT_PAYOUT_BATCHES,
  'finance.affiliate_payouts': DEFAULT_AFFILIATE_PAYOUTS,
  'finance.payout_rejection_reasons': DEFAULT_PAYOUT_REJECTION_REASONS,
  'hubs.program': DEFAULT_HUB_PROGRAM,
  'hubs.delivery': DEFAULT_HUB_DELIVERY,
  'hubs.money': DEFAULT_HUB_MONEY,
};

/** Reads/writes versioned, typed platform settings (public.system_setting_values). */
@Injectable()
export class SettingsService {
  private cache?: { at: number; value: PlatformSettings };

  constructor(private readonly db: DbService) {}

  /** Loads the settings at start-up so e-mails use them from the first one. */
  async onModuleInit() {
    await this.all().catch(() => undefined);
  }

  async all(client?: Queryable): Promise<PlatformSettings> {
    if (!client && this.cache && Date.now() - this.cache.at < 30_000) return this.cache.value;
    const rows = await this.db.many<{ setting_key: string; value: any }>(
      `select distinct on (setting_key) setting_key, value
         from public.system_setting_values
        where scope_type = 'GLOBAL' and status = 'ACTIVE'
          and (effective_at is null or effective_at <= now())
          and (expires_at is null or expires_at > now())
        order by setting_key, version_number desc`,
      [],
      client,
    );
    const out: any = { ...DEFAULTS };
    for (const r of rows) out[r.setting_key] = r.value;
    out['google.integrations'] = { ...DEFAULTS['google.integrations'], ...(out['google.integrations'] ?? {}) };
    out['company.info'] = { ...DEFAULTS['company.info'], ...(out['company.info'] ?? {}) };
    out['home.layout'] = normalizeHomeLayout(out['home.layout']);
    out['catalog.listing'] = { ...DEFAULTS['catalog.listing'], ...(out['catalog.listing'] ?? {}) };
    if (!(CATALOG_IMAGE_FITS as readonly string[]).includes(out['catalog.listing'].imageFit)) out['catalog.listing'].imageFit = DEFAULTS['catalog.listing'].imageFit;
    out['catalog.listing'].imageGuide = { ...DEFAULTS['catalog.listing'].imageGuide, ...(out['catalog.listing'].imageGuide ?? {}) };
    out['catalog.listing'].imageCompression = { ...DEFAULTS['catalog.listing'].imageCompression, ...(out['catalog.listing'].imageCompression ?? {}) };
    out['catalog.listing'].recommendations = normalizeRecommendations(out['catalog.listing'].recommendations);
    out['catalog.listing'].video = normalizeProductVideo(out['catalog.listing'].video);
    out['catalog.listing'].sellerStats = normalizeSellerStats(out['catalog.listing'].sellerStats);
    out['catalog.translation'] = normalizeProductTranslation(out['catalog.translation']);
    out['catalog.ai_assistant'] = normalizeProductAi(out['catalog.ai_assistant']);
    out['fx.rates'] = normalizeFxRates(out['fx.rates']);
    out['receipts.seller_tax_id'] = normalizeReceiptTaxId(out['receipts.seller_tax_id']);
    out['security.controls'] = normalizeSecurityControls(out['security.controls']);
    out['search.analytics'] = normalizeSearchAnalytics(out['search.analytics']);
    out['platform.capacity'] = normalizeCapacity(out['platform.capacity']);
    out['recruitment.kit'] = normalizeRecruitmentKit(out['recruitment.kit']);
    out['finance.seller_balance'] = normalizeSellerBalance(out['finance.seller_balance']);
    out['finance.tax_forms'] = normalizeTaxForms(out['finance.tax_forms']);
    out['finance.rolling_reserve'] = normalizeRollingReserve(out['finance.rolling_reserve']);
    out['finance.period_close'] = normalizePeriodClose(out['finance.period_close']);
    out['finance.commission_invoices'] = normalizeCommissionInvoices(out['finance.commission_invoices']);
    out['finance.payout_batches'] = normalizePayoutBatches(out['finance.payout_batches']);
    out['finance.affiliate_payouts'] = normalizeAffiliatePayouts(out['finance.affiliate_payouts']);
    out['finance.payout_rejection_reasons'] = normalizePayoutRejectionReasons(out['finance.payout_rejection_reasons']);
    out['shipping.pickup'] = normalizeStorePickup(out['shipping.pickup']);
    out['shipping.locations'] = normalizeStoreLocations(out['shipping.locations']);
    out['payments.moncash'] = normalizeMoncash(out['payments.moncash']);
    out['hubs.program'] = normalizeHubProgram(out['hubs.program']);
    out['hubs.money'] = normalizeHubMoney(out['hubs.money']);
    out['hubs.delivery'] = normalizeHubDelivery(out['hubs.delivery'], hubLaunchReady(out['hubs.money']));
    if (!client) {
      this.cache = { at: Date.now(), value: out };
      setMailRuntime({
        baseUrl: out['marketplace.base_url'] || '', name: out['marketplace.name'] || 'NEXOVAX', supportEmail: out['marketplace.support_email'] || '',
        locale: (['es', 'en', 'fr', 'ht', 'pt'].includes(out['marketplace.locale']) ? out['marketplace.locale'] : 'es') as Locale,
        emailsOn: out['features.email_notifications'] !== false,
      });
    }
    return out;
  }

  async get<K extends keyof PlatformSettings>(key: K, client?: Queryable): Promise<PlatformSettings[K]> {
    return (await this.all(client))[key];
  }

  async currency(client?: Queryable) {
    return (await this.get('marketplace.currency', client)) || 'USD';
  }

  /**
   * Closed months keep the zone they were cut with: with another zone for the next ones, a movement near midnight
   * would fall in two months or in none. Going back to the zone of the closed months is always allowed.
   * Takes the lock of AccountingPeriodsService.close, so a close and this change cannot cross.
   */
  private async assertPeriodTimeZone(timeZone: string, c: Queryable) {
    await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:period-close'))`, [], c);
    if ((await this.get('finance.period_close', c)).timeZone === timeZone) return;
    const closed = await this.db.one(`select 1 as found from public.nx_accounting_periods where status = 'CLOSED' and time_zone <> $1 limit 1`, [timeZone], c);
    if (closed) throw conflict('PERIOD_TIME_ZONE_LOCKED', 'No se puede cambiar la zona horaria del cierre contable mientras haya meses cerrados. Reábrelos primero en Finanzas → Cierre contable, empezando por el último.');
  }

  /** Publishes new versions for every changed key (audited by activate_system_setting_value). */
  async update(actorUserId: string, patch: Partial<PlatformSettings>) {
    const current = await this.all();
    const keys = Object.keys(patch) as (keyof PlatformSettings)[];
    await this.db.tx(async (c) => {
      for (const key of keys) {
        if (!(key in DEFAULTS)) throw badRequest('UNKNOWN_SETTING', `Configuración desconocida: ${key}`);
        const value = key === 'home.layout' ? normalizeHomeLayout(patch[key]) : patch[key];
        if (JSON.stringify(value) === JSON.stringify(current[key])) continue;
        if (key === 'finance.period_close') await this.assertPeriodTimeZone((value as PeriodCloseSettings).timeZone, c);
        const row = await this.db.one<{ id: string }>(
          `insert into public.system_setting_values (setting_key, version_number, scope_type, value, checksum, created_by_user_id)
           values ($1, coalesce((select max(version_number) from public.system_setting_values where setting_key = $1), 0) + 1,
                   'GLOBAL', $2::jsonb, decode(repeat('00', 32), 'hex'), $3)
           returning id`,
          [key, JSON.stringify(value), actorUserId],
          c,
        );
        await this.db.exec(`select public.activate_system_setting_value($1, $2, now())`, [row!.id, actorUserId], c);
      }
    });
    this.cache = undefined;
    return this.all();
  }
}
