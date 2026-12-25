import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, FreshUser, RequestUser, Roles } from '../auth/auth';
import { IsCleanText } from '../common/validators';
import { MoncashPaymentsService } from './moncash-payments.service';
import { PaymentsService } from './payments.service';

class MoncashReturnedDto {
  @IsCleanText(3, 80) reference: string;
}

/** Admin → Configuración → Pagos (connection) and Admin → Pagos de MonCash (list, late payments to send back). */
@ApiTags('admin')
@Controller('admin/moncash')
export class MoncashAdminController {
  constructor(
    private readonly moncash: MoncashPaymentsService,
    private readonly payments: PaymentsService,
  ) {}

  @Roles('ADMIN')
  @Get('status')
  status() {
    return this.moncash.status();
  }

  @Roles('ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('test')
  @HttpCode(200)
  test() {
    return this.moncash.test();
  }

  @Roles('ADMIN')
  @Get('payments')
  list(@Query('status') status?: string, @Query('search') search?: string, @Query('page') page?: number) {
    return this.moncash.list({ status, search, page });
  }

  /** Asks MonCash about one payment now. */
  @Roles('ADMIN')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('payments/:id/check')
  @HttpCode(200)
  check(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.checkMoncash(id);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Post('payments/:id/returned')
  @HttpCode(200)
  returned(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoncashReturnedDto) {
    return this.moncash.markReturned(user.id, id, dto.reference);
  }
}
