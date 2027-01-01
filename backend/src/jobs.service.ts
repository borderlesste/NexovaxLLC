import { RecruitmentService } from './admin/recruitment.service';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DbService } from './db/db.service';
import { OrdersService } from './orders/orders.service';
import { config } from './config';
import { PayoutSchedulesService } from './seller/payout-schedules.service';
import { ShippingSettlementService } from './shipping/shipping-settlement.service';
import { AffiliatesService } from './promotions/affiliates.service';
import { AnalyticsService } from './analytics/analytics.service';
import { SearchAnalyticsService } from './analytics/search-analytics.service';
import { AlertsService } from './analytics/alerts.service';
import { RecommendationsService } from './analytics/recommendations.service';
import { PoliciesService } from './account/policies.service';
import { StripeTaxService } from './tax/stripe-tax.service';
import { IdentityVerificationService } from './seller/identity-verification.service';
import { HubMoneyService } from './hubs/hub-money.service';
import { HubPackagesService } from './hubs/hub-packages.service';
import { HubsService } from './hubs/hubs.service';
import { DataRetentionService } from './account/data-retention.service';
import { ProductTranslationsService } from './catalog/product-translations.service';
import { FxRatesService } from './fx/fx-rates.service';
import { ProcessorPayoutsService } from './payments/processor-payouts.service';
import { PaymentsService } from './payments/payments.service';
import { ProcessorFeesService } from './payments/processor-fees.service';
import { CommissionInvoicesService } from './admin/commission-invoices.service';
import { SellerBalanceService } from './seller/seller-balance.service';
import { TaxFormsService } from './seller/tax-forms.service';
import { LiveReadinessService } from './admin/live-readiness.service';
import { ProductVideoService } from './seller/product-video.service';
import { PayoutRemindersService } from './admin/payout-reminders.service';
import { CapacityService } from './capacity/capacity.service';

/**
 * Scheduled maintenance (in-process worker for the MVP):
 * expires abandoned checkouts/reservations and retries pending fund releases.
 *
 * Every job runs through `run`: it is skipped with DISABLE_JOBS=true, never overlaps itself (a slow run
 * is not joined by the next tick, here or on another API instance) and a failure is logged, not thrown.
 */
@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly db: DbService,
    private readonly orders: OrdersService,
    private readonly payoutSchedules: PayoutSchedulesService,
    private readonly shippingSettlement: ShippingSettlementService,
    private readonly affiliates: AffiliatesService,
    private readonly analytics: AnalyticsService,
    private readonly searchAnalytics: SearchAnalyticsService,
    private readonly alerts: AlertsService,
    private readonly recommendations: RecommendationsService,
    private readonly policies: PoliciesService,
    private readonly stripeTax: StripeTaxService,
    private readonly identity: IdentityVerificationService,
    private readonly retention: DataRetentionService,
    private readonly translations: ProductTranslationsService,
    private readonly fx: FxRatesService,
    private readonly processorFees: ProcessorFeesService,
    private readonly processorPayouts: ProcessorPayoutsService,
    private readonly recruitment: RecruitmentService,
    private readonly sellerBalances: SellerBalanceService,
    private readonly taxForms: TaxFormsService,
    private readonly commissionInvoices: CommissionInvoicesService,
    private readonly readiness: LiveReadinessService,
    private readonly productVideos: ProductVideoService,
    private readonly hubs: HubsService,
    private readonly hubPackages: HubPackagesService,
    private readonly hubMoney: HubMoneyService,
    private readonly payments: PaymentsService,
    private readonly payoutReminders: PayoutRemindersService,
    private readonly capacity: CapacityService,
  ) {}

  /** MonCash sends no signed notice of a payment: the API asks about the ones that are waiting. */
  @Cron(CronExpression.EVERY_MINUTE)
  checkMoncash() {
    return this.run('checkMoncash', 5, async () => {
      const r = await this.payments.checkPendingMoncash();
      return r.paid || r.toReturn || r.failed ? `MonCash payments: ${r.paid} paid, ${r.toReturn} to return, ${r.failed} without an answer` : null;
    });
  }

  /** Product videos whose upload was started but never finished leave Storage. */
  @Cron(CronExpression.EVERY_HOUR)
  purgeAbandonedProductVideos() {
    return this.run('purgeAbandonedProductVideos', 30, async () => {
      const n = await this.productVideos.purgeAbandoned();
      return n ? `Abandoned product video uploads removed: ${n}` : null;
    });
  }

  /** Production readiness: everything real money needs is configured; tells Sentry and the admins otherwise. */
  @Cron(CronExpression.EVERY_HOUR)
  checkReadiness() {
    return this.run('checkReadiness', 30, async () => {
      const r = await this.readiness.runAndAlert('schedule');
      return r.ok ? null : `Production readiness: ${r.errors} error(s)`;
    });
  }

  /** Stores that owe the marketplace pay it from new available balance (Admin → Configuración → Comisiones). */
  @Cron(CronExpression.EVERY_30_MINUTES)
  recoverSellerDebts() {
    return this.run('recoverSellerDebts', 30, async () => {
      const n = await this.sellerBalances.recoverAllDue();
      return n ? `Seller debts recovered: ${n}` : null;
    });
  }

  /** Monthly commission invoices of the previous month, from the configured day on (Admin → Configuración → Comisiones). */
  @Cron('0 15 * * *')
  issueCommissionInvoices() {
    return this.run('issueCommissionInvoices', 60, async () => {
      const n = await this.commissionInvoices.autoIssue();
      return n ? `Commission invoices issued: ${n}` : null;
    });
  }

  /** Rolling reserve: holds the configured share of every newly released sale of new stores (Admin → Configuración → Comisiones). */
  @Cron(CronExpression.EVERY_30_MINUTES)
  syncReserveHolds() {
    return this.run('syncReserveHolds', 30, async () => {
      const n = await this.sellerBalances.syncReserveHolds(null);
      return n ? `Reserve holds created: ${n}` : null;
    });
  }

  /** Daily (9:30 AM US Eastern): administrators hear about approved payouts nobody paid (days in Admin → Pagos por lote). */
  @Cron('30 13 * * *')
  remindUnpaidPayouts() {
    return this.run('remindUnpaidPayouts', 60, async () => {
      const n = await this.payoutReminders.remindUnpaid();
      return n ? `Approved payouts still unpaid: ${n}` : null;
    });
  }

  /** Tax form reminders: stores close to the 1099-K without a form, and W-8 forms about to expire (Admin → Configuración → Comisiones). */
  @Cron('0 14 * * *')
  remindTaxForms() {
    return this.run('remindTaxForms', 60, async () => {
      const n = await this.taxForms.remind();
      return n ? `Tax form reminders: ${n}` : null;
    });
  }

  /**
   * Runs one job at most once at a time. The in-process set covers this instance; the database claim
   * covers several instances (it goes stale after `staleMinutes` if a process dies mid-run). The claim is renewed
   * while the job runs; if another instance took it anyway, `owned.lost` tells the job to stop.
   */
  async run(name: string, staleMinutes: number, job: (owned: { lost: boolean }) => Promise<string | null | undefined | void>) {
    if (process.env.DISABLE_JOBS === 'true' || this.running.has(name)) return;
    this.running.add(name);
    const key = `job:${name}`;
    const owned = { lost: false };
    let token: string | null = null;
    let renewal: NodeJS.Timeout | undefined;
    let renewing: Promise<void> = Promise.resolve();
    let started = Date.now();
    try {
      token = await this.db.claim(key, staleMinutes);
      if (!token) return;
      started = Date.now();
      renewal = setInterval(() => {
        renewing = renewing.then(async () => {
          if (owned.lost) return;
          const next = await this.db.renewClaim(key, token!);
          if (next) token = next;
          else {
            owned.lost = true;
            this.logger.warn(`${name}: another instance took over`);
          }
        }).catch(() => undefined); // database hiccup: the next tick tries again
      }, (staleMinutes * 60_000) / 4);
      renewal.unref();
      const summary = await job(owned);
      if (summary) this.logger.log(summary);
      await this.capacity?.jobDone(name, undefined, Date.now() - started);
    } catch (e: any) {
      this.logger.warn(`${name}: ${e?.message ?? e}`);
      await this.capacity?.jobDone(name, e ?? 'error', Date.now() - started);
    } finally {
      clearInterval(renewal);
      await renewing;
      if (token && !owned.lost) await this.db.releaseClaim(key, token);
      this.running.delete(name);
    }
  }

  /** Admin → Capacidad: measures the database, e-mails and services, records changes of state and warns the administrators. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  checkCapacity() {
    return this.run('checkCapacity', 10, () => this.capacity.check());
  }

  /**
   * Stripe Tax fallback. Sales are recorded when the payment succeeds and refunds reversed when they
   * complete; this only retries what failed then (e.g. Stripe unavailable).
   */
  @Cron(CronExpression.EVERY_HOUR)
  syncStripeTax() {
    return this.run('syncStripeTax', 60, async () => {
      const n = await this.stripeTax.sync();
      return n ? `Stripe Tax refunds reversed: ${n}` : null;
    });
  }

  /** Product texts into the other marketplace languages (Admin → Configuración → General → Traducción de productos). */
  @Cron(CronExpression.EVERY_MINUTE)
  translateProducts() {
    return this.run('translateProducts', 15, () => this.translations.processDue());
  }

  /** Daily exchange rates (Admin → Configuración → Monedas): fetches only when due and the feature is on. */
  @Cron(CronExpression.EVERY_HOUR)
  refreshFxRates() {
    return this.run('refreshFxRates', 30, () => this.fx.refresh());
  }

  /** Shipping settlements that failed at dispatch time (retry). */
  @Cron(CronExpression.EVERY_HOUR)
  settleShipping() {
    return this.run('settleShipping', 60, async () => {
      const n = await this.shippingSettlement.settlePending();
      return n ? `Shipping settlements posted: ${n}` : null;
    });
  }

  /** Orders waiting at the store: reminder to the buyer and notice when the time to collect them is over. */
  @Cron(CronExpression.EVERY_HOUR)
  pickupReminders() {
    return this.run('pickupReminders', 60, async () => {
      const n = await this.orders.pickupReminders();
      return n ? `Store pickup notices: ${n}` : null;
    });
  }

  /** Automatic payouts chosen by sellers (weekly / biweekly / monthly). */
  @Cron(CronExpression.EVERY_HOUR)
  scheduledPayouts() {
    return this.run('scheduledPayouts', 60, async () => {
      const n = await this.payoutSchedules.runDue();
      return n ? `Scheduled payouts requested: ${n}` : null;
    });
  }

  /** Legal policies scheduled for a date take effect (every 5 minutes). */
  @Cron(CronExpression.EVERY_5_MINUTES)
  scheduledPolicies() {
    return this.run('scheduledPolicies', 15, async () => {
      const n = await this.policies.publishDue();
      return n ? `Scheduled policies published: ${n}` : null;
    });
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  expireCheckouts() {
    return this.run('expireCheckouts', 15, async () => {
      const r = await this.db.tx((c) => this.db.one(`select public.expire_checkout_sessions(100) as n`, [], c));
      return r?.n ? `Expired checkouts: ${r.n}` : null;
    });
  }

  /** Purchases left at the payment step (card, PayPal, bank transfer): their stock goes back on sale when their time is over. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  expireUnpaidPurchases() {
    return this.run('expireUnpaidPurchases', 30, async (owned) => {
      const r = await this.payments.expireAbandoned(200, owned);
      return Object.values(r).some(Boolean) ? `Unpaid purchases: ${r.released} released, ${r.paid} were paid, ${r.waiting} still being processed, ${r.failed} to retry` : null;
    });
  }

  /** Carrier tracking safety net (webhooks are the primary channel). Test keys have no real carrier tracking. */
  @Cron(CronExpression.EVERY_30_MINUTES)
  pollTracking() {
    if (!config.shippoApiKey || config.shippoApiKey.startsWith('shippo_test_')) return;
    return this.run('pollTracking', 30, async () => {
      const n = await this.orders.pollTracking();
      return n ? `Tracking updated for ${n} shipments` : null;
    });
  }

  /** Product analytics: roll today's and yesterday's events into daily totals. */
  @Cron(CronExpression.EVERY_HOUR)
  productAnalytics() {
    return this.run('productAnalytics', 60, () => this.analytics.aggregate(1).then(() => null));
  }

  /** Buyer alerts: back in stock and price drops on favorites / cart. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  productAlerts() {
    return this.run('productAlerts', 15, async () => {
      const r = await this.alerts.scan();
      return r.stock || r.price ? `Product alerts: ${r.stock} back in stock, ${r.price} price drops` : null;
    });
  }

  /** Daily (9 AM US Eastern): store owners hear which variants are at or below their «Stock mínimo». */
  @Cron('0 13 * * *')
  lowStockNotices() {
    return this.run('lowStockNotices', 600, async () => {
      const n = await this.alerts.lowStockNotices();
      return n ? `Low-stock notices sent to ${n} store(s)` : null;
    });
  }

  /** Daily (9:15 AM US Eastern): stores hear which products sold in several colors have photos without a color. */
  @Cron('15 13 * * *')
  photosWithoutColorNotices() {
    return this.run('photosWithoutColorNotices', 600, async () => {
      const n = await this.alerts.photosWithoutColorNotices();
      return n ? `Photos-without-color notices sent to ${n} store(s)` : null;
    });
  }

  /** Followers of a store hear about its newly published products (at most once per store and day). */
  @Cron('0 */15 * * * *')
  followerNewProductNotices() {
    return this.run('followerNewProductNotices', 30, async () => {
      const n = await this.alerts.followerNewProductNotices();
      return n ? `New-product notices sent to ${n} follower(s)` : null;
    });
  }

  /** Recommendation model: co-views, co-purchases and popularity. */
  @Cron(CronExpression.EVERY_6_HOURS)
  rebuildRecommendations() {
    return this.run('rebuildRecommendations', 120, async () => {
      await this.analytics.aggregate(1);
      const r = await this.recommendations.rebuild(90);
      return `Recommendations rebuilt: ${JSON.stringify(r)}`;
    });
  }

  /** Raw browsing events are kept 90 days; daily totals stay. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  purgeAnalytics() {
    return this.run('purgeAnalytics', 120, async () => {
      const n = await this.analytics.purge(90);
      return n ? `Analytics events purged: ${n}` : null;
    });
  }

  /** «Identidad verificada» documents past their retention period (Admin → Configuración → Seguridad). */
  /** Search analytics: Monday notice to stores with the week's most searched terms in their categories. */
  @Cron('0 13 * * 1')
  sellerSearchInsights() {
    return this.run('sellerSearchInsights', 600, async () => {
      const n = await this.searchAnalytics.weeklySellerNotices();
      return n ? `Search insights sent to ${n} store(s)` : null;
    });
  }

  /** Search analytics: delete searches older than the retention set in Admin → Búsquedas. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  purgeSearches() {
    return this.run('purgeSearches', 120, async () => {
      const n = await this.searchAnalytics.purge();
      return n ? `Searches purged: ${n}` : null;
    });
  }

  /** Recruitment: prospects marked «No interesado» past the retention set in Admin → Captación → Ajustes. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  purgeDiscardedProspects() {
    return this.run('purgeDiscardedProspects', 60, async () => {
      const n = await this.recruitment.purgeDiscarded();
      return n ? `Discarded prospects purged: ${n}` : null;
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  purgeIdentityDocuments() {
    return this.run('purgeIdentityDocuments', 120, async () => {
      const n = await this.identity.purgeExpired();
      return n ? `Identity documents purged for ${n} request(s)` : null;
    });
  }

  /** Hub applications: ID and personal photo after the review, photos never sent, and files of rejected or withdrawn ones. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  purgeHubDocuments() {
    return this.run('purgeHubDocuments', 120, async () => {
      const n = await this.hubs.purgeExpired();
      return n ? `Hub documents purged: ${n}` : null;
    });
  }

  /** Photos of packages delivered, returned or lost some time ago. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  purgeHubPackagePhotos() {
    return this.run('purgeHubPackagePhotos', 120, async () => {
      const n = await this.hubPackages.purgePhotos();
      return n ? `Hub package photos purged: ${n}` : null;
    });
  }

  /** Packages of new orders, reminders to collect and the ones that go back to the store. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  hubPackagesTick() {
    return this.run('hubPackages', 15, async () => {
      const n = await this.hubPackages.tick();
      return n ? `Hub packages updated: ${n}` : null;
    });
  }

  /** Fee of the packages that ended, refunds to finish and debts to take from a Hub's balance. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  hubMoneyTick() {
    return this.run('hubMoney', 15, async () => {
      const n = await this.hubMoney.tick();
      return n ? `Hub money updated: ${n}` : null;
    });
  }

  /** The balance of each Hub must match the ledger. */
  @Cron(CronExpression.EVERY_DAY_AT_5AM)
  hubMoneyCheck() {
    return this.run('hubMoneyCheck', 60, async () => {
      const wrong = await this.hubMoney.check();
      return wrong.length ? `Hub balances that do not match the ledger: ${wrong.join(', ')}` : null;
    });
  }

  /** Personal data past its retention period: e-mail log, webhook payloads, read notifications. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  dataRetention() {
    return this.run('dataRetention', 120, async () => {
      const r = await this.retention.apply();
      const total = r.emailDeliveries + r.webhookPayloads + r.notifications;
      return total ? `Data retention: ${r.emailDeliveries} e-mail log rows, ${r.webhookPayloads} webhook payloads, ${r.notifications} notifications` : null;
    });
  }

  /** Affiliate earnings: notify new ones, release those past delivery + return window. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  affiliateEarnings() {
    return this.run('affiliateEarnings', 15, async () => {
      const r = await this.affiliates.processDue();
      return r.released ? `Affiliate earnings released: ${r.released}` : null;
    });
  }

  /** "Ya puedes solicitar tu dinero": bell + e-mail to the store once a delivered sale's money is released. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  fundsAvailableNotices() {
    return this.run('fundsAvailableNotices', 15, async () => {
      const n = await this.sellerBalances.fundsAvailableNotices();
      return n ? `Funds-available notices: ${n}` : null;
    });
  }

  @Cron(CronExpression.EVERY_30_MINUTES)
  releaseFunds() {
    return this.run('releaseFunds', 30, () => this.orders.retryPendingReleases().then(() => null));
  }

  /** Stripe/PayPal fees of captured payments, booked as a platform expense once the provider settles them. */
  @Cron(CronExpression.EVERY_30_MINUTES)
  syncProcessorFees() {
    return this.run('processorFees', 30, async () => {
      const r = await this.processorFees.syncPending();
      return r.recorded || r.review || r.failed ? `Processor fees: ${r.recorded} booked, ${r.waiting} waiting, ${r.failed} failed, ${r.review} to manual review` : null;
    });
  }

  /** Stripe payouts to the bank: money moves from PROCESSOR_CLEARING to BANK_CASH in the ledger. */
  @Cron(CronExpression.EVERY_HOUR)
  syncProcessorPayouts() {
    return this.run('processorPayouts', 60, async () => {
      const r = await this.processorPayouts.syncStripePayouts();
      return r.booked || r.reversed || r.skipped ? `Stripe payouts: ${r.booked} booked, ${r.reversed} reversed, ${r.skipped} skipped (currency)` : null;
    });
  }
}
