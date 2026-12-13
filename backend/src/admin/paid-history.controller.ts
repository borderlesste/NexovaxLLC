import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/auth';
import { PaidHistoryService } from './paid-history.service';

/** Admin → Pagados: history of every payment the marketplace has made (read only). */
@ApiTags('admin')
@Controller('admin/paid-history')
export class AdminPaidHistoryController {
  constructor(private readonly paid: PaidHistoryService) {}

  @Roles('ADMIN')
  @Get()
  list(@Query('type') type?: string, @Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('test') test?: string) {
    return this.paid.list({ type, q: q?.slice(0, 80), from, to, includeTest: test === '1' || test === 'true' });
  }
}
