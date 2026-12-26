import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { IsPersonName, ToNumber } from '../common/validators';
import { Transform, Type } from 'class-transformer';
import { CurrentUser, RequestUser, requireBuyer } from '../auth/auth';
import { CheckoutService, PaymentMethod } from './checkout.service';
import { DbService } from '../db/db.service';
import { notFound } from '../common/errors';
import { PaymentsService } from '../payments/payments.service';
import { PickupDistanceService } from '../geo/pickup-distance.service';

export class QuoteDto {
  @IsOptional() @IsObject() shipping?: Record<string, string>;
  @IsOptional() @IsUUID() addressId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @Length(1, 24, { each: true }) coupons?: string[];
}

export class PickupDistancesDto {
  /** Pickup points of the quote. */
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) locations: string[];
  /** Where to measure from: the browser's position, a city, or one of the buyer's addresses. */
  @IsOptional() @IsNumber() @IsLatitude() lat?: number;
  @IsOptional() @IsNumber() @IsLongitude() lng?: number;
  @IsOptional() @IsString() @Length(1, 80) city?: string;
  @IsOptional() @IsString() @Length(1, 80) region?: string;
  @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
  @IsOptional() @IsUUID() addressId?: string;
}

export class CardDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : value)) @Matches(/^\d{12,19}$/, { message: 'Número de tarjeta inválido.' }) number: string;
  @ToNumber() @IsInt() @Min(1) @Max(12) expMonth: number;
  @ToNumber() @IsInt() @Min(0) @Max(2100) expYear: number; // YY or YYYY (normalized in validateSandboxCard)
  @Matches(/^\d{3,4}$/, { message: 'CVC inválido.' }) cvc: string;
  @IsPersonName(2, 80) name: string;
}

export class PlaceOrderDto {
  @IsUUID() addressId: string;
  // An existing checkout can still be replayed by idempotency key after this field is introduced.
  @IsOptional() @Matches(/^[0-9a-f]{64}$/) addressVersion?: string;
  /** Total the buyer accepted (from the quote); the order is refused if the amount changed. */
  @IsOptional() @Matches(/^\d{1,12}(\.\d{1,4})?$/) quotedTotal?: string;
  @IsObject() shipping: Record<string, string>;
  /** MonCash: gourdes the buyer accepted (from the quote); refused if the rate changed meanwhile. */
  @IsOptional() @IsInt() @Min(1) @Max(100_000_000) quotedCharge?: number;
  @IsIn(['CARD', 'PAYPAL', 'MONCASH', 'BANK_TRANSFER']) paymentMethod: PaymentMethod;
  @IsOptional() @ValidateNested() @Type(() => CardDto) card?: CardDto;
  @IsOptional() @IsBoolean() saveCard?: boolean;
  @IsOptional() @IsUUID() savedCardId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @Length(1, 24, { each: true }) coupons?: string[];
  @IsString() @Length(8, 100) idempotencyKey: string;
}

export class MoncashReturnDto {
  /** Sent by MonCash in the address of the return page; only a hint. */
  @IsOptional() @Matches(/^[A-Za-z0-9-]{1,40}$/) transactionId?: string;
}

@ApiTags('checkout')
@Controller('checkout')
export class CheckoutController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly db: DbService,
    private readonly payments: PaymentsService,
    private readonly distance: PickupDistanceService,
  ) {}

  @Post('quote')
  quote(@CurrentUser() user: RequestUser, @Body() dto: QuoteDto) {
    return this.checkout.quote(user.id, dto);
  }

  /** Approximate distance to the pickup points of the quote. Apart from it, so the price never waits for the map data. */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('pickup-distances')
  @HttpCode(200)
  pickupDistances(@CurrentUser() user: RequestUser, @Body() dto: PickupDistancesDto) {
    return this.distance.distances(user.id, dto);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('place')
  place(@CurrentUser() user: RequestUser, @Body() dto: PlaceOrderDto) {
    requireBuyer(user);
    return this.checkout.placeOrder(user.id, dto);
  }

  @Get(':id')
  async result(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    const own = await this.db.one(`select 1 from public.checkout_sessions where id = $1 and customer_id = $2`, [id, user.id]);
    if (!own) throw notFound('Compra');
    return this.checkout.resultFor(id, user.id);
  }

  /** After stripe.confirmPayment in the browser: verifies the PaymentIntent with Stripe and creates the order. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':id/payments/stripe/confirm')
  confirmStripe(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.confirmStripe(id, user.id);
  }

  /** PayPal onApprove: captures the order with PayPal and creates the marketplace order. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':id/payments/paypal/capture')
  capturePaypal(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.capturePaypal(id, user.id);
  }

  /** The buyer is back from MonCash: asks MonCash about their payment and creates the order when it was paid. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('moncash/return')
  @HttpCode(200)
  moncashReturn(@CurrentUser() user: RequestUser, @Body() dto: MoncashReturnDto) {
    return this.payments.returnFromMoncash(user.id, dto.transactionId);
  }

  /** Cancels an unpaid payment (card, PayPal, MonCash or pending bank transfer) and releases the reserved stock. */
  @Post(':id/cancel')
  cancel(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.cancelPending(id, user.id);
  }
}
