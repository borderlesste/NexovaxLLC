import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { CurrentUser, Public, RequestUser, RoleCode, Roles, requireSeller } from '../auth/auth';
import { requestLocale } from '../common/i18n-errors';
import { fromTrustedProxy } from '../common/client-ip';
import { IP_COUNTRY_HEADER } from '../geo/delivery-context';
import { SEARCH_SOURCES, SearchAnalyticsService, type SearchSource } from './search-analytics.service';

export class SearchLogDto {
  @IsString() @Length(1, 200) term: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1_000_000) results: number;
  @IsIn(SEARCH_SOURCES as unknown as string[]) source: SearchSource;
}
export class SearchClickDto {
  @IsUUID() productId: string;
}
export class SearchPurchaseDto {
  @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true }) searchIds: string[];
  @IsUUID() orderId: string;
}

/** Signed-in roles whose searches are skipped when «excludeStaff» is on (testing, support). */
const STAFF_ROLES: RoleCode[] = ['SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'];

/** Hours of each report period offered in Admin → Búsquedas. */
const PERIODS: Record<string, number> = { '24h': 24, '7d': 7 * 24, '30d': 30 * 24, '90d': 90 * 24 };

@ApiTags('analytics')
@Controller()
export class SearchAnalyticsController {
  constructor(private readonly searches: SearchAnalyticsService) {}

  /** A search typed by a visitor (home, catalog, header, Ctrl+K or a suggestion). Anonymous. */
  @Public()
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @Post('search/log')
  log(@Body() dto: SearchLogDto, @Req() req: any, @CurrentUser() u?: RequestUser, @Headers('user-agent') ua?: string) {
    const v = req.headers?.[IP_COUNTRY_HEADER];
    const country = fromTrustedProxy(req) ? String((Array.isArray(v) ? v[0] : v) ?? '').trim().toUpperCase() : '';
    const locale = typeof req.headers?.['x-locale'] === 'string' ? requestLocale(req) : null;
    const staff = !!u?.roles?.some((r) => STAFF_ROLES.includes(r));
    return this.searches.record(dto, { locale, country: country || null, userAgent: ua, staff });
  }

  @Public()
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @Post('search/log/:id/click')
  click(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SearchClickDto) {
    return this.searches.click(id, dto.productId);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('search/log/purchase')
  purchase(@Body() dto: SearchPurchaseDto) {
    return this.searches.purchase(dto.searchIds, dto.orderId);
  }

  /** Store view: what buyers search in its categories (aggregated, minimum searches per term). */
  @Header('Cache-Control', 'private, no-store')
  @Get('seller/search-insights')
  sellerInsights(@CurrentUser() u: RequestUser, @Query('days') days?: string, @Headers('x-seller-id') h?: string) {
    const d = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
    return this.searches.sellerInsights(requireSeller(u, h, 'STATS').id, d);
  }

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('admin/search-analytics')
  report(@Query('period') period?: string) {
    return this.searches.report(PERIODS[period ?? ''] ?? PERIODS['7d']);
  }
}
