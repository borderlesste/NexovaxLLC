'use client';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';

export interface SellerStatsRows { productRows: number; listRows: number; opportunityChips: number; inventoryRows: number; movementRows: number; flashRows: number; statementRows: number; dashboardStockRows: number; dashboardActivityRows: number; sharedLinkRows: number; orderEventRows: number; adminListRows: number; sellerListRows: number; accountListRows: number }
/** Used until the API sends the values of Admin → Configuración → General → Catálogo. */
export const SELLER_STATS_ROWS: SellerStatsRows = { productRows: 10, listRows: 5, opportunityChips: 12, inventoryRows: 10, movementRows: 6, flashRows: 10, statementRows: 10, dashboardStockRows: 10, dashboardActivityRows: 10, sharedLinkRows: 10, orderEventRows: 5, adminListRows: 10, sellerListRows: 10, accountListRows: 10 };

export interface PublicConfig {
  name: string;
  currency: string;
  locale: string;
  defaultCountry: string;
  supportEmail: string;
  liveShippingRates: boolean;
  bankTransfer: boolean;
  /** Payment methods the checkout offers right now. */
  paymentMethods?: { card: boolean; paypal: boolean; bankTransfer: boolean; moncash?: boolean };
  /** Delivery countries where the checkout offers MonCash. */
  moncashCountries?: string[];
  /** Haitian phone accounts people can choose to be paid in: MONCASH, NATCASH. */
  mobileWallets?: string[];
  /** Countries the marketplace delivers to; empty = all. */
  deliveryCountries?: string[];
  sellerRegistration: boolean;
  /** Public store directory (/vendedores) and its links (menu, footer, home, breadcrumbs). */
  storeDirectory?: boolean;
  /** Product cards: CONTAIN (whole photo, never cropped) or COVER (fills the card, may crop). */
  cardImageFit?: 'CONTAIN' | 'COVER';
  /** Seller photo guide: recommended size (and so proportion) and the low-resolution threshold, in pixels. */
  imageGuide?: { recommendedWidth: number; recommendedHeight: number; minWidth: number; minHeight: number };
  /** Seller photos are converted to WebP and scaled down in the browser before upload. */
  imageCompression?: { enabled: boolean; maxSide: number; quality: number };
  productVideo?: { enabled: boolean; maxSeconds: number; maxMb: number };
  /** Rows per page of the lists in Vendedor → Dashboard, Estadísticas, Inventario, Ofertas relámpago and Estado de cuenta, and of /cuenta/enlaces. */
  sellerStats?: SellerStatsRows;
  /** Maintenance mode: only administrators can use the site. */
  maintenance?: boolean;
  stripePublishableKey?: string | null;
  /** Cloudflare Turnstile site key; null when the anti-bot check is off. */
  turnstileSiteKey?: string | null;
  social?: { network: string; url: string }[];
  /** Company behind the marketplace (footer, /sobre-nosotros); empty fields are hidden. */
  company?: { legalName?: string; jurisdiction?: string; address?: string; registrationNumber?: string; taxId?: string; legalRepresentative?: string; phone?: string; supportHours?: string; footerText?: string; [k: string]: string | undefined };
  /** GA4 measurement ID when Google Analytics is on; it loads only with analytics consent. */
  ga4MeasurementId?: string | null;
  /** Seller product editor: the AI assistant suggests the listing from the photos. */
  productAiAssistant?: boolean;
}

export function usePublicConfig() {
  return useQuery({ queryKey: ['public-config'], queryFn: () => get<PublicConfig>('/config/public'), staleTime: 60_000 }).data;
}

export function useSellerStatsRows(): SellerStatsRows {
  return { ...SELLER_STATS_ROWS, ...usePublicConfig()?.sellerStats };
}
