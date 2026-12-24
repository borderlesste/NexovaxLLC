import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser, FreshUser, RequestUser, Roles } from '../auth/auth';
import { requestLocale } from '../common/i18n-errors';
import { IsAddressLine, IsBusinessName, IsCleanMultiline, IsCleanText, IsCountryCode, IsPersonName, IsPhone, IsPlaceName } from '../common/validators';
import { HUB_CHANGE_REASONS, HUB_CHECKS, HUB_FILE_KINDS, HUB_REJECT_REASONS, HubCheck, HubFileKind, HubReason } from './hub-program';
import { HubPilotService } from './hub-pilot.service';
import { HubDecision, HubsAdminService, HubStatusAction } from './hubs-admin.service';
import { HubsService } from './hubs.service';

export const hubUpload = { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 3, parts: 5 } };

export class HubHoursDto {
  @IsInt() @Min(0) @Max(6) day: number;
  @IsString() open: string;
  @IsString() close: string;
}
export class HubApplicationDto {
  @IsCountryCode() countryCode: string;
  @IsBusinessName(2, 120) pointName: string;
  @IsPersonName(3, 120) contactName: string;
  @IsPhone() phone: string;
  @IsOptional() @IsCleanText(0, 100) region?: string;
  @IsPlaceName(2, 100) city: string;
  @IsAddressLine(2, 100) sector: string;
  @IsAddressLine(5, 200) addressLine: string;
  @IsOptional() @IsCleanText(0, 200) reference?: string;
  @IsArray() @ArrayMaxSize(21) @ValidateNested({ each: true }) @Type(() => HubHoursDto) hours: HubHoursDto[];
  @IsInt({ message: 'Indica cuántos paquetes puedes guardar (número entero).' }) @Min(1, { message: 'Indica cuántos paquetes puedes guardar (número entero).' })
  @Max(10000, { message: 'Indica cuántos paquetes puedes guardar (número entero).' }) capacityPackages: number;
  @IsArray() @ArrayMaxSize(12) @IsUUID('4', { each: true }) files: string[];
  @IsBoolean() acceptDeclaration: boolean;
  @Matches(/^[0-9a-f]{64}$/) declarationHash: string;
}
export class HubFileDto {
  @IsIn(HUB_FILE_KINDS as unknown as string[]) kind: HubFileKind;
}
export class HubReviewDto {
  @IsInt() @Min(1) submission: number;
  @IsArray() @ArrayMaxSize(10) @IsIn(HUB_CHECKS as unknown as string[], { each: true }) checks: HubCheck[];
  @IsOptional() @IsCleanMultiline(0, 2000) internalNote?: string;
}
export class HubDecisionDto {
  @IsIn(['APPROVE', 'CHANGES', 'REJECT']) decision: HubDecision;
  @IsInt() @Min(1) submission: number;
  @IsOptional() @IsIn([...HUB_CHANGE_REASONS, ...HUB_REJECT_REASONS]) reason?: HubReason;
  @IsOptional() @IsCleanText(0, 500) note?: string;
  @IsOptional() @IsNumber() maxPackageValue?: number;
  @IsOptional() @IsNumber() maxHeldValue?: number;
}
export class HubLimitsDto {
  @IsNumber() maxPackageValue: number;
  @IsNumber() maxHeldValue: number;
}
export class HubDataDto {
  @IsBusinessName(2, 120) name: string;
  @IsPersonName(3, 120) contactName: string;
  @IsPhone() phone: string;
  @IsOptional() @IsCleanText(0, 100) region?: string;
  @IsPlaceName(2, 100) city: string;
  @IsAddressLine(2, 100) sector: string;
  @IsAddressLine(5, 200) addressLine: string;
  @IsOptional() @IsCleanText(0, 200) reference?: string;
  @IsArray() @ArrayMaxSize(21) @ValidateNested({ each: true }) @Type(() => HubHoursDto) hours: HubHoursDto[];
  @IsInt({ message: 'Indica cuántos paquetes puedes guardar (número entero).' }) @Min(1, { message: 'Indica cuántos paquetes puedes guardar (número entero).' })
  @Max(10000, { message: 'Indica cuántos paquetes puedes guardar (número entero).' }) capacityPackages: number;
}
export class HubStatusDto {
  @IsIn(['SUSPEND', 'REACTIVATE', 'CLOSE']) action: HubStatusAction;
  @IsOptional() @IsCleanText(0, 500) reason?: string;
}

/** Private photos and documents: never cached, never executed. */
export function sendPrivateFile(res: Response, f: { buffer: Buffer; mime: string; name: string }) {
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Length', String(f.buffer.length));
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.end(f.buffer);
}

/** Mi cuenta → Hub: apply to run a pickup point. */
@ApiTags('hubs')
@Controller('me/hub')
export class HubsController {
  constructor(private readonly hubs: HubsService) {}

  @Get()
  mine(@CurrentUser() user: RequestUser, @Req() req: any) {
    return this.hubs.mine(user, requestLocale(req));
  }

  @Post('files')
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @UseInterceptors(FileInterceptor('file', hubUpload))
  upload(@CurrentUser() user: RequestUser, @Body() dto: HubFileDto, @UploadedFile() file?: Express.Multer.File) {
    return this.hubs.uploadFile(user, dto.kind, file);
  }

  @Get('files/:id')
  async file(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    sendPrivateFile(res, await this.hubs.ownFile(user, id));
  }

  @Post('application')
  @FreshUser()
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  submit(@CurrentUser() user: RequestUser, @Body() dto: HubApplicationDto, @Req() req: any) {
    return this.hubs.submit(user, dto, { locale: requestLocale(req), ip: req.clientIp ?? req.ip ?? null, userAgent: String(req.headers?.['user-agent'] ?? '') || null });
  }

  @Delete('application')
  @FreshUser()
  cancel(@CurrentUser() user: RequestUser, @Req() req: any) {
    return this.hubs.cancel(user, requestLocale(req));
  }
}

/** Admin → Hubs: administrators only (documents of identity). */
@ApiTags('admin')
@Controller('admin/hubs')
export class AdminHubsController {
  constructor(
    private readonly hubs: HubsAdminService,
    private readonly pilots: HubPilotService,
  ) {}

  @Roles('ADMIN')
  @Get('overview')
  overview() {
    return this.hubs.overview();
  }

  @Roles('ADMIN')
  @Get('pilot')
  pilot(@Query('country') country?: string) {
    return this.pilots.overview(country);
  }

  @Roles('ADMIN')
  @Get('applications')
  applications(@Query('status') status?: string) {
    return this.hubs.applications(status);
  }

  @Roles('ADMIN')
  @Get('applications/:id')
  application(@Param('id', ParseUUIDPipe) id: string) {
    return this.hubs.application(id);
  }

  @Roles('ADMIN')
  @Get('applications/:id/files/:fileId')
  async file(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    sendPrivateFile(res, await this.hubs.file(user, id, fileId));
  }

  @Roles('ADMIN')
  @FreshUser()
  @Put('applications/:id/review')
  review(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubReviewDto) {
    return this.hubs.saveReview(user, id, dto);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Post('applications/:id/decision')
  decide(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubDecisionDto) {
    return this.hubs.decide(user, id, dto);
  }

  @Roles('ADMIN')
  @Get()
  list(@Query('status') status?: string) {
    return this.hubs.list(status);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Put(':id/limits')
  limits(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubLimitsDto) {
    return this.hubs.updateLimits(user, id, dto);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Put(':id/data')
  data(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubDataDto) {
    return this.hubs.updateData(user, id, dto);
  }

  @Roles('ADMIN')
  @FreshUser()
  @Post(':id/status')
  status(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubStatusDto) {
    return this.hubs.setStatus(user, id, dto.action, dto.reason);
  }
}
