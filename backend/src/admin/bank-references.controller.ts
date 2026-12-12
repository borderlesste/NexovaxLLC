import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/auth';
import { BankReferencesService } from './bank-references.service';

/** Admin → Referencias bancarias: every bank reference recorded for money in and out (read only). */
@ApiTags('admin')
@Controller('admin/bank-references')
export class AdminBankReferencesController {
  constructor(private readonly refs: BankReferencesService) {}

  @Roles('ADMIN')
  @Get()
  list(@Query('type') type?: string, @Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.refs.list({ type, q: q?.slice(0, 80), from, to });
  }
}
