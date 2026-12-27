import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsUUID, Max } from 'class-validator';
import { CurrentUser, FreshUser, RequestUser, Roles } from '../auth/auth';
import { IsCleanText } from '../common/validators';
import { HUB_LIABLE, HubLiable } from './hub-money';
import { HubMoneyAction, HubMoneyService } from './hub-money.service';
import { HubPackagesService } from './hub-packages.service';

class HubMoneyActionDto {
  @IsIn(['PAY', 'DEBT_PAYMENT', 'DEBT_WAIVER', 'CHARGE']) action: HubMoneyAction;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Max(1_000_000) amount: number;
  @IsOptional() @IsCleanText(0, 80) reference?: string;
  @IsOptional() @IsCleanText(0, 500) note?: string;
  @IsOptional() @IsUUID() packageId?: string;
}
class HubPackageRefundDto {
  @IsIn(HUB_LIABLE as unknown as string[]) liable: HubLiable;
  @IsBoolean() refundFee: boolean;
  @IsBoolean() restock: boolean;
  @IsOptional() @IsCleanText(0, 500) note?: string;
  @IsOptional() @IsCleanText(0, 80) manualReference?: string;
}

/** Mi cuenta → Punto Hub → Cobros. How the person wants to be paid is the same data as for affiliates (PUT me/affiliates/payout-profile). */
@ApiTags('hubs')
@Controller('me/hub/money')
export class HubMoneyController {
  constructor(private readonly money: HubMoneyService) {}

  @Get()
  panel(@CurrentUser() user: RequestUser) {
    return this.money.panel(user);
  }
}

/** Admin → Hubs → Pagos: money leaves the platform, administrators only. */
@ApiTags('admin')
@Controller('admin/hub-money')
export class AdminHubMoneyController {
  constructor(
    private readonly money: HubMoneyService,
    private readonly packages: HubPackagesService,
  ) {}

  @Roles('ADMIN')
  @Get()
  list() {
    return this.money.payables();
  }

  @Roles('ADMIN')
  @Get('hubs/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.money.detail(id);
  }

  /** The full account number, to make the payment. A POST: every look is recorded. */
  @Roles('ADMIN')
  @FreshUser()
  @Post('hubs/:id/account')
  account(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.money.payoutAccount(user, id);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Post('hubs/:id/action')
  act(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubMoneyActionDto) {
    return this.money.act(user, id, dto);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('packages/:id/refund')
  async refund(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubPackageRefundDto) {
    await this.money.refund(user, id, dto);
    return this.packages.detail(id);
  }
}
