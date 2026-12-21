import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { CurrentUser, RequestUser, requireSeller, Roles } from '../auth/auth';
import { SellerCommissionDto } from './admin.controller';
import { CategoryCommissionsService } from './category-commissions.service';
import { SettingsService } from '../settings/settings.service';

class CategoryCommissionDto extends SellerCommissionDto {
  @IsOptional() @IsBoolean() includeDescendants?: boolean;
}

/** Commission by category (Admin → Comisiones y payouts). */
@ApiTags('admin')
@Controller('admin/category-commissions')
export class AdminCategoryCommissionsController {
  constructor(private readonly commissions: CategoryCommissionsService) {}

  @Roles('ADMIN')
  @Get()
  list() {
    return this.commissions.list();
  }

  @Roles('ADMIN')
  @Put(':categoryId')
  set(@CurrentUser() user: RequestUser, @Param('categoryId', ParseUUIDPipe) id: string, @Body() dto: CategoryCommissionDto) {
    return this.commissions.set(user, id, dto);
  }

  @Roles('ADMIN')
  @Delete(':categoryId')
  end(@CurrentUser() user: RequestUser, @Param('categoryId', ParseUUIDPipe) id: string) {
    return this.commissions.end(user, id);
  }
}

/** The category rates in force, so a store knows what it pays per category (Vendedor → Finanzas). */
@ApiTags('seller')
@Controller('seller')
export class SellerCategoryCommissionsController {
  constructor(
    private readonly commissions: CategoryCommissionsService,
    private readonly settings: SettingsService,
  ) {}

  @Get('category-commissions')
  async rates(@CurrentUser() user: RequestUser) {
    requireSeller(user, undefined, 'FINANCE');
    // Hidden with the rest of the commission breakdown (Admin → Configuración → Comisiones).
    if ((await this.settings.get('features.seller_commission_breakdown')) !== true) return [];
    return this.commissions.activeRates();
  }
}
