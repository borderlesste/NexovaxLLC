import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, Equals, IsArray, IsBoolean, IsOptional, IsUUID, Matches, ValidateNested } from 'class-validator';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { IsCleanText } from '../common/validators';
import { PayoutBatchesService } from './payout-batches.service';

class BuildBatchesDto {
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @Matches(/^[A-Z][A-Z0-9_]*$/) method?: string;
}
class CancelBatchDto {
  @IsCleanText(10, 500) reason: string;
}
class SendBatchDto {
  /** The export (downloaded files) that was uploaded to the bank. */
  @IsOptional() @IsUUID() exportId?: string;
  /** Files of that export that were uploaded (all pending ones when empty). */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) fileIds?: string[];
  @IsOptional() @IsCleanText(1, 120) bankReference?: string;
}
class VoidExportDto {
  @IsOptional() @IsUUID() fileId?: string;
  @IsCleanText(10, 500) reason: string;
  /** The admin confirms the files were not (and will not be) uploaded to the bank. */
  @IsBoolean() @Equals(true) notUploaded: boolean;
}
class FailedPayoutDto {
  @IsUUID() payoutId: string;
  @IsCleanText(3, 300) reason: string;
}
class SettleBatchDto {
  @IsOptional() @IsCleanText(1, 120) bankReference?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => FailedPayoutDto) failed?: FailedPayoutDto[];
  /** Required with rejected payouts: the admin checked with the bank that those transfers didn't go out or came back. */
  @IsOptional() @IsBoolean() failedConfirmed?: boolean;
}

/** Batch payouts to the stores (Admin → Finanzas → Pagos por lote). */
@ApiTags('admin')
@Controller('admin/payout-batches')
export class AdminPayoutBatchesController {
  constructor(private readonly batches: PayoutBatchesService) {}

  /** How the payouts ready to pay would be cut into batches (nothing is created). */
  @Roles('ADMIN')
  @Get('preview')
  preview(@Query('currency') currency?: string, @Query('method') method?: string) {
    return this.batches.preview({ currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : undefined, method: method && /^[A-Z][A-Z0-9_]*$/.test(method) ? method : undefined });
  }

  @Roles('ADMIN')
  @Get()
  list(@Query('status') status?: string) {
    return this.batches.list({ status: status && ['OPEN', 'SENT', 'COMPLETED', 'CANCELLED'].includes(status) ? status : undefined });
  }

  @Roles('ADMIN')
  @Post()
  build(@CurrentUser() user: RequestUser, @Body() dto: BuildBatchesDto) {
    return this.batches.build(user, dto);
  }

  @Roles('ADMIN')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.batches.get(id);
  }

  /** Files the batch will produce (per format and account country) and payouts left out, without account data. */
  @Roles('ADMIN')
  @Get(':id/files')
  files(@Param('id', ParseUUIDPipe) id: string) {
    return this.batches.checkFiles(id);
  }

  /** Bank files (NACHA / ISO 20022 pain.001 / CSV) with full payout details: second factor + audited. */
  @Roles('ADMIN')
  @Post(':id/file')
  file(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.batches.file(user, id);
  }

  @Roles('ADMIN')
  @Post(':id/items/:payoutId/remove')
  remove(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('payoutId', ParseUUIDPipe) payoutId: string) {
    return this.batches.removeItem(user, id, payoutId);
  }

  @Roles('ADMIN')
  @Post(':id/cancel')
  cancel(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelBatchDto) {
    return this.batches.cancel(user, id, dto.reason);
  }

  @Roles('ADMIN')
  @Post(':id/send')
  send(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendBatchDto) {
    return this.batches.markSent(user, id, dto);
  }

  /** Voids downloaded files that were not uploaded to the bank (second factor, audited). */
  @Roles('ADMIN')
  @Post(':id/exports/:exportId/void')
  voidExport(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('exportId', ParseUUIDPipe) exportId: string, @Body() dto: VoidExportDto) {
    return this.batches.voidExport(user, id, exportId, { fileId: dto.fileId, reason: dto.reason });
  }

  @Roles('ADMIN')
  @Post(':id/settle')
  settle(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SettleBatchDto) {
    return this.batches.settle(user, id, dto);
  }
}
