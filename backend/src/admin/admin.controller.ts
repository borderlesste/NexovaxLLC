import { ProductTranslationsService } from '../catalog/product-translations.service';
import { FxRatesService } from '../fx/fx-rates.service';
import { ProcessorFeesService } from '../payments/processor-fees.service';
import { SellerBalanceService } from '../seller/seller-balance.service';
import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Post, Put, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { IsCleanText, IsCountryCode, IsEmailAddress, IsPaymentReference, IsPersonName, ToNumber } from '../common/validators';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { badRequest } from '../common/errors';
import { AdminService } from './admin.service';
import { REJECTION_LIMITS } from './payout-rejection-reasons';
import { staffGuides } from './staff-guides';
import { requestLocale } from '../common/i18n-errors';
import { OrdersService } from '../orders/orders.service';
import { ShippingService } from '../shipping/shipping.service';
import { OnboardingDto } from '../seller/seller.controller';
import type { PayoutAction, ProductSuspensionAction, SellerAdminAction } from './admin.service';
import { TAX_CLASSES, type TaxClass } from '../tax/tax-calc';

export class AttributeOptionDto {
  @IsOptional() @Matches(/^[a-z0-9_]{1,40}$/, { message: 'El código de la opción solo puede contener minúsculas, números y guiones bajos.' }) value?: string;
  @IsCleanText(1, 60) label: string;
  @IsOptional() @IsCleanText(0, 60) labelEn?: string;
}

export class AttributeConfigDto {
  @IsIn(['select', 'combobox', 'text']) input: 'select' | 'combobox' | 'text';
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AttributeOptionDto) options: AttributeOptionDto[];
}

export class ApproveDto {
  @IsBoolean({ message: 'Valor inválido.' }) approve: boolean;
}
export class VerifyPayoutAccountDto extends ApproveDto {
  /** Causes chosen in the list, required to reject (the store sees them). */
  @IsOptional() @IsArray() @ArrayMaxSize(REJECTION_LIMITS.reasons) @IsString({ each: true }) @MaxLength(40, { each: true }) reasonIds?: string[];
}

export class UserStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED']) status: 'ACTIVE' | 'SUSPENDED';
  /** Required to suspend; kept in the audit trail. */
  @IsOptional() @IsCleanText(0, 300) reason?: string;
}

export class ModerateDto {
  @IsIn(['APPROVE', 'REJECT', 'REQUEST_CHANGES']) decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
  @IsOptional() @IsCleanText(0, 300) note?: string;
}
export class ProductSuspensionDto {
  /** Always explicit: the same call must never suspend or reactivate depending on the product's current state. */
  @IsIn(['SUSPEND', 'REACTIVATE'], { message: 'Indica si quieres suspender o reactivar el producto. Recarga la página si no ves la opción.' })
  action: ProductSuspensionAction;
  /** Required to suspend. */
  @IsOptional() @IsCleanText(0, 300) reason?: string;
}
export class SellerActionDto {
  @IsIn(['APPROVE', 'REJECT', 'SUSPEND', 'REACTIVATE', 'VERIFY', 'REJECT_VERIFICATION', 'REVOKE_IDENTITY'])
  action: SellerAdminAction;
  @IsOptional() @IsCleanText(0, 300) reason?: string;
}
export class SellerCommissionDto {
  @ToNumber() @IsNumber({ maxDecimalPlaces: 4 }, { message: 'La comisión debe ser un número.' }) @Min(0) @Max(0.5) rate: number;
  @IsOptional() @IsString() @MaxLength(40) until?: string;
  @IsOptional() @IsCleanText(0, 120) note?: string;
}
export class CreateSellerDto extends OnboardingDto {
  @IsPersonName(3, 120) ownerName: string;
  @IsEmailAddress() ownerEmail: string;
  @IsOptional() @IsString() @Length(8, 72) password?: string;
}
export class CategoryDto {
  @IsCleanText(2, 80) name: string;
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
  @IsOptional() @ToNumber() @IsInt({ message: 'El orden debe ser un número entero.' }) @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsCleanText(0, 500) description?: string;
  @IsOptional() @IsIn(TAX_CLASSES, { message: 'Categoría fiscal inválida.' }) taxClass?: TaxClass;
}
export class PayoutActionDto {
  @IsIn(['APPROVE', 'START', 'MARK_PAID', 'NOT_PAID', 'CANCEL']) action: PayoutAction;
  @IsOptional() @IsPaymentReference() reference?: string;
  @IsOptional() @IsCleanText(0, 300) reason?: string;
  /** NOT_PAID only: the admin checked with the bank that the transfer didn't go out or came back. */
  @IsOptional() @IsBoolean() confirmed?: boolean;
}
export class TransferDto {
  @IsOptional() @IsPaymentReference() reference?: string;
  @IsOptional() @IsCleanText(0, 300) reason?: string;
}
export class TaxRemittanceDto {
  @ToNumber() @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El monto debe ser un número con hasta 2 decimales.' }) @Min(0.01) @Max(100000000) amount: number;
  @IsPaymentReference() reference: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Fecha inválida.' }) periodFrom?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Fecha inválida.' }) periodTo?: string;
  @IsOptional() @IsCleanText(0, 300) notes?: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
/** Credit / charge to a store's balance, or a debt the store paid by bank transfer (Admin → Vendedores). */
export class SellerAdjustmentDto {
  @IsIn(['CREDIT', 'DEBIT', 'DEBT_PAYMENT']) kind: 'CREDIT' | 'DEBIT' | 'DEBT_PAYMENT';
  @ToNumber() @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El monto debe ser un número con hasta 2 decimales.' }) @Min(0.01) @Max(1000000) amount: number;
  @IsOptional() @IsCleanText(0, 80) reason?: string;
  @IsCleanText(10, 500) note: string;
  @IsOptional() @IsPaymentReference() reference?: string;
  @IsString() @Length(8, 80) idempotencyKey: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
export class SellerReserveOverrideDto {
  @IsIn(['EXEMPT', 'CUSTOM']) mode: 'EXEMPT' | 'CUSTOM';
  @IsOptional() @ToNumber() @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El porcentaje debe ser un número.' }) @Min(0) @Max(100) percent?: number;
  @IsOptional() @ToNumber() @IsInt() @Min(1) @Max(365) holdDays?: number;
  @IsCleanText(5, 300) note: string;
}
export class SellerReserveReleaseDto {
  @IsCleanText(5, 300) note: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
export class SettingsDto {
  @IsOptional() @IsObject() settings?: Record<string, any>;
  @IsOptional() @ToNumber() @IsNumber({ maxDecimalPlaces: 4 }, { message: 'La comisión debe ser un número.' }) @Min(0) @Max(0.5) commissionRate?: number;
}
export class TaxRateDto {
  @IsCountryCode() countryCode: string;
  @IsCleanText(1, 40) taxName: string;
  @ToNumber() @IsNumber({ maxDecimalPlaces: 4 }, { message: 'La tasa debe ser un número.' }) @Min(0) @Max(0.99) rate: number;
  @IsOptional() @ToNumber() @IsNumber({ maxDecimalPlaces: 4 }, { message: 'La tasa debe ser un número.' }) @Min(0) @Max(0.99) reducedRate?: number | null;
  @IsOptional() @IsBoolean() appliesToShipping?: boolean;
  @IsOptional() @IsBoolean() pricesIncludeTax?: boolean;
  @IsOptional() @IsIn(['RATES', 'STRIPE_TAX']) calculationProvider?: 'RATES' | 'STRIPE_TAX';
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsCleanText(0, 300) notes?: string;
}
export class TaxRegionRateDto {
  @IsCountryCode() countryCode: string;
  @Matches(/^[A-Za-z0-9]{1,6}$/, { message: 'Código de estado o provincia inválido.' }) regionCode: string;
  @IsOptional() @IsCleanText(0, 80) regionName?: string;
  @IsCleanText(1, 40) taxName: string;
  @ToNumber() @IsNumber({ maxDecimalPlaces: 6 }, { message: 'La tasa debe ser un número.' }) @Min(0) @Max(0.99) rate: number;
  @IsOptional() @ToNumber() @IsNumber({ maxDecimalPlaces: 6 }, { message: 'La tasa debe ser un número.' }) @Min(0) @Max(0.99) reducedRate?: number | null;
  @IsOptional() @IsBoolean() appliesToShipping?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsCleanText(0, 300) notes?: string;
}
export class RoleDto {
  @IsIn(['CUSTOMER', 'SELLER', 'SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN']) role: any;
  @IsBoolean() grant: boolean;
}

export class AdminTrackingDto {
  @IsIn(['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'EXCEPTION']) status: 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'EXCEPTION';
  @IsOptional() @IsCleanText(0, 200) detail?: string;
}

export class FeaturedOrderDto {
  @IsArray() @ArrayMaxSize(12) @IsUUID('all', { each: true }) productIds: string[];
}

export class FeaturedDto {
  @IsBoolean() featured: boolean;
}

@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly orders: OrdersService,
    private readonly shipping: ShippingService,
    private readonly translations: ProductTranslationsService,
    private readonly fx: FxRatesService,
    private readonly processorFees: ProcessorFeesService,
    private readonly sellerBalances: SellerBalanceService,
  ) {}

  /** Diagnostic: throws an unexpected error so the team can confirm it reaches Sentry. Super admins only. */
  @Roles('SUPER_ADMIN')
  @Post('system/sentry-test')
  sentryTest() {
    throw new Error(`Sentry test error ${Date.now()}`);
  }

  /** Stores in the Google Merchant Center feed: external_seller_id, own feed and products. */
  @Roles('ADMIN')
  @Get('google/merchant-stores')
  merchantStores() {
    return this.admin.merchantStores();
  }

  /** Shippo carrier accounts and whether they can issue labels (blocked ones aren't offered at checkout). */
  @Roles('ADMIN')
  @Get('shipping/carriers')
  shippingCarriers() {
    return this.shipping.carrierAccounts();
  }

  @Roles('ADMIN')
  @Post('shipping/carriers/:id/recheck')
  recheckCarrier(@Param('id') id: string) {
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) throw badRequest('CARRIER_INVALID', 'Transportadora inválida.');
    return this.shipping.recheckCarrier(id);
  }

  /** Panel guides for the staff roles the caller has (kept out of the public web bundle). */
  @Roles('MODERATOR', 'SUPPORT')
  @Header('Cache-Control', 'private, no-store')
  @Get('guides')
  guides(@CurrentUser() u: RequestUser, @Req() req: any) {
    return staffGuides(u.roles, requestLocale(req));
  }

  @Roles('MODERATOR', 'SUPPORT')
  @Get('dashboard')
  dashboard(@CurrentUser() u: RequestUser, @Query('days') days?: string) {
    return this.admin.dashboard(u, Math.min(Math.max(Number(days) || 30, 7), 365));
  }

  // products / moderation
  @Roles('MODERATOR')
  @Get('products')
  products(@Query() q: Record<string, string>) {
    return this.admin.products({ status: q.status, search: q.search, categoryId: q.categoryId, sellerId: q.sellerId, page: Number(q.page) || 1, pageSize: Number(q.pageSize) || undefined });
  }

  @Roles('MODERATOR')
  @Get('products/:id/review')
  review(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.productReview(id);
  }

  @Roles('MODERATOR')
  @Post('products/:id/moderate')
  moderate(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerateDto) {
    return this.admin.moderate(user, id, dto.decision, dto.note);
  }

  @Roles('MODERATOR')
  @Get('featured')
  featuredList() {
    return this.admin.featuredList();
  }

  @Roles('MODERATOR')
  @Post('featured/order')
  reorderFeatured(@Body() dto: FeaturedOrderDto) {
    return this.admin.reorderFeatured(dto.productIds);
  }

  @Roles('MODERATOR')
  @Post('products/:id/featured')
  featured(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FeaturedDto) {
    return this.admin.setFeatured(user, id, dto.featured);
  }

  @Roles('MODERATOR')
  @Post('products/:id/suspend')
  suspend(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductSuspensionDto) {
    return this.admin.setProductSuspension(user, id, dto.action, dto.reason);
  }

  // orders
  @Roles('SUPPORT', 'MODERATOR')
  @Get('orders')
  ordersList(@Query() q: Record<string, string>) {
    return this.orders.list({ kind: 'admin' }, { status: q.status, search: q.search, sellerId: q.sellerId, from: q.from, to: q.to, page: Number(q.page) || 1, pageSize: Number(q.pageSize) || undefined });
  }

  @Roles('SUPPORT', 'MODERATOR')
  @Get('orders/counts')
  ordersCounts() {
    return this.orders.statusCounts({ kind: 'admin' });
  }

  @Roles('SUPPORT', 'MODERATOR')
  @Get('orders/:id')
  order(@Param('id') id: string) {
    return this.orders.detail({ kind: 'admin' }, id);
  }

  @Roles('SUPPORT')
  @Post('shipments/:id/picked-up')
  pickedUp(@CurrentUser() u: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.confirmPickup({ kind: 'admin', userId: u.id }, id);
  }

  @Roles('SUPPORT')
  @Post('shipments/:id/extend-pickup')
  extendPickup(@CurrentUser() u: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.extendPickup({ kind: 'admin', userId: u.id }, id);
  }

  @Roles('SUPPORT')
  @Post('shipments/:id/tracking')
  tracking(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminTrackingDto) {
    return this.orders.updateTracking({ kind: 'admin' }, id, dto.status, dto.detail);
  }

  @Roles('SUPPORT')
  @Post('shipments/:id/refresh-tracking')
  refreshTracking(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.refreshShipmentTracking({ kind: 'admin' }, id);
  }

  // sellers
  @Roles('MODERATOR')
  @Get('sellers')
  sellers(@CurrentUser() u: RequestUser, @Query() q: Record<string, string>) {
    return this.admin.sellersList(u, { status: q.status, search: q.search, page: Number(q.page) || 1 });
  }

  @Roles('MODERATOR')
  @Get('sellers/:id')
  seller(@CurrentUser() u: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.sellerDetail(u, id);
  }

  @Roles('MODERATOR')
  @Post('sellers/:id/action')
  sellerAction(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerActionDto) {
    return this.admin.sellerAction(user, id, dto.action, dto.reason);
  }

  @Roles('ADMIN')
  @Put('sellers/:id/commission')
  setSellerCommission(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerCommissionDto) {
    return this.admin.setSellerCommission(user, id, dto);
  }

  @Roles('ADMIN')
  @Delete('sellers/:id/commission')
  endSellerCommission(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.endSellerCommission(user, id);
  }

  @Roles('ADMIN')
  @Post('sellers')
  createSeller(@CurrentUser() user: RequestUser, @Body() dto: CreateSellerDto) {
    return this.admin.createSeller(user, dto);
  }

  /** Admin → Métodos de cobro: payout methods of every store (pending, verified, rejected, all) with the count of each. */
  @Roles('ADMIN')
  @Get('payout-accounts')
  payoutAccountsQueue(@Query('status') status?: string, @Query('q') q?: string, @Query('page') page?: string) {
    return this.admin.payoutAccountsQueue({ status, q: q?.slice(0, 80), page });
  }

  @Roles('ADMIN')
  @Get('payout-accounts/rejection-reasons')
  payoutRejectionReasons() {
    return this.admin.payoutRejectionReasons();
  }

  @Roles('ADMIN')
  @Get('payout-accounts/:id/details')
  payoutAccountDetails(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.payoutAccountDetails(user, id);
  }

  @Roles('ADMIN')
  @Post('payout-accounts/:id/verify')
  verifyAccount(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyPayoutAccountDto) {
    return this.admin.verifyPayoutAccount(user, id, dto.approve, dto.reasonIds);
  }

  // categories
  @Roles('MODERATOR')
  @Get('categories')
  categories(@Query() q: Record<string, string>) {
    return this.admin.categoriesAdmin({ search: q.search, status: q.status });
  }

  @Roles('ADMIN')
  @Post('categories')
  createCategory(@Body() dto: CategoryDto) {
    return this.admin.saveCategory(dto);
  }

  @Roles('ADMIN')
  @Put('categories/:id')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryDto) {
    return this.admin.saveCategory({ ...dto, id });
  }

  @Roles('MODERATOR')
  @Get('categories/:id/attributes')
  categoryAttributes(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.categoryAttributes(id);
  }

  @Roles('ADMIN')
  @Put('attributes/:id')
  updateAttribute(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AttributeConfigDto) {
    return this.admin.updateAttributeConfig(id, dto);
  }

  @Roles('ADMIN')
  @Delete('categories/:id')
  archiveCategory(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.archiveCategory(id);
  }

  // commissions / payouts / finance
  @Roles('ADMIN')
  @Get('commissions')
  commissions(@Query() q: Record<string, string>) {
    return this.admin.commissions({ from: q.from, to: q.to });
  }

  @Roles('ADMIN')
  @Get('payouts')
  payouts(@Query('status') status?: string) {
    return this.admin.payouts({ status });
  }

  /** Admin → Solicitudes de retiro: payouts by stage (pending, approved, paid, closed, all) with counts and totals. */
  @Roles('ADMIN')
  @Get('payout-requests')
  payoutRequests(@Query('stage') stage?: string, @Query('q') q?: string) {
    return this.admin.payoutRequests({ stage, q: q?.slice(0, 80) });
  }

  @Roles('ADMIN')
  @Post('payouts/:id/action')
  payoutAction(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PayoutActionDto) {
    return this.admin.payoutAction(user, id, dto.action, dto);
  }

  @Roles('ADMIN')
  @Get('finance')
  finance(@Query('days') days?: string) {
    return this.admin.finance(Math.min(Math.max(Number(days) || 30, 7), 365));
  }

  @Roles('ADMIN')
  @Post('finance/tax-remittances')
  recordTaxRemittance(@CurrentUser() user: RequestUser, @Body() dto: TaxRemittanceDto) {
    return this.admin.recordTaxRemittance(user, dto);
  }

  /** Stripe/PayPal fee in manual review: look it up again on the next run of the fee job. */
  @Roles('ADMIN')
  @Post('finance/processor-fees/:chargeId/retry')
  retryProcessorFee(@Param('chargeId', ParseUUIDPipe) chargeId: string) {
    return this.processorFees.retry(chargeId);
  }

  /** Stores that owe the marketplace (refunds or charges after their money was paid out). */
  @Roles('ADMIN')
  @Get('finance/seller-debts')
  sellerDebts() {
    return this.sellerBalances.debts();
  }

  /** Balance, debt and team adjustments of one store. */
  @Roles('ADMIN')
  @Get('sellers/:id/balance')
  sellerBalance(@Param('id', ParseUUIDPipe) id: string) {
    return this.sellerBalances.summary(id);
  }

  @Roles('ADMIN')
  @Post('sellers/:id/balance-adjustments')
  sellerAdjustment(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerAdjustmentDto) {
    return this.sellerBalances.adjust(user, id, { ...dto, reason: dto.reason ?? '' });
  }

  /** Rolling reserve of one store: held money, its rule and the team exception. */
  @Roles('ADMIN')
  @Get('sellers/:id/reserve')
  sellerReserve(@Param('id', ParseUUIDPipe) id: string) {
    return this.sellerBalances.reserveSummary(id);
  }

  @Roles('ADMIN')
  @Put('sellers/:id/reserve-override')
  sellerReserveOverride(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerReserveOverrideDto) {
    return this.sellerBalances.setReserveOverride(user, id, dto);
  }

  @Roles('ADMIN')
  @Delete('sellers/:id/reserve-override')
  clearSellerReserveOverride(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sellerBalances.clearReserveOverride(user, id);
  }

  @Roles('ADMIN')
  @Post('sellers/:id/reserve/release')
  releaseSellerReserve(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerReserveReleaseDto) {
    return this.sellerBalances.releaseReserveEarly(user, id, dto);
  }

  /** The store's account statement (Vendedor → Finanzas → Estado de cuenta), always with the platform commission of each sale. */
  @Roles('ADMIN')
  @Get('sellers/:id/statement')
  sellerStatement(@Param('id', ParseUUIDPipe) id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.sellerBalances.statement(id, { from, to });
  }

  @Roles('ADMIN')
  @Post('finance/reconcile-sales')
  reconcileSales(@CurrentUser() user: RequestUser) {
    return this.admin.reconcileSales(user);
  }

  @Roles('ADMIN')
  @Get('transfers')
  transfers() {
    return this.admin.pendingTransfers();
  }

  @Roles('ADMIN')
  @Get('transfers/closed')
  closedTransfers(@Query('q') q?: string) {
    return this.admin.closedTransfers(typeof q === 'string' ? q : '');
  }

  @Roles('ADMIN')
  @Post('transfers/:id/confirm')
  confirmTransfer(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDto) {
    return this.admin.confirmTransfer(user, id, dto.reference ?? '');
  }

  @Roles('ADMIN')
  @Post('transfers/:id/reject')
  rejectTransfer(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDto) {
    return this.admin.rejectTransfer(user, id, dto.reason ?? '');
  }

  // settings
  @Roles('ADMIN')
  @Get('settings')
  settings() {
    return this.admin.getSettings();
  }

  @Roles('ADMIN')
  @Put('settings')
  updateSettings(@CurrentUser() user: RequestUser, @Body() dto: SettingsDto) {
    return this.admin.updateSettings(user, { ...(dto.settings ?? {}), commissionRate: dto.commissionRate });
  }

  /** Product translations: queue counts and whether the provider key is set. */
  @Roles('ADMIN')
  @Get('product-translations')
  productTranslations() {
    return this.translations.status();
  }

  /** Exchange rates: current rates, rates waiting for approval and the last fetches. */
  @Roles('ADMIN')
  @Get('fx-rates')
  fxRates() {
    return this.fx.status();
  }

  /** Fetches the rates now (even when the daily job is off), so the admin can check the provider. */
  @Roles('ADMIN')
  @Post('fx-rates/refresh')
  async refreshFxRates(@CurrentUser() user: RequestUser) {
    try {
      return { summary: await this.fx.refresh({ force: true, actorUserId: user.id }) };
    } catch (e: any) {
      throw badRequest('FX_REFRESH_FAILED', String(e?.message ?? e).slice(0, 500));
    }
  }

  /** Approves or rejects a rate held because it moved more than the allowed change. */
  @Roles('ADMIN')
  @Post('fx-rates/:id/:decision')
  reviewFxRate(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('decision') decision: string) {
    if (decision !== 'approve' && decision !== 'reject') throw badRequest('FX_DECISION_INVALID', 'Decisión inválida.');
    return this.fx.review(id, decision === 'approve', user.id);
  }

  /** Queues every product that was never translated (or whose translation failed). */
  @Roles('ADMIN')
  @Post('product-translations/translate-all')
  translateAllProducts() {
    return this.translations.enqueueAll();
  }

  @Roles('ADMIN')
  @Post('settings/seo-image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2, parts: 4 } }))
  uploadSeoImage(@CurrentUser() user: RequestUser, @UploadedFile() file: Express.Multer.File) {
    return this.admin.uploadSeoImage(user, file);
  }

  // tax rates (destination country)
  @Roles('ADMIN')
  @Get('tax-rates')
  taxRates() {
    return this.admin.taxRates();
  }

  @Roles('ADMIN')
  @Put('tax-rates')
  saveTaxRate(@CurrentUser() user: RequestUser, @Body() dto: TaxRateDto) {
    return this.admin.saveTaxRate(user, dto);
  }

  @Roles('ADMIN')
  @Delete('tax-rates/:country')
  deleteTaxRate(@Param('country') country: string) {
    return this.admin.deleteTaxRate(country);
  }

  // tax rates by state / province (override the country rate)
  @Roles('ADMIN')
  @Get('tax-rates/:country/regions')
  taxRegionRates(@Param('country') country: string) {
    return this.admin.taxRegionRates(country);
  }

  @Roles('ADMIN')
  @Put('tax-rates/regions')
  saveTaxRegionRate(@CurrentUser() user: RequestUser, @Body() dto: TaxRegionRateDto) {
    return this.admin.saveTaxRegionRate(user, dto);
  }

  @Roles('ADMIN')
  @Delete('tax-rates/:country/regions/:region')
  deleteTaxRegionRate(@Param('country') country: string, @Param('region') region: string) {
    return this.admin.deleteTaxRegionRate(country, region);
  }

  // users
  @Roles('ADMIN')
  @Get('users')
  users(@Query() q: Record<string, string>) {
    return this.admin.users({ search: q.search, role: q.role, page: Number(q.page) || 1 });
  }

  @Roles('ADMIN')
  @Post('users/:id/roles')
  setRole(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleDto) {
    return this.admin.setRole(user, id, dto.role, dto.grant);
  }

  @Roles('ADMIN')
  @Post('users/:id/status')
  setStatus(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UserStatusDto) {
    return this.admin.setUserStatus(user, id, dto.status, dto.reason);
  }
}
