import { requestLocale } from '../common/i18n-errors';
import type { Request } from 'express';
import { Body, Controller, Delete, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UploadedFiles, UseInterceptors, Req } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { IsAddressLine, IsBankAccountNumber, IsBusinessName, IsCleanMultiline, IsCleanText, IsCountryCode, IsCurrencyCode, IsDocumentId, IsEmailAddress, IsHexColor, IsMeasure, IsMoney, IsPersonName, IsPersonNameOrBusiness, IsPhone, IsPlaceName, IsPostalCode, IsSku, IsSlug, IsSwiftOrRouting, IsTaxId, IsTimeZone, IsTrackingNumber, IsWebUrl, ToNumber } from '../common/validators';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min,
  ValidateIf, ValidateNested,
} from 'class-validator';
import { CurrentUser, FreshUser, RequestUser, RequireMfa, requireSeller, requireSellerOwner, SellerArea, sellerCan } from '../auth/auth';
import { SELLER_PAYOUT_METHODS, SellerPayoutMethod, SellerService } from './seller.service';
import { SellerBalanceService } from './seller-balance.service';
import { SellerLocationsService } from './seller-locations.service';
import { OrdersService } from '../orders/orders.service';
import { CARRIERS } from '../shipping/shipping.service';
import { AlertsService } from '../analytics/alerts.service';
import { DbService } from '../db/db.service';
import { badRequest } from '../common/errors';
import { AvailabilityService } from '../geo/availability';
import { ProductTranslationsService } from '../catalog/product-translations.service';
import { PRODUCT_AI_LOCALES, PRODUCT_AI_MAX_IMAGE_BYTES, PRODUCT_AI_MAX_IMAGES, ProductAiService } from './product-ai.service';
import { ProductVideoService } from './product-video.service';
import { PRODUCT_VIDEO_TYPES } from './product-video';
import { TAX_CLASSES, type TaxClass } from '../tax/tax-calc';

const PHONE = /^\+?[0-9][0-9 ().-]{5,47}$/;
const upload = { limits: { fileSize: 8 * 1024 * 1024, files: 8, fields: 10, parts: 20 } };
const aiUpload = { limits: { fileSize: PRODUCT_AI_MAX_IMAGE_BYTES, files: PRODUCT_AI_MAX_IMAGES, fields: 5, parts: 10, fieldSize: 1024 } };

/** «Empieza con una foto» / «Sugerir con IA»: photos as files, or the saved product's own gallery. */
export class ProductAiDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsIn([...PRODUCT_AI_LOCALES]) locale?: string;
}

export class DestinationsDto {
  @IsIn(['ALL', 'DOMESTIC', 'ONLY', 'EXCEPT']) mode!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(300) @IsString({ each: true }) countries?: string[];
  @IsOptional() @IsString() @MaxLength(300) note?: string | null;
}

class FreeShippingDto {
  @IsBoolean() enabled: boolean;
  @IsArray() @ArrayMaxSize(249) @IsString({ each: true }) countries: string[];
  @IsOptional() @Matches(/^\d{1,16}(?:\.\d{1,2})?$/, { message: 'Indica un importe positivo o cero con hasta dos decimales.' })
  minimumSubtotal?: string | null;
  @IsOptional() @IsCurrencyCode() expectedCurrency?: string;
}

export class ProductStatusDto {
  @IsIn(['PAUSE', 'RESUME', 'ARCHIVE']) action: 'PAUSE' | 'RESUME' | 'ARCHIVE';
}

export class PayoutAccountActionDto {
  @IsIn(['PRIMARY', 'DISABLE']) action: 'PRIMARY' | 'DISABLE';
}

export class ShipFromDto {
  @IsPersonName(2, 120) contactName: string;
  @IsAddressLine(3, 200) line1: string;
  @IsOptional() @IsAddressLine(1, 200) line2?: string;
  @IsCountryCode() countryCode: string;
  @IsPlaceName(2, 100) city: string;
  @IsOptional() @IsPlaceName(2, 80) region?: string;
  @IsOptional() @IsPostalCode() postalCode?: string;
  @IsPhone() phone: string;
}

export class StorePickupDto {
  @IsBoolean() enabled: boolean;
  @IsOptional() @IsCleanText(0, 200) hours?: string;
  @IsOptional() @IsCleanMultiline(0, 500) instructions?: string;
}

/** One address of the store with its pickup details. */
export class StoreLocationDto extends ShipFromDto {
  @IsCleanText(2, 60) label: string;
  @IsBoolean() pickupEnabled: boolean;
  @IsOptional() @IsCleanText(0, 200) pickupHours?: string;
  @IsOptional() @IsCleanMultiline(0, 500) pickupInstructions?: string;
}

export class CloseLocationDto {
  /** Address that receives the stock of the one being closed. */
  @IsOptional() @IsUUID() moveTo?: string;
}

export class TransferDto {
  @IsUUID() variantId: string;
  @IsUUID() fromLocationId: string;
  @IsUUID() toLocationId: string;
  @ToNumber() @IsInt({ message: 'La cantidad debe ser un número entero.' }) @Min(1) @Max(1_000_000) quantity: number;
  /** A retry of the same request is applied only once. */
  @IsOptional() @IsUUID() requestId?: string;
}

export class OnboardingDto {
  /** Seller terms (current version), the marketplace commission and the content policies. */
  @IsBoolean() acceptTerms: boolean;
  @IsBusinessName(3, 80) storeName: string;
  @IsOptional() @IsCleanText(0, 200) shortDescription?: string;
  @IsOptional() @IsEmailAddress() supportEmail?: string;
  @IsOptional() @IsPhone() supportPhone?: string;
  // Fiscal data: optional; each field is validated only when it is sent.
  @IsOptional() @IsBusinessName(3, 160) legalName?: string;
  @IsOptional() @IsIn(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'COMPANY', 'PARTNERSHIP', 'NONPROFIT', 'OTHER']) entityType?: any;
  @IsOptional() @IsCountryCode() countryCode?: string;
  @IsOptional() @IsTaxId() taxId?: string;
  @IsOptional() @IsTimeZone() timezone?: string;
  @ValidateNested() @Type(() => ShipFromDto) address: ShipFromDto;
  /** First-visit campaign (utm_*); cleaned by normalizeAcquisition and dropped when older than the attribution window. */
  @IsOptional() @IsObject() acquisition?: Record<string, unknown>;
}

export class LegalDto {
  @IsBusinessName(3, 160) legalName: string;
  @IsOptional() @IsIn(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'COMPANY', 'PARTNERSHIP', 'NONPROFIT', 'OTHER']) entityType?: any;
  @IsOptional() @IsCountryCode() countryCode?: string;
  /** Left out keeps the tax ID already stored. */
  @IsOptional() @IsTaxId() taxId?: string;
}

export class StoreDto {
  @IsOptional() @IsBusinessName(3, 80) displayName?: string;
  @IsOptional() @IsCleanText(0, 200) shortDescription?: string;
  @IsOptional() @IsCleanMultiline(0, 3000) description?: string;
  @IsOptional() @IsEmailAddress() supportEmail?: string;
  @IsOptional() @IsPhone() supportPhone?: string;
}

/** The store's hero: headline, subtitle and up to 12 of its own products sliding behind them. */
export class StoreHeroDto {
  @IsBoolean() enabled: boolean;
  @IsOptional() @IsCleanText(0, 90) title?: string;
  @IsOptional() @IsCleanText(0, 240) subtitle?: string;
  @IsArray() @ArrayMaxSize(12) @IsUUID('all', { each: true }) productIds: string[];
}

class OptionValueDto {
  @IsCleanText(1, 40) label: string;
  @IsOptional() @IsHexColor() swatch?: string | null;
}
class OptionDto {
  @IsCleanText(1, 40) name: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => OptionValueDto) values: OptionValueDto[];
}
class VariantStockDto {
  @IsUUID() locationId: string;
  @ToNumber() @IsInt({ message: 'El stock debe ser un número entero.' }) @Min(0, { message: 'El stock no puede ser negativo.' }) @Max(1_000_000) stock: number;
}
class VariantDto {
  @IsOptional() @IsUUID() id?: string;
  /** Optional: left empty, the server generates it (or keeps the variant's current one). */
  @IsOptional() @IsSku() sku?: string;
  @IsOptional() @IsObject() optionValues?: Record<string, string>;
  @ToNumber() @IsMoney(0.01) price: number;
  @IsOptional() @ToNumber() @IsMoney(0.01) compareAtPrice?: number | null;
  @ToNumber() @IsInt({ message: 'El stock debe ser un número entero.' }) @Min(0, { message: 'El stock no puede ser negativo.' }) @Max(1_000_000) stock: number;
  /** Stock at each address of a store that has several; `stock` is then only their sum. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => VariantStockDto) stocks?: VariantStockDto[];
  @IsOptional() @ToNumber() @IsMeasure(1000, 'El peso') weightKg?: number | null;
  @IsOptional() @ToNumber() @IsMeasure(300, 'El largo') lengthCm?: number | null;
  @IsOptional() @ToNumber() @IsMeasure(300, 'El ancho') widthCm?: number | null;
  @IsOptional() @ToNumber() @IsMeasure(300, 'El alto') heightCm?: number | null;
}
/** «Video del producto», step 1: what the browser is about to upload (read from the file itself). */
class VideoStartDto {
  @IsIn([...PRODUCT_VIDEO_TYPES]) mimeType: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(2 * 1024 * 1024 * 1024) sizeBytes: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(3600) durationSeconds: number;
  @IsOptional() @IsString() @MaxLength(200) fileName?: string | null;
}
/** Step 2 (multipart, with the optional cover frame as `poster`). */
class VideoCompleteDto {
  @IsUUID() assetId: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) width?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) height?: number;
}
class MediaVariantDto {
  @ValidateIf((_o, value) => value !== null) @IsUUID() variantId: string | null;
}
class AttributeDto {
  @IsUUID() definitionId: string;
  @IsCleanText(0, 200) value: string;
}
class SeoDto {
  @IsOptional() @IsSlug() slug?: string;
  @IsOptional() @IsCleanText(0, 60) metaTitle?: string;
  @IsOptional() @IsCleanText(0, 160) metaDescription?: string;
}
export class ProductDto {
  @IsCleanText(3, 140) title: string;
  @IsUUID() categoryId: string;
  /** Null inherits the category tax class, omission preserves the current override. */
  @IsOptional() @IsIn(TAX_CLASSES, { message: 'Categoría fiscal inválida.' }) taxClass?: TaxClass | null;
  @IsOptional() @IsIn(['NEW', 'USED']) condition?: 'NEW' | 'USED' | null;
  @IsOptional() @IsCleanMultiline(0, 3000) sizeGuide?: string | null;
  @IsOptional() @IsBusinessName(1, 60) brandName?: string | null;
  @IsOptional() @IsCleanText(0, 300) shortDescription?: string | null;
  @IsCleanMultiline(10, 5000) description: string;
  @IsOptional() @IsArray() @ArrayMaxSize(3) @ValidateNested({ each: true }) @Type(() => OptionDto) options?: OptionDto[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => VariantDto) variants: VariantDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => AttributeDto) attributes?: AttributeDto[];
  @IsOptional() @ValidateNested() @Type(() => SeoDto) seo?: SeoDto;
  @IsOptional() @IsIn(['SAVE_DRAFT', 'SUBMIT']) action?: 'SAVE_DRAFT' | 'SUBMIT';
}

/** A seller's correction of one language of a product (title required, the rest optional). */
export class ProductTranslationDto {
  @IsCleanText(1, 300) title: string;
  @IsOptional() @IsCleanText(0, 1000) shortDescription?: string | null;
  @IsOptional() @IsCleanMultiline(0, 8000) description?: string | null;
  @IsOptional() @IsCleanMultiline(0, 6000) sizeGuide?: string | null;
  @IsOptional() @IsCleanText(0, 300) metaTitle?: string | null;
  @IsOptional() @IsCleanText(0, 1000) metaDescription?: string | null;
}

export class AdjustDto {
  @IsUUID() variantId: string;
  /** Address whose stock changes (the main one when left out). */
  @IsOptional() @IsUUID() locationId?: string;
  @IsIn(['SET', 'ADD', 'REMOVE']) mode: 'SET' | 'ADD' | 'REMOVE';
  @ToNumber() @IsInt({ message: 'La cantidad debe ser un número entero.' }) @Min(0) @Max(1_000_000) quantity: number;
  @IsOptional() @IsCleanText(0, 40) reason?: string;
  @IsOptional() @ToNumber() @IsInt({ message: 'El stock mínimo debe ser un número entero.' }) @Min(0) @Max(1_000_000) minStock?: number;
  /** One id per adjustment the seller submits: a retry of the same request is applied only once. */
  @IsOptional() @IsUUID() requestId?: string;
}

export class ShipDto {
  @IsOptional() @IsIn(['LABEL', 'MANUAL']) mode?: 'LABEL' | 'MANUAL';
  @IsOptional() @Matches(/^[A-Z_]{2,30}$/, { message: 'Transportadora inválida.' }) carrierCode?: string;
  @IsOptional() @IsBusinessName(2, 60) carrierName?: string;
  @IsOptional() @IsTrackingNumber() trackingNumber?: string;
  @IsOptional() @IsWebUrl(300) trackingUrl?: string;
}

export class TrackingDto {
  @IsIn(['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'EXCEPTION']) status: 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'EXCEPTION';
  @IsOptional() @IsCleanText(0, 200) detail?: string;
  @IsOptional() @IsPlaceName(2, 80) city?: string;
}

export class PickupDto {
  @Matches(/^\s*\d{3}[\s-]?\d{3}\s*$/, { message: 'Indica el código de retiro de 6 dígitos.' }) code: string;
}

export class PayoutAccountDto {
  @IsIn(SELLER_PAYOUT_METHODS) methodCode: SellerPayoutMethod;
  @IsPersonNameOrBusiness() holderName: string;
  @IsOptional() @IsBusinessName(2, 80) bankName?: string;
  @IsOptional() @IsBankAccountNumber() accountNumber?: string;
  @IsOptional() @IsIn(['CHECKING', 'SAVINGS']) accountType?: string;
  @IsOptional() @IsSwiftOrRouting() routingOrSwift?: string;
  @IsOptional() @IsCountryCode() countryCode?: string;
  /** Account email (PayPal, wallets) or, for Zelle, a US phone number; validated in the service. */
  @IsOptional() @IsString() @Length(0, 254) email?: string;
  @IsOptional() @IsCurrencyCode() currency?: string;
  @IsOptional() @IsCleanText(0, 40) alias?: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
  @IsOptional() @IsDocumentId() documentId?: string;
}

export class PayoutRequestDto {
  @IsUUID() accountId: string;
  @IsOptional() @IsCurrencyCode() currency?: string;
  @ToNumber() @IsMoney(1) amount: number;
  @IsString() @Length(8, 100) idempotencyKey: string;
}

@ApiTags('seller')
@Controller('seller')
export class SellerController {
  constructor(
    private readonly seller: SellerService,
    private readonly orders: OrdersService,
    private readonly alerts: AlertsService,
    private readonly db: DbService,
    private readonly availability: AvailabilityService,
    private readonly translations: ProductTranslationsService,
    private readonly productAi: ProductAiService,
    private readonly storeLocations: SellerLocationsService,
    private readonly balances: SellerBalanceService,
    private readonly videos: ProductVideoService,
  ) {}

  private sid(user: RequestUser, header?: string, area?: SellerArea) {
    return requireSeller(user, header, area).id;
  }

  /** Owner-only: payout accounts and withdrawals. */
  private ownerSid(user: RequestUser, header?: string) {
    return requireSellerOwner(user, header).id;
  }

  @Post('onboarding')
  onboard(@CurrentUser() user: RequestUser, @Body() dto: OnboardingDto, @Req() req: Request) {
    return this.seller.onboard(user, dto, { ip: req.ip ?? null, userAgent: String(req.headers['user-agent'] ?? '') || null, locale: requestLocale(req) });
  }

  @Get('store')
  async store(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    const id = this.sid(user, h);
    const store = await this.seller.store(id);
    if (sellerCan(user, id, 'SETTINGS')) return store;
    // Team members without the SETTINGS area get the storefront summary only: no fiscal identity
    // and no street address or phone of the ship-from location.
    const { legalName, entityType, taxIdLast4, hasTaxId, shipFrom, ...summary } = store;
    return { ...summary, legalName: null, entityType: null, taxIdLast4: null, hasTaxId,
      shipFrom: shipFrom ? { id: shipFrom.id, city: shipFrom.city, region: shipFrom.region, countryCode: shipFrom.countryCode } : null };
  }

  @Put('store/ship-from')
  updateShipFrom(@CurrentUser() user: RequestUser, @Body() dto: ShipFromDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updateShipFrom(this.sid(user, h, 'SETTINGS'), dto);
  }

  @FreshUser()
  @Get('store/pickup')
  storePickup(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.seller.storePickup(this.sid(user, h, 'SETTINGS'));
  }

  @Put('store/pickup')
  updateStorePickup(@CurrentUser() user: RequestUser, @Body() dto: StorePickupDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updateStorePickup(this.sid(user, h, 'SETTINGS'), dto);
  }

  // ---- addresses of the store. Reading them is also needed to manage stock; the street and the phone only to change them.
  @FreshUser()
  @Get('locations')
  locations(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    const id = this.sid(user, h);
    const full = sellerCan(user, id, 'SETTINGS');
    return this.storeLocations.list(full ? id : this.sid(user, h, 'PRODUCTS'), full);
  }

  @Post('locations')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  createLocation(@CurrentUser() user: RequestUser, @Body() dto: StoreLocationDto, @Headers('x-seller-id') h?: string) {
    return this.storeLocations.create(this.sid(user, h, 'SETTINGS'), dto);
  }

  @Put('locations/:id')
  updateLocation(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StoreLocationDto, @Headers('x-seller-id') h?: string) {
    return this.storeLocations.update(this.sid(user, h, 'SETTINGS'), id, dto);
  }

  @Post('locations/:id/main')
  mainLocation(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.storeLocations.makeMain(this.sid(user, h, 'SETTINGS'), id);
  }

  @Post('locations/:id/close')
  closeLocation(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseLocationDto, @Headers('x-seller-id') h?: string) {
    return this.storeLocations.close(user, this.sid(user, h, 'SETTINGS'), id, dto.moveTo);
  }

  /** Free shipping the store pays for this product (countries and optional store-subtotal minimum). */
  @FreshUser()
  @Get('products/:id/free-shipping')
  productFreeShipping(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.seller.freeShipping(this.sid(user, h, 'PRODUCTS'), id);
  }

  @FreshUser()
  @Put('products/:id/free-shipping')
  setProductFreeShipping(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FreeShippingDto, @Headers('x-seller-id') h?: string) {
    return this.seller.setFreeShipping(this.sid(user, h, 'PRODUCTS'), id, user.id, dto);
  }

  /** Where the store ships to (NX-GEO-001): every destination, only its country, only some, or all but some. */
  @Get('store/destinations')
  storeDestinations(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.availability.get(this.sid(user, h, 'SETTINGS'), null);
  }

  @Put('store/destinations')
  updateStoreDestinations(@CurrentUser() user: RequestUser, @Body() dto: DestinationsDto, @Headers('x-seller-id') h?: string) {
    return this.availability.set(this.sid(user, h, 'SETTINGS'), null, user.id, dto);
  }

  @Get('products/:id/destinations')
  productDestinations(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.availability.get(this.sid(user, h, 'PRODUCTS'), id);
  }

  @Put('products/:id/destinations')
  updateProductDestinations(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DestinationsDto, @Headers('x-seller-id') h?: string) {
    return this.availability.set(this.sid(user, h, 'PRODUCTS'), id, user.id, dto);
  }

  /** Fiscal data: owner only, since it is the store's legal identity. */
  @Put('store/legal')
  @RequireMfa()
  updateLegal(@CurrentUser() user: RequestUser, @Body() dto: LegalDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updateLegal(this.ownerSid(user, h), dto);
  }

  @Put('store')
  updateStore(@CurrentUser() user: RequestUser, @Body() dto: StoreDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updateStore(this.sid(user, h, 'SETTINGS'), dto);
  }

  @Put('store/hero')
  updateStoreHero(@CurrentUser() user: RequestUser, @Body() dto: StoreHeroDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updateStoreHero(this.sid(user, h, 'SETTINGS'), dto);
  }

  @Post('store/:kind')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', upload))
  storeImage(@CurrentUser() user: RequestUser, @Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Headers('x-seller-id') h?: string) {
    if (!['logo', 'banner'].includes(kind) || !file) throw badRequest('INVALID_UPLOAD', 'Archivo inválido.');
    return this.seller.uploadStoreImage(user, this.sid(user, h, 'SETTINGS'), kind as any, file);
  }

  /** Removes the store logo or cover; the storefront then shows the NEXOVAX defaults. */
  @Delete('store/:kind')
  removeStoreImage(@CurrentUser() user: RequestUser, @Param('kind') kind: string, @Headers('x-seller-id') h?: string) {
    if (!['logo', 'banner'].includes(kind)) throw badRequest('INVALID_UPLOAD', 'Archivo inválido.');
    return this.seller.removeStoreImage(this.sid(user, h, 'SETTINGS'), kind as 'logo' | 'banner');
  }

  @Get('setup-steps')
  setupSteps(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.seller.setupSteps(this.sid(user, h, 'STATS'));
  }

  @Get('dashboard')
  dashboard(@CurrentUser() user: RequestUser, @Query('days') days?: string, @Headers('x-seller-id') h?: string) {
    return this.seller.dashboard(this.sid(user, h, 'STATS'), Math.min(Math.max(Number(days) || 30, 7), 365));
  }

  @Get('dashboard/activity')
  dashboardActivity(@CurrentUser() user: RequestUser, @Query('page') page?: string, @Headers('x-seller-id') h?: string) {
    return this.seller.dashboardActivity(this.sid(user, h, 'STATS'), page);
  }

  // products
  @Get('products')
  products(@CurrentUser() user: RequestUser, @Query() q: Record<string, string>, @Headers('x-seller-id') h?: string) {
    return this.seller.listProducts(this.sid(user, h, 'PRODUCTS'), { status: q.status, search: q.search, page: Number(q.page) || 1, pageSize: Number(q.pageSize) || undefined });
  }

  @Get('products/:id')
  product(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.seller.getProduct(this.sid(user, h, 'PRODUCTS'), id);
  }

  /** Translations of a product: automatic ones and the seller's corrections, per language. */
  @Get('products/:id/translations')
  productTranslations(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.translations.sellerView(this.sid(user, h, 'PRODUCTS'), id);
  }

  @Put('products/:id/translations/:locale')
  saveProductTranslation(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('locale') locale: string, @Body() dto: ProductTranslationDto, @Headers('x-seller-id') h?: string) {
    return this.translations.saveManual(this.sid(user, h, 'PRODUCTS'), user.id, id, locale, dto);
  }

  /** Back to the automatic translation for that language. */
  @Delete('products/:id/translations/:locale')
  resetProductTranslation(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('locale') locale: string, @Headers('x-seller-id') h?: string) {
    return this.translations.resetManual(this.sid(user, h, 'PRODUCTS'), id, locale);
  }

  /** Suggests the listing from photos (nothing is saved). Counts against the store's daily AI limit. */
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('products/ai-suggest')
  @UseInterceptors(FilesInterceptor('files', PRODUCT_AI_MAX_IMAGES, aiUpload))
  aiSuggest(@CurrentUser() user: RequestUser, @Body() dto: ProductAiDto, @UploadedFiles() files: Express.Multer.File[], @Headers('x-seller-id') h?: string) {
    return this.productAi.suggest(this.sid(user, h, 'PRODUCTS'), { files: files ?? [], productId: dto.productId, locale: dto.locale });
  }

  @Post('products')
  async createProduct(@CurrentUser() user: RequestUser, @Body() dto: ProductDto, @Headers('x-seller-id') h?: string) {
    const r = await this.seller.saveProduct(user, this.sid(user, h, 'PRODUCTS'), dto);
    if (r?.id) this.productAi.schedulePhotoColors(r.id); // link each photo to its color
    return r;
  }

  @Put('products/:id')
  async updateProduct(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductDto, @Headers('x-seller-id') h?: string) {
    const r = await this.seller.saveProduct(user, this.sid(user, h, 'PRODUCTS'), dto, id);
    this.alerts.touch([id]); // price or stock may have changed: tell waiting buyers
    this.productAi.schedulePhotoColors(id);
    return r;
  }

  @Post('products/:id/status')
  async productStatus(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductStatusDto, @Headers('x-seller-id') h?: string) {
    const r = await this.seller.setProductStatus(user, this.sid(user, h, 'PRODUCTS'), id, dto.action);
    this.alerts.touch([id]);
    return r;
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('products/:id/media')
  @UseInterceptors(FilesInterceptor('files', 8, upload))
  async addMedia(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFiles() files: Express.Multer.File[], @Headers('x-seller-id') h?: string) {
    if (!files?.length) throw badRequest('NO_FILES', 'Selecciona al menos una imagen.');
    const r = await this.seller.addMedia(user, this.sid(user, h, 'PRODUCTS'), id, files);
    this.productAi.schedulePhotoColors(id);
    return r;
  }

  /** One video per product: the API hands out a signed upload URL; the file goes straight to Storage. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('products/:id/video/upload')
  startVideo(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VideoStartDto, @Headers('x-seller-id') h?: string) {
    return this.videos.start(user, this.sid(user, h, 'PRODUCTS'), id, dto);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('products/:id/video/complete')
  @UseInterceptors(FileInterceptor('poster', upload))
  completeVideo(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VideoCompleteDto,
    @UploadedFile() poster?: Express.Multer.File,
    @Headers('x-seller-id') h?: string,
  ) {
    return this.videos.complete(user, this.sid(user, h, 'PRODUCTS'), id, dto, poster);
  }

  @Delete('products/:id/video')
  removeVideo(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.videos.remove(user, this.sid(user, h, 'PRODUCTS'), id);
  }

  @Delete('products/:id/media/:mediaId')
  removeMedia(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('mediaId', ParseUUIDPipe) mediaId: string, @Headers('x-seller-id') h?: string) {
    return this.seller.removeMedia(this.sid(user, h, 'PRODUCTS'), id, mediaId, user.id);
  }

  @Put('products/:id/media/:mediaId/variant')
  mediaVariant(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('mediaId', ParseUUIDPipe) mediaId: string, @Body() body: MediaVariantDto, @Headers('x-seller-id') h?: string) {
    return this.seller.setMediaVariant(this.sid(user, h, 'PRODUCTS'), id, mediaId, body.variantId, user.id);
  }

  @Post('products/:id/media/:mediaId/primary')
  primaryMedia(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('mediaId', ParseUUIDPipe) mediaId: string, @Headers('x-seller-id') h?: string) {
    return this.seller.setPrimaryMedia(this.sid(user, h, 'PRODUCTS'), id, mediaId, user.id);
  }

  @Get('categories/:id/attributes')
  attributes(@Param('id', ParseUUIDPipe) id: string) {
    return this.seller.attributeDefinitions(id);
  }

  @Get('categories/:id/variant-templates')
  templates(@Param('id', ParseUUIDPipe) id: string) {
    return this.seller.variantTemplates(id);
  }

  // inventory
  @Get('inventory')
  inventory(@CurrentUser() user: RequestUser, @Query() q: Record<string, string>, @Headers('x-seller-id') h?: string) {
    return this.seller.inventory(this.sid(user, h, 'PRODUCTS'), { search: q.search, stock: q.stock, categoryId: q.categoryId, locationId: q.locationId });
  }

  @Get('inventory/movements')
  inventoryMovements(@CurrentUser() user: RequestUser, @Query('page') page?: string, @Headers('x-seller-id') h?: string) {
    return this.seller.inventoryMovements(this.sid(user, h, 'PRODUCTS'), page);
  }

  @Post('inventory/transfer')
  async transfer(@CurrentUser() user: RequestUser, @Body() dto: TransferDto, @Headers('x-seller-id') h?: string) {
    const r = await this.storeLocations.transfer(user, this.sid(user, h, 'PRODUCTS'), dto);
    const v = await this.db.one<{ product_id: string }>(`select product_id from public.product_variants where id = $1`, [dto.variantId]);
    if (v) this.alerts.touch([v.product_id]);
    return r;
  }

  @Post('inventory/adjust')
  async adjust(@CurrentUser() user: RequestUser, @Body() dto: AdjustDto, @Headers('x-seller-id') h?: string) {
    const r = await this.seller.adjustStock(user, this.sid(user, h, 'PRODUCTS'), dto);
    const v = await this.db.one<{ product_id: string }>(`select product_id from public.product_variants where id = $1`, [dto.variantId]);
    if (v) this.alerts.touch([v.product_id]);
    return r;
  }

  // orders
  @Get('orders')
  ordersList(@CurrentUser() user: RequestUser, @Query() q: Record<string, string>, @Headers('x-seller-id') h?: string) {
    return this.orders.list({ kind: 'seller', sellerId: this.sid(user, h, 'ORDERS') }, { status: q.status, search: q.search, page: Number(q.page) || 1, pageSize: Number(q.pageSize) || undefined });
  }

  @Get('orders/counts')
  ordersCounts(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.orders.statusCounts({ kind: 'seller', sellerId: this.sid(user, h, 'ORDERS') });
  }

  @Get('orders/:orderId')
  async orderDetail(@CurrentUser() user: RequestUser, @Param('orderId') orderId: string, @Headers('x-seller-id') h?: string) {
    const sellerId = this.sid(user, h, 'ORDERS');
    const detail: any = await this.orders.detail({ kind: 'seller', sellerId }, orderId);
    // Conversations are part of the MESSAGES area, not ORDERS.
    if (!sellerCan(user, sellerId, 'MESSAGES')) detail.conversations = [];
    return detail;
  }

  @Get('carriers')
  carriers() {
    return CARRIERS;
  }

  @Post('seller-orders/:id/prepare')
  prepare(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.orders.prepare(this.sid(user, h, 'ORDERS'), id, user.id);
  }

  @Post('seller-orders/:id/ship')
  ship(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ShipDto, @Headers('x-seller-id') h?: string) {
    return this.orders.ship(this.sid(user, h, 'ORDERS'), id, user.id, dto);
  }

  @FreshUser()
  @Post('shipments/:id/refresh-tracking')
  refreshTracking(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.orders.refreshShipmentTracking({ kind: 'seller', userId: user.id, sellerId: this.sid(user, h, 'ORDERS') }, id);
  }

  @FreshUser()
  @Post('shipments/:id/picked-up')
  pickedUp(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PickupDto, @Headers('x-seller-id') h?: string) {
    return this.orders.confirmPickup({ kind: 'seller', userId: user.id, sellerId: this.sid(user, h, 'ORDERS') }, id, dto.code);
  }

  /** Store pickup: gives the buyer more days to collect the order. */
  @FreshUser()
  @Post('shipments/:id/extend-pickup')
  extendPickup(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.orders.extendPickup({ kind: 'seller', userId: user.id, sellerId: this.sid(user, h, 'ORDERS') }, id);
  }

  @FreshUser()
  @Post('shipments/:id/tracking')
  tracking(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TrackingDto, @Headers('x-seller-id') h?: string) {
    return this.orders.updateTracking({ kind: 'seller', userId: user.id, sellerId: this.sid(user, h, 'ORDERS') }, id, dto.status, dto.detail, dto.city);
  }

  // finance
  @Get('finance')
  async finance(@CurrentUser() user: RequestUser, @Query('days') days?: string, @Headers('x-seller-id') h?: string) {
    const sid = this.sid(user, h, 'FINANCE');
    // Release any funds whose hold already ended, so the balance is current even if the
    // 30-minute job did not run (the API sleeps on Render's free plan). Best effort.
    await this.orders.retryPendingReleases(sid).catch(() => undefined);
    // …and pay any debt with the money just released (also done by a job and before every payout).
    const currency = await this.db.one<{ c: string }>(`select currency_code as c from public.seller_balance_projections where seller_id = $1 and receivable_amount > 0 and available_amount > 0 limit 1`, [sid]).catch(() => null);
    if (currency) await this.db.tx((c) => this.balances.recoverDebt(sid, currency.c, c)).catch(() => undefined);
    const [fin, reserve] = await Promise.all([
      this.seller.finance(sid, Math.min(Math.max(Number(days) || 30, 7), 365)),
      this.balances.reserveSummary(sid).catch(() => null),
    ]);
    return { ...fin, reserve };
  }

  /** Every balance movement between two dates with opening/closing balances (history, CSV and monthly PDF). */
  @Get('finance/statement')
  statement(@CurrentUser() user: RequestUser, @Query('from') from?: string, @Query('to') to?: string, @Headers('x-seller-id') h?: string) {
    return this.balances.statement(this.sid(user, h, 'FINANCE'), { from, to }, true);
  }

  @Get('payout-accounts')
  payoutAccounts(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.seller.payoutAccounts(this.sid(user, h, 'FINANCE'));
  }

  @Post('payout-accounts')
  @RequireMfa()
  addPayoutAccount(@CurrentUser() user: RequestUser, @Body() dto: PayoutAccountDto, @Headers('x-seller-id') h?: string) {
    return this.seller.addPayoutAccount(user, this.ownerSid(user, h), dto);
  }

  @Put('payout-accounts/:id')
  @RequireMfa()
  updatePayoutAccount(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PayoutAccountActionDto, @Headers('x-seller-id') h?: string) {
    return this.seller.updatePayoutAccount(this.ownerSid(user, h), id, dto.action);
  }

  @Get('payouts')
  payouts(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.seller.payouts(this.sid(user, h, 'FINANCE'));
  }

  @Post('payouts')
  @RequireMfa()
  requestPayout(@CurrentUser() user: RequestUser, @Body() dto: PayoutRequestDto, @Headers('x-seller-id') h?: string) {
    return this.seller.requestPayout(user, this.ownerSid(user, h), dto);
  }

  @Post('payouts/:id/cancel')
  cancelPayout(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.seller.cancelPayout(user, this.ownerSid(user, h), id);
  }
}
