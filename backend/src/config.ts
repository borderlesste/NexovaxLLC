import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Runtime configuration. Secrets are read from environment variables, or from
 * the local secret store (`.secrets/` at the repository root) during
 * development, or Render Secret Files (`/etc/secrets/<file>`) in production. Secrets never live in source control.
 */
function secret(envName: string, file: string): string | undefined {
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const candidates = [
    resolve(process.cwd(), '.secrets', file),
    resolve(process.cwd(), '..', '.secrets', file),
    // Render "Secret Files": each file is mounted at /etc/secrets/<filename>
    resolve('/etc/secrets', file),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf8').trim();
  }
  return undefined;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  /**
   * Where rate-limit counters live. `memory` (default): each API instance counts on its own, fine for one
   * instance. `postgres`: shared by every instance (table nx_rate_limits); set it before running more than one.
   */
  rateLimitStore: (process.env.RATE_LIMIT_STORE === 'postgres' ? 'postgres' : 'memory') as 'memory' | 'postgres',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000').split(',').map((s) => s.trim()),
  databaseUrl: secret('DATABASE_URL', 'database_url'),
  supabaseUrl: secret('SUPABASE_URL', 'supabase_url') ?? '',
  supabasePublishableKey: secret('SUPABASE_PUBLISHABLE_KEY', 'supabase_publishable_key') ?? '',
  supabaseSecretKey: secret('SUPABASE_SECRET_KEY', 'supabase_secret_key'),
  /** AES-256-GCM key (base64, 32 bytes) for payout destination details. */
  dataEncryptionKey: secret('DATA_ENCRYPTION_KEY', 'data_encryption_key'),
  /**
   * When true, self-registered accounts skip e-mail verification. Off by default:
   * new customers confirm ownership of their address through a link we e-mail (Resend).
   */
  authAutoConfirm: process.env.AUTH_AUTO_CONFIRM === 'true' && process.env.NODE_ENV !== 'production',
  /** TEST or LIVE. Without PAYMENT_ENVIRONMENT, a live Stripe key (sk_live_) makes the marketplace LIVE. */
  paymentEnvironment: (process.env.PAYMENT_ENVIRONMENT ??
    (secret('STRIPE_SECRET_KEY', 'stripe_secret_key')?.startsWith('sk_live_') || process.env.PAYPAL_ENV === 'live' || process.env.MONCASH_ENV === 'live' ? 'LIVE' : 'TEST')) as 'TEST' | 'LIVE',
  /**
   * Test processors (Stripe test keys, PayPal sandbox) take no real money. In production they
   * are switched off so a test card can never create a paid, fulfillable order, unless
   * ALLOW_TEST_PAYMENTS_IN_PRODUCTION=true is set on purpose (a separate staging stack).
   */
  testPaymentsAllowed: process.env.NODE_ENV !== 'production' || process.env.ALLOW_TEST_PAYMENTS_IN_PRODUCTION === 'true',
  /**
   * Simulated card captures (no processor) for local development without Stripe.
   * Opt-in only, and never honoured in production or with LIVE payments.
   */
  paymentSandboxEnabled:
    process.env.PAYMENT_SANDBOX_ENABLED === 'true' && process.env.NODE_ENV !== 'production' && (process.env.PAYMENT_ENVIRONMENT ?? 'TEST') !== 'LIVE' &&
    !secret('STRIPE_SECRET_KEY', 'stripe_secret_key')?.startsWith('sk_live_'),
  mediaBucket: 'rd-product-images',
  /** Product videos: private; the seller's browser uploads with a signed URL, shoppers get short-lived signed URLs. */
  videoBucket: 'nx-product-videos',
  documentsBucket: 'rd-seller-documents',
  avatarBucket: 'nx-user-avatars',
  attachmentBucket: 'nx-message-attachments',
  /** «Identidad verificada» documents: private, admins only, deleted after the retention period. */
  identityBucket: 'nx-identity-documents',
  /** Hub applications (photos of the premises, ID of the person in charge): private, administrators only. */
  hubBucket: 'nx-hub-documents',
  publicApiUrl: process.env.PUBLIC_API_URL ?? 'http://localhost:4000/api',
  /** Public storefront URL used to build links inside e-mails. */
  webUrl: (process.env.WEB_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  /** Shippo (multi-carrier rates, labels and tracking). Without a key only marketplace flat rates are offered. */
  shippoApiKey: secret('SHIPPO_API_KEY', 'shippo_api_key'),
  /** Product translations (Admin → Configuración → General → Traducción de productos). */
  anthropicApiKey: secret('ANTHROPIC_API_KEY', 'anthropic_api_key'),
  googleTranslateApiKey: secret('GOOGLE_TRANSLATE_API_KEY', 'google_translate_api_key'),
  /** Daily exchange rates (Admin → Configuración → Monedas), provider Open Exchange Rates. */
  openExchangeRatesAppId: secret('OPEN_EXCHANGE_RATES_APP_ID', 'open_exchange_rates_app_id'),
  /** Shared secret expected as `?token=` on the Shippo webhook URL. */
  shippoWebhookToken: process.env.SHIPPO_WEBHOOK_TOKEN || secret('SHIPPO_WEBHOOK_TOKEN', 'shippo_webhook_token'),
  /** Label format bought from Shippo (PDF, PDF_4x6, PNG, ZPLII). */
  shippoLabelFormat: process.env.SHIPPO_LABEL_FORMAT ?? 'PDF_4x6',
  /** Stripe (cards). Keys come from .secrets/stripe_*; webhook secrets may list several (one per line). */
  stripeSecretKey: secret('STRIPE_SECRET_KEY', 'stripe_secret_key'),
  /** Error monitoring (Sentry). Without it nothing is reported. */
  get sentryDsn() {
    return secret('SENTRY_DSN', 'sentry_dsn');
  },
  /** Read on demand so the key can be added without restarting the API. */
  get stripePublishableKey() {
    return secret('STRIPE_PUBLISHABLE_KEY', 'stripe_publishable_key');
  },
  stripeWebhookSecrets: (secret('STRIPE_WEBHOOK_SECRET', 'stripe_webhook_secret') ?? '').split(/[\s,]+/).filter(Boolean),
  /** PayPal (Orders v2). PAYPAL_ENV: sandbox | live. */
  get paypalClientId() {
    return secret('PAYPAL_CLIENT_ID', 'paypal_client_id');
  },
  get paypalClientSecret() {
    return secret('PAYPAL_CLIENT_SECRET', 'paypal_client_secret');
  },
  get paypalWebhookId() {
    return secret('PAYPAL_WEBHOOK_ID', 'paypal_webhook_id');
  },
  paypalEnv: (process.env.PAYPAL_ENV ?? 'sandbox') as 'sandbox' | 'live',
  /** MonCash (Haiti): keys of the merchant account of Digicel. */
  get moncashClientId() {
    return secret('MONCASH_CLIENT_ID', 'moncash_client_id');
  },
  get moncashClientSecret() {
    return secret('MONCASH_CLIENT_SECRET', 'moncash_client_secret');
  },
  moncashEnv: (process.env.MONCASH_ENV ?? 'sandbox') as 'sandbox' | 'live',
  /**
   * Cloudflare Turnstile (anti-bot on register, password recovery and resend verification).
   * The site key is public and served to the web through /api/config/public; the secret never leaves the API.
   * Without a secret the check is skipped outside production; in production those endpoints refuse requests.
   */
  get turnstileSiteKey() {
    return secret('TURNSTILE_SITE_KEY', 'turnstile_site_key');
  },
  get turnstileSecretKey() {
    return secret('TURNSTILE_SECRET_KEY', 'turnstile_secret_key');
  },
  /**
   * Shared secret between the Next.js web proxy and the API (PROXY_SHARED_SECRET on both).
   * Lets the API trust the visitor IP the web forwards in `x-nx-client-ip`.
   */
  proxySharedSecret: secret('PROXY_SHARED_SECRET', 'proxy_shared_secret'),
  /**
   * Header the API host's load balancer sets with the visitor IP, for requests that reach the API
   * directly (uploads and private downloads): e.g. `x-forwarded-for` (last entry is used),
   * `cf-connecting-ip` or `true-client-ip`. Only read when the socket peer is a private address.
   */
  clientIpHeader: (process.env.CLIENT_IP_HEADER ?? '').trim().toLowerCase(),
  /**
   * Proxies allowed to set CLIENT_IP_HEADER, as comma-separated CIDRs (e.g. the host's load balancer range).
   * Without it any private-network peer is trusted, which is only safe when the edge always overwrites the header.
   */
  trustedProxyCidrs: (process.env.TRUSTED_PROXY_CIDRS ?? '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
  /** Transactional e-mail (Resend). Without a key, e-mails are skipped and logged. */
  resendApiKey: secret('RESEND_API_KEY', 'resend_api_key'),
  mailFrom: process.env.MAIL_FROM ?? 'NEXOVAX <no-reply@nexovax.com>',
  mailReplyTo: process.env.MAIL_REPLY_TO || undefined,
  /**
   * Development/QA: deliver every e-mail to this address instead of the real recipient.
   * Ignored in production: it would send every reset link and receipt to one inbox.
   */
  mailRedirectTo: process.env.NODE_ENV === 'production' ? undefined : process.env.MAIL_REDIRECT_TO?.trim() || undefined,
  /** Recipient domains that never receive e-mail (demo/seed accounts), to protect sender reputation. */
  mailSuppressDomains: (process.env.MAIL_SUPPRESS_DOMAINS ?? 'rdmarketplace.do,demo.nexovax.com,example.com,example.org,test.local')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
};

export function assertConfig() {
  const missing: string[] = [];
  if (!config.databaseUrl) missing.push('DATABASE_URL (.secrets/database_url)');
  if (!config.supabaseUrl) missing.push('SUPABASE_URL (.secrets/supabase_url)');
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(', ')}`);
}
