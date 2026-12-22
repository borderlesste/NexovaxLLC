import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { IsCleanText } from '../common/validators';
import { AccountingPeriodsService } from './accounting-periods.service';
import { conflict } from '../common/errors';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

class ClosePeriodDto {
  @IsOptional() @IsCleanText(0, 500) note?: string;
}
class ReopenPeriodDto {
  @IsString() @IsCleanText(10, 500) note: string;
}
class MonthParam {
  @Matches(MONTH, { message: 'Mes inválido (usa AAAA-MM).' }) month: string;
}

/** Trial balance and monthly close of the ledger (Admin → Finanzas → Cierre contable). */
@ApiTags('admin')
@Controller('admin/accounting')
export class AdminAccountingController {
  constructor(private readonly periods: AccountingPeriodsService) {}

  @Roles('ADMIN')
  @Get('periods')
  months() {
    return this.periods.months();
  }

  @Roles('ADMIN')
  @Get('periods/:month')
  async trialBalance(@Param() p: MonthParam, @Query('comparisonContract') comparisonContract?: string) {
    const result = await this.periods.trialBalance(p.month);
    if (result.status === 'CLOSED' && !result.comparisonAvailable && comparisonContract !== '1') throw conflict('COMPARISON_UNAVAILABLE', 'Comparación con el cierre no disponible. Actualiza la página para ver el aviso.');
    return result;
  }


  @Roles('ADMIN')
  @Post('periods/:month/close')
  close(@CurrentUser() user: RequestUser, @Param() p: MonthParam, @Body() dto: ClosePeriodDto) {
    return this.periods.close(user, p.month, dto.note);
  }

  @Roles('ADMIN')
  @Post('periods/:month/reopen')
  reopen(@CurrentUser() user: RequestUser, @Param() p: MonthParam, @Body() dto: ReopenPeriodDto) {
    return this.periods.reopen(user, p.month, dto.note);
  }
}
