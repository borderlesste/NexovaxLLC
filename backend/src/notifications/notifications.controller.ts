import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { requestLocale } from '../common/i18n-errors';
import { ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser, RequestUser } from '../auth/auth';
import { NotificationsService } from './notifications.service';

const CATS = ['ORDERS', 'MESSAGES', 'RETURNS', 'PAYMENTS', 'SUPPORT', 'STORE', 'PRODUCT_ALERTS', 'ACCOUNT'];

export class MarkReadDto {
  @IsOptional() @IsBoolean() all?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('4', { each: true }) ids?: string[];
}

export class PreferenceDto {
  @IsIn(CATS) code: string;
  @IsOptional() @IsBoolean() inApp?: boolean;
  @IsOptional() @IsBoolean() email?: boolean;
}

export class PreferencesDto {
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PreferenceDto) preferences: PreferenceDto[];
}

@ApiTags('notifications')
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  @Get()
  list(@CurrentUser() u: RequestUser, @Req() req: any, @Query('unread') unread?: string, @Query('category') category?: string, @Query('before') before?: string, @Query('limit') limit?: string, @Query('view') view?: string, @Query('page') page?: string) {
    return this.svc.list(u.id, {
      view: view === 'new' ? 'NEW' : view === 'earlier' ? 'EARLIER' : undefined,
      unread: unread === 'true',
      category: CATS.includes(category ?? '') ? category : undefined,
      before: before && !isNaN(Date.parse(before)) ? before : undefined,
      limit: Number(limit) || undefined,
      page: page ? Number(page) || 1 : undefined,
      locale: requestLocale(req),
    });
  }

  @Get('unread-count')
  async count(@CurrentUser() u: RequestUser) {
    return { unread: await this.svc.unreadCount(u.id) };
  }

  @Post('read')
  read(@CurrentUser() u: RequestUser, @Body() dto: MarkReadDto) {
    return this.svc.markRead(u.id, dto.all ? 'ALL' : dto.ids ?? []);
  }

  @Post(':id/hide')
  hide(@CurrentUser() u: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.hideFromBell(u.id, id);
  }

  @Delete(':id')
  dismiss(@CurrentUser() u: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.dismiss(u.id, id);
  }

  @Get('preferences')
  prefs(@CurrentUser() u: RequestUser) {
    return this.svc.preferences(u.id);
  }

  @Put('preferences')
  setPrefs(@CurrentUser() u: RequestUser, @Body() dto: PreferencesDto) {
    return this.svc.setPreferences(u.id, dto.preferences);
  }
}
