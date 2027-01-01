import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsOptional, IsUUID, Matches } from 'class-validator';
import { CurrentUser, RequestUser, requireSeller, Roles } from '../auth/auth';
import { IsCleanText } from '../common/validators';
import { CommissionInvoicesService } from './commission-invoices.service';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

class IssueInvoicesDto {
  @Matches(MONTH, { message: 'Mes inválido (usa AAAA-MM).' }) month: string;
  @IsOptional() @IsUUID() sellerId?: string;
}
class VoidInvoiceDto {
  @IsCleanText(10, 500) reason: string;
  @IsOptional() @IsBoolean() reissue?: boolean;
}

/** Monthly commission invoices of the stores (Admin → Finanzas → Facturación → Comisiones). */
@ApiTags('admin')
@Controller('admin/commission-invoices')
export class AdminCommissionInvoicesController {
  constructor(private readonly invoices: CommissionInvoicesService) {}

  /** Preview of a month (what each store would be billed) and the invoices issued for it. */
  @Roles('ADMIN')
  @Get('month/:month')
  month(@Param('month') month: string) {
    return this.invoices.month(month);
  }

  @Roles('ADMIN')
  @Get()
  list(@Query('month') month?: string, @Query('sellerId') sellerId?: string) {
    return this.invoices.list({ month: month || undefined, sellerId: sellerId && /^[0-9a-f-]{36}$/i.test(sellerId) ? sellerId : undefined });
  }

  /** Before `:id`, which would take «search» as an invoice id. */
  @Roles('ADMIN')
  @Get('search')
  search(@Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('page') page?: string) {
    return this.invoices.search({ q, from, to, page });
  }

  @Roles('ADMIN')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }

  @Roles('ADMIN')
  @Post('issue')
  issue(@CurrentUser() user: RequestUser, @Body() dto: IssueInvoicesDto) {
    return this.invoices.issueMonth(dto.month, { actor: user, sellerId: dto.sellerId ?? null });
  }

  @Roles('ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/send')
  send(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.sendToSeller(user, id);
  }

  @Roles('ADMIN')
  @Post(':id/void')
  void(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidInvoiceDto) {
    return this.invoices.void(user, id, dto);
  }
}

/** The store's own commission invoices (Vendedor → Finanzas → Facturas de comisión). */
@ApiTags('seller')
@Controller('seller/commission-invoices')
export class SellerCommissionInvoicesController {
  constructor(private readonly invoices: CommissionInvoicesService) {}

  @Get()
  list(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.invoices.list({ sellerId: requireSeller(user, h, 'FINANCE').id });
  }

  @Get(':id')
  get(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.invoices.get(id, requireSeller(user, h, 'FINANCE').id);
  }
}
