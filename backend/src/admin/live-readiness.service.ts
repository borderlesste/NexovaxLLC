import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { StripeService } from '../payments/stripe.service';
import { MoncashPaymentsService } from '../payments/moncash-payments.service';
import { PaypalService } from '../payments/paypal.service';
import { ShippoService } from '../shipping/shippo.service';
import { NotificationsService } from '../notifications/notifications.service';
import { config } from '../config';
import { paymentsLive } from '../common/live-orders';
import { PAYOUT_PROVIDER_CODE } from '../seller/payout-provider';

export type CheckArea = 'PAYMENTS' | 'PAYOUTS' | 'COMMISSIONS' | 'SHIPPING' | 'EMAIL' | 'SECURITY' | 'OPERATIONS';
export type CheckStatus = 'OK' | 'ERROR' | 'WARNING';
export interface ReadinessCheck {
  code: string;
  area: CheckArea;
  status: CheckStatus;
  params?: Record<string, string>;
}
export interface ReadinessReport {
  checkedAt: string;
  environment: 'TEST' | 'LIVE';
  live: boolean;
  ok: boolean;
  errors: number;
  warnings: number;
  checks: ReadinessCheck[];
}

/** Bank transfers are taken through this payment provider (see checkout). */
const BANK_TRANSFER_PROVIDER = 'RD_SANDBOX';
const STARTUP_DELAY_MS = 20_000;

/**
 * Production readiness (Admin → Configuración → Verificación de producción).
 *
 * Checks that every piece the marketplace needs to take and pay out real money exists for the environment the
 * API runs in: payment and payout provider rows, payout policy per currency, platform commission, webhooks,
 * encryption key, e-mail, shipping labels, scheduled jobs. Runs on start-up, every hour and on demand.
 * A failure is logged, sent to Sentry and, once a day per set of problems, shown in the admins' bell.
 * Only presence and mode of keys are checked: no secret value ever leaves the server.
 */
@Injectable()
export class LiveReadinessService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LiveReadinessService.name);
  private last?: ReadinessReport;

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly stripe: StripeService,
    private readonly paypal: PaypalService,
    private readonly shippo: ShippoService,
    private readonly notifications: NotificationsService,
    private readonly moncash: MoncashPaymentsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => void this.runAndAlert('startup').catch((e) => this.logger.warn(`startup check: ${e?.message ?? e}`)), STARTUP_DELAY_MS).unref?.();
  }

  /** Last report (computed now if there is none or it is older than 10 minutes). */
  async report(force = false): Promise<ReadinessReport> {
    if (!force && this.last && Date.now() - new Date(this.last.checkedAt).getTime() < 10 * 60_000) return this.last;
    this.last = await this.check();
    return this.last;
  }

  async check(): Promise<ReadinessReport> {
    const env = config.paymentEnvironment;
    const live = paymentsLive();
    const checks: ReadinessCheck[] = [];
    const add = (code: string, area: CheckArea, failed: boolean, severity: 'ERROR' | 'WARNING', params?: Record<string, string>) =>
      checks.push({ code, area, status: failed ? severity : 'OK', ...(params ? { params } : {}) });

    // ---- payments (money in)
    const s = await this.settings.all();
    const bankTransfer = !!s['payments.bank_transfer']?.enabled;
    const card = this.stripe.enabled;
    const paypal = this.paypal.enabled;
    const moncash = await this.moncash.active();
    const methods = [card && 'CARD', paypal && 'PAYPAL', bankTransfer && 'BANK_TRANSFER', moncash && 'MONCASH'].filter(Boolean) as string[];
    add('PAYMENT_METHODS', 'PAYMENTS', !methods.length, 'ERROR', { methods: methods.join(', ') });
    if (config.stripeSecretKey) add('STRIPE_MODE', 'PAYMENTS', live && this.stripe.environment !== 'LIVE', 'ERROR', { mode: this.stripe.environment });
    if (config.paypalClientId) add('PAYPAL_MODE', 'PAYMENTS', live && this.paypal.environment !== 'LIVE', 'WARNING', { mode: this.paypal.environment });
    if (moncash) add('MONCASH_MODE', 'PAYMENTS', live && moncash.environment !== 'LIVE', 'ERROR', { mode: moncash.environment });
    const providers: { code: string; environment: string }[] = [];
    if (card) providers.push({ code: 'STRIPE', environment: this.stripe.environment });
    if (paypal) providers.push({ code: 'PAYPAL', environment: this.paypal.environment });
    if (bankTransfer) providers.push({ code: BANK_TRANSFER_PROVIDER, environment: env });
    if (moncash) providers.push({ code: moncash.code, environment: moncash.environment });
    for (const p of providers) {
      const r = await this.db.one<{ cfg: boolean; acct: boolean }>(
        `select exists (select 1 from public.payment_provider_configurations where provider_code = $1 and environment = $2 and status = 'ACTIVE') as cfg,
                exists (select 1 from public.platform_payment_provider_accounts where provider_code = $1 and environment = $2 and status = 'ACTIVE') as acct`,
        [p.code, p.environment],
      );
      add('PAYMENT_PROVIDER_CONFIG', 'PAYMENTS', !r?.cfg, 'ERROR', { provider: p.code, environment: p.environment });
      add('PAYMENT_PLATFORM_ACCOUNT', 'PAYMENTS', !r?.acct, 'ERROR', { provider: p.code, environment: p.environment });
    }
    if (card) add('STRIPE_WEBHOOK', 'PAYMENTS', !config.stripeWebhookSecrets.length, 'ERROR');
    if (paypal) add('PAYPAL_WEBHOOK', 'PAYMENTS', !config.paypalWebhookId, 'WARNING');
    // Without a current rate of the gourde the checkout cannot offer MonCash.
    if (moncash) add('MONCASH_RATE', 'PAYMENTS', !(await this.moncash.gourde()), 'ERROR');

    // ---- payouts (money out): the same lookups request_seller_payout makes
    const payoutProviders = await this.db.many<{ provider_code: string }>(
      `select distinct provider_code from public.seller_payout_accounts where environment = $1 and status <> 'DISABLED'`,
      [env],
    );
    for (const code of [...new Set([PAYOUT_PROVIDER_CODE, ...payoutProviders.map((r) => r.provider_code)])]) {
      const r = await this.db.one<{ ok: boolean }>(
        `select exists (select 1 from public.payout_provider_configurations where provider_code = $1 and environment = $2 and status = 'ACTIVE'
                          and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now())) as ok`,
        [code, env],
      );
      add('PAYOUT_PROVIDER_CONFIG', 'PAYOUTS', !r?.ok, 'ERROR', { provider: code, environment: env });
    }
    const currencies = await this.db.many<{ currency_code: string }>(
      `select distinct c.currency_code from public.seller_payout_account_currencies c join public.seller_payout_accounts a on a.id = c.payout_account_id
        where a.environment = $1 and a.status <> 'DISABLED' and c.is_enabled`,
      [env],
    );
    for (const cur of [...new Set([s['marketplace.currency'], ...currencies.map((r) => r.currency_code)])].filter(Boolean)) {
      const r = await this.db.one<{ ok: boolean }>(
        `select exists (select 1 from public.business_rule_groups g join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
                          join public.payout_policy_definitions ppd on ppd.rule_version_id = v.id
                         where g.rule_type_code = 'PAYOUT_POLICY' and ppd.currency_code = $1) as ok`,
        [cur],
      );
      add('PAYOUT_POLICY', 'PAYOUTS', !r?.ok, 'ERROR', { currency: cur });
    }
    add('ENCRYPTION_KEY', 'PAYOUTS', !config.dataEncryptionKey, 'ERROR');

    // ---- commission
    const commission = await this.db.one<{ ok: boolean }>(
      `select exists (select 1 from public.business_rule_groups g join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
                       join public.commission_rule_definitions d on d.rule_version_id = v.id
                      where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'GLOBAL') as ok`,
    );
    add('COMMISSION_RULE', 'COMMISSIONS', !commission?.ok, 'ERROR');

    // ---- shipping labels
    add('SHIPPO_KEY', 'SHIPPING', !this.shippo.enabled, 'WARNING');
    if (this.shippo.enabled) {
      add('SHIPPO_MODE', 'SHIPPING', live && this.shippo.testMode, 'ERROR');
      add('SHIPPO_WEBHOOK', 'SHIPPING', !config.shippoWebhookToken, 'WARNING');
    }

    // ---- e-mail, security, operations
    add('EMAIL_PROVIDER', 'EMAIL', !config.resendApiKey, 'ERROR');
    add('SENTRY', 'OPERATIONS', !config.sentryDsn, 'WARNING');
    add('TURNSTILE', 'SECURITY', !(config.turnstileSiteKey && config.turnstileSecretKey), 'WARNING');
    add('SCHEDULED_JOBS', 'OPERATIONS', process.env.DISABLE_JOBS === 'true', 'WARNING');

    const errors = checks.filter((c) => c.status === 'ERROR').length;
    const warnings = checks.filter((c) => c.status === 'WARNING').length;
    return { checkedAt: new Date().toISOString(), environment: env, live, ok: errors === 0, errors, warnings, checks };
  }

  /** Runs the check and, when something blocks real operations, tells Sentry and the admins. */
  async runAndAlert(trigger: 'startup' | 'schedule' | 'manual' = 'schedule'): Promise<ReadinessReport> {
    const r = await this.report(true);
    const failing = r.checks.filter((c) => c.status === 'ERROR');
    if (!failing.length) return r;
    const keys = failing.map((c) => [c.code, ...Object.values(c.params ?? {})].join(':')).sort();
    this.logger.error(`production readiness (${trigger}, ${r.environment}): ${keys.join(', ')}`);
    for (const k of keys) Sentry.captureMessage(`Production readiness: ${k}`, { level: 'error', fingerprint: ['live-readiness', k] });
    await this.notifyAdmins(failing.length, keys.join('|'));
    return r;
  }

  private async notifyAdmins(n: number, signature: string) {
    const day = new Date().toISOString().slice(0, 10);
    const admins = await this.db.many<{ id: string }>(
      `select distinct u.id from public.users u join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())
         join public.roles r on r.id = ur.role_id where r.code in ('ADMIN','SUPER_ADMIN') and u.status = 'ACTIVE'`,
    );
    const localized = {
      es: { title: `Verificación de producción: ${n} problema(s)`, body: 'Falta algo que el marketplace necesita para operar con dinero real. Revisa el detalle.' },
      en: { title: `Production check: ${n} problem(s)`, body: 'Something the marketplace needs to work with real money is missing. Check the details.' },
      fr: { title: `Vérification de production : ${n} problème(s)`, body: 'Il manque un élément dont la marketplace a besoin pour fonctionner avec de l’argent réel. Consultez le détail.' },
      ht: { title: `Verifikasyon pwodiksyon: ${n} pwoblèm`, body: 'Gen yon bagay ki manke pou mache a mache ak lajan reyèl. Gade detay la.' },
      pt: { title: `Verificação de produção: ${n} problema(s)`, body: 'Falta algo de que o marketplace precisa para operar com dinheiro real. Confira os detalhes.' },
    };
    for (const a of admins)
      await this.notifications.notify(a.id, {
        category: 'ACCOUNT', eventType: 'PRODUCTION_READINESS_FAILED', title: localized.es.title, body: localized.es.body, localized,
        url: '/admin/configuracion/verificacion', dedupeKey: `readiness:${day}:${signature}`.slice(0, 300),
      });
  }
}
