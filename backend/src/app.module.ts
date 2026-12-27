import { ProductTranslationsService } from './catalog/product-translations.service';
import { ChargebackPolicyController } from './payments/chargeback-policy.controller';
import { ChargebackPolicyService } from './payments/chargeback-policy.service';
import { DisputeResponseService } from './payments/dispute-response.service';
import { PoliciesAdminController } from './account/policies.controller';
import { PoliciesService } from './account/policies.service';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MaintenanceGuard } from './auth/maintenance.guard';
import { MfaGuard } from './auth/mfa.guard';
import { ThrottlerModule, ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { PgThrottlerStorage } from './common/pg-throttler-storage';
import { config } from './config';
import { ClientIpThrottlerGuard } from './common/client-ip';
import { UploadBudgetGuard } from './common/upload-budget';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { DbService } from './db/db.service';
import { AuthGuard } from './auth/auth';
import { SettingsService } from './settings/settings.service';
import { SupabaseAdminService } from './storage/supabase-admin.service';
import { CatalogService } from './catalog/catalog.service';
import { CatalogController } from './catalog/catalog.controller';
import { MediaController } from './media/media.controller';
import { AccountService } from './account/account.service';
import { AccountController } from './account/account.controller';
import { CartService } from './cart/cart.service';
import { CartController } from './cart/cart.controller';
import { CheckoutService } from './checkout/checkout.service';
import { CheckoutController } from './checkout/checkout.controller';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { CapacityController } from './capacity/capacity.controller';
import { CapacityService } from './capacity/capacity.service';
import { GeoController } from './geo/geo.controller';
import { AvailabilityService } from './geo/availability';
import { PickupDistanceService } from './geo/pickup-distance.service';
import { OrdersService } from './orders/orders.service';
import { OrdersController } from './orders/orders.controller';
import { SellerLocationsService } from './seller/seller-locations.service';
import { SellerService } from './seller/seller.service';
import { SellerBalanceService } from './seller/seller-balance.service';
import { TaxFormsService } from './seller/tax-forms.service';
import { CategoryCommissionsService } from './admin/category-commissions.service';
import { AccountingPeriodsService } from './admin/accounting-periods.service';
import { CommissionInvoicesService } from './admin/commission-invoices.service';
import { OrderInvoicesService } from './admin/order-invoices.service';
import { AdminOrderInvoicesController, SellerOrderInvoicesController } from './admin/order-invoices.controller';
import { PayoutBatchesService } from './admin/payout-batches.service';
import { LiveReadinessService } from './admin/live-readiness.service';
import { PayoutRemindersService } from './admin/payout-reminders.service';
import { AdminReadinessController } from './admin/live-readiness.controller';
import { BankReferencesService } from './admin/bank-references.service';
import { AdminBankReferencesController } from './admin/bank-references.controller';
import { PaidHistoryService } from './admin/paid-history.service';
import { AdminPaidHistoryController } from './admin/paid-history.controller';
import { AdminPayoutBatchesController } from './admin/payout-batches.controller';
import { AdminCommissionInvoicesController, SellerCommissionInvoicesController } from './admin/commission-invoices.controller';
import { AdminAccountingController } from './admin/accounting-periods.controller';
import { AdminCategoryCommissionsController, SellerCategoryCommissionsController } from './admin/category-commissions.controller';
import { AdminTaxController, SellerTaxFormsController } from './seller/tax-forms.controller';
import { ProductAiService } from './seller/product-ai.service';
import { ProductPhotoColorsService } from './seller/product-photo-colors.service';
import { ProductVideoService } from './seller/product-video.service';
import { ProductPhotoColorsController } from './seller/product-photo-colors.controller';
import { ProductImportService } from './seller/product-import.service';
import { ProductImportController } from './seller/product-import.controller';
import { PreordersService } from './preorders/preorders.service';
import { PreordersController } from './preorders/preorders.controller';
import { SellerController } from './seller/seller.controller';
import { MessagingService } from './messaging/messaging.service';
import { MessagingController } from './messaging/messaging.controller';
import { ChatModerationController } from './messaging/chat-moderation.controller';
import { ChatModerationService } from './messaging/chat-moderation.service';
import { SellerRepliesController } from './messaging/seller-replies.controller';
import { SellerRepliesService } from './messaging/seller-replies.service';
import { SupportService } from './support/support.service';
import { SupportController } from './support/support.controller';
import { AdminService } from './admin/admin.service';
import { RecruitmentService } from './admin/recruitment.service';
import { RecruitmentController } from './admin/recruitment.controller';
import { AdminController } from './admin/admin.controller';
import { JobsService } from './jobs.service';
import { MailService } from './mail/mail.service';
import { TaxService } from './tax/tax.service';
import { StripeTaxService } from './tax/stripe-tax.service';
import { ShippoService } from './shipping/shippo.service';
import { ShippingService } from './shipping/shipping.service';
import { WebhooksController } from './shipping/webhooks.controller';
import { StripeService } from './payments/stripe.service';
import { PaypalService } from './payments/paypal.service';
import { MoncashAdminController } from './payments/moncash-admin.controller';
import { MoncashPaymentsService } from './payments/moncash-payments.service';
import { MoncashService } from './payments/moncash.service';
import { PaymentsService } from './payments/payments.service';
import { ProcessorPayoutsService } from './payments/processor-payouts.service';
import { ProcessorFeesService } from './payments/processor-fees.service';
import { PaymentsWebhooksController } from './payments/payments.controller';
import { PaymentIncidentsController } from './payments/incidents.controller';
import { PaymentIncidentsService } from './payments/incidents.service';
import { NotificationsService } from './notifications/notifications.service';
import { IdentityVerificationService } from './seller/identity-verification.service';
import { HubDeliveryService } from './hubs/hub-delivery.service';
import { AdminHubPackagesController, HubOrdersController, HubPackagesController } from './hubs/hub-packages.controller';
import { HubPackagesService } from './hubs/hub-packages.service';
import { AdminHubMoneyController, HubMoneyController } from './hubs/hub-money.controller';
import { HubMoneyService } from './hubs/hub-money.service';
import { HubPilotService } from './hubs/hub-pilot.service';
import { HubsAdminService } from './hubs/hubs-admin.service';
import { AdminHubsController, HubsController } from './hubs/hubs.controller';
import { HubsService } from './hubs/hubs.service';
import { AdminIdentityController, SellerIdentityController } from './seller/identity-verification.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { ReturnsService } from './returns/returns.service';
import { ReturnsController } from './returns/returns.controller';
import { CancellationsController } from './orders/cancellations.controller';
import { PromotionsController } from './promotions/promotions.controller';
import { FlashDealsService } from './promotions/flash-deals.service';
import { AnalyticsController } from './analytics/analytics.controller';
import { AnalyticsService } from './analytics/analytics.service';
import { SearchAnalyticsController } from './analytics/search-analytics.controller';
import { SearchAnalyticsService } from './analytics/search-analytics.service';
import { AlertsService } from './analytics/alerts.service';
import { RecommendationsService } from './analytics/recommendations.service';
import { CouponsService } from './promotions/coupons.service';
import { AffiliatesService } from './promotions/affiliates.service';
import { SharesService } from './promotions/shares.service';
import { OffersService } from './promotions/offers.service';
import { CancellationsService } from './orders/cancellations.service';
import { ReturnPolicyService } from './returns/return-policy.service';
import { CardsService } from './payments/cards.service';
import { CardsController } from './payments/cards.controller';
import { PayoutSchedulesService } from './seller/payout-schedules.service';
import { PayoutSchedulesController } from './seller/payout-schedules.controller';
import { TeamController } from './seller/team.controller';
import { TeamService } from './seller/team.service';
import { ShippingSettlementService } from './shipping/shipping-settlement.service';
import { AccountDeletionService } from './account/account-deletion.service';
import { AccountDeletionController } from './account/account-deletion.controller';
import { DataRetentionService } from './account/data-retention.service';
import { AccountExportService } from './account/account-export.service';
import { FxRatesService } from './fx/fx-rates.service';
import { FxController } from './fx/fx.controller';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport: process.env.NODE_ENV === 'production' ? undefined : { target: 'pino-pretty', options: { singleLine: true } },
        redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-nx-proxy-secret"]'],
        // Query strings can carry secrets (e.g. the Shippo webhook token) and personal data: never log them.
        // No IP addresses either (NX-GEO-001 / privacy notice): the visitor IP is used in memory to
        // estimate the country and for rate limits, and is never written to the logs.
        serializers: {
          req: (req: any) => ({ id: req.id, method: req.method, url: String(req.url ?? '').split('?')[0] }),
          res: (res: any) => ({ statusCode: res.statusCode }),
        },
        autoLogging: { ignore: (req) => (req.url ?? '').startsWith('/api/media/') },
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    ScheduleModule.forRoot(),
  ],
  controllers: [HealthController, GeoController, FxController, CatalogController, MediaController, AccountController, CartController, CheckoutController, OrdersController, SellerController, MessagingController, ChatModerationController, SellerRepliesController, SupportController, AdminController, WebhooksController, PaymentsWebhooksController, PaymentIncidentsController, MoncashAdminController, PoliciesAdminController, ChargebackPolicyController, NotificationsController, ReturnsController, CancellationsController, PromotionsController, AnalyticsController, SearchAnalyticsController, CardsController, PayoutSchedulesController, AccountDeletionController, TeamController, ProductImportController, ProductPhotoColorsController, PreordersController, SellerIdentityController, AdminIdentityController, HubPackagesController, HubOrdersController, AdminHubPackagesController, HubMoneyController, AdminHubMoneyController, HubsController, AdminHubsController, RecruitmentController, SellerTaxFormsController, AdminTaxController, AdminCategoryCommissionsController, SellerCategoryCommissionsController, AdminAccountingController, AdminCommissionInvoicesController, SellerCommissionInvoicesController, AdminOrderInvoicesController, SellerOrderInvoicesController, AdminPayoutBatchesController, AdminReadinessController, CapacityController, AdminBankReferencesController, AdminPaidHistoryController],
  providers: [
    DbService,
    IdentityVerificationService,
    HubsService,
    HubsAdminService,
    HubDeliveryService,
    HubMoneyService,
    HubPackagesService,
    HubPilotService,
    SettingsService,
    AvailabilityService,
    PickupDistanceService,
    SupabaseAdminService,
    CatalogService,
    ProductTranslationsService,
    FxRatesService,
    AccountService,
    CartService,
    CheckoutService,
    OrdersService,
    SellerLocationsService,
    SellerService,
    SellerBalanceService,
    TaxFormsService,
    CategoryCommissionsService,
    AccountingPeriodsService,
    CommissionInvoicesService,
    OrderInvoicesService,
    PayoutBatchesService,
    HealthService, CapacityService, LiveReadinessService,
    PayoutRemindersService,
    BankReferencesService,
    PaidHistoryService,
    ProductAiService,
    ProductPhotoColorsService,
    ProductVideoService,
    ProductImportService,
    PreordersService,
    MessagingService,
    ChatModerationService,
    SellerRepliesService,
    SupportService,
    AdminService,
    RecruitmentService,
    JobsService,
    MailService,
    TaxService,
    StripeTaxService,
    ShippoService,
    ShippingService,
    StripeService,
    PaypalService,
    MoncashService,
    MoncashPaymentsService,
    PaymentsService,
    ProcessorFeesService,
    ProcessorPayoutsService,
    PoliciesService,
    PaymentIncidentsService,
    DisputeResponseService,
    ChargebackPolicyService,
    NotificationsService,
    ReturnsService,
    ReturnPolicyService,
    CancellationsService,
    CouponsService,
    AffiliatesService,
    SharesService,
    OffersService,
    FlashDealsService,
    AnalyticsService,
    SearchAnalyticsService,
    AlertsService,
    RecommendationsService,
    CardsService,
    PayoutSchedulesService,
    TeamService,
    ShippingSettlementService,
    AccountDeletionService,
    AccountExportService,
    DataRetentionService,
    // Rate-limit counters: in this instance's memory, or shared in Postgres when RATE_LIMIT_STORE=postgres (several instances).
    { provide: ThrottlerStorage, inject: [DbService], useFactory: (db: DbService) => (config.rateLimitStore === 'postgres' ? new PgThrottlerStorage(db) : new ThrottlerStorageService()) },
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: MfaGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    { provide: APP_GUARD, useClass: UploadBudgetGuard },
  ],
})
export class AppModule {}
