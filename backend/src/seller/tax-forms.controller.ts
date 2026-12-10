import { Body, Controller, Delete, Get, Headers, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { CurrentUser, RequestUser, RequireMfa, requireSeller, requireSellerOwner, Roles } from '../auth/auth';
import { IsCleanText, IsCountryCode } from '../common/validators';
import { TAX_FORM_TYPES, TaxFormsService } from './tax-forms.service';

export class TaxFormDto {
  @IsIn(TAX_FORM_TYPES) formType!: 'W9' | 'W8BEN' | 'W8BENE';
  @IsCleanText(2, 120) name!: string;
  @IsOptional() @IsCleanText(0, 120) businessName?: string;
  @IsOptional() @IsString() @Length(0, 40) taxClassification?: string;
  @IsOptional() @IsString() @Length(0, 40) fatcaStatus?: string;
  @IsOptional() @IsCountryCode() countryCode?: string;
  @IsCleanText(3, 200) addressLine1!: string;
  @IsOptional() @IsCleanText(0, 200) addressLine2?: string;
  @IsCleanText(2, 100) city!: string;
  @IsOptional() @IsCleanText(0, 60) region?: string;
  @IsOptional() @IsCleanText(0, 20) postalCode?: string;
  @IsCountryCode() addressCountryCode!: string;
  @IsIn(['SSN', 'EIN', 'ITIN', 'FOREIGN']) tinType!: 'SSN' | 'EIN' | 'ITIN' | 'FOREIGN';
  @IsString() @Length(4, 40) tin!: string;
  @IsOptional() @IsIn(['SSN', 'EIN', 'ITIN']) usTinType?: 'SSN' | 'EIN' | 'ITIN';
  @IsOptional() @IsString() @Length(0, 20) usTin?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) birthDate?: string;
  @IsOptional() @IsBoolean() backupWithholding?: boolean;
  @IsCleanText(2, 120) signerName!: string;
  @IsOptional() @IsCleanText(0, 80) signerCapacity?: string;
  @IsBoolean() certify!: boolean;
}

class TaxReviewDto {
  @IsIn(['APPROVE', 'REJECT']) decision!: 'APPROVE' | 'REJECT';
  @IsOptional() @IsCleanText(0, 500) note?: string;
}

class TaxFiledDto {
  @IsOptional() @IsCleanText(0, 120) reference?: string;
}

/** The store's tax form (Vendedor → Finanzas → Datos fiscales). */
@ApiTags('seller')
@Controller('seller')
export class SellerTaxFormsController {
  constructor(private readonly tax: TaxFormsService) {}

  @Get('tax-form')
  mine(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.tax.mine(requireSeller(user, h, 'FINANCE').id);
  }

  /** Signed by the owner only (it certifies the store's tax identity under penalties of perjury), with two-step verification. */
  @Post('tax-form')
  @RequireMfa()
  submit(@CurrentUser() user: RequestUser, @Body() dto: TaxFormDto, @Req() req: any, @Headers('x-seller-id') h?: string) {
    const sid = requireSellerOwner(user, h, 'Solo el propietario de la tienda puede firmar sus datos fiscales.').id;
    return this.tax.submit(user, sid, dto, { ip: req?.clientIp ?? null, userAgent: req?.headers?.['user-agent'] ?? null });
  }
}

/** Tax forms review and 1099-K tracker (Admin → Finanzas → Impuestos). */
@ApiTags('admin')
@Controller('admin/tax')
export class AdminTaxController {
  constructor(private readonly tax: TaxFormsService) {}

  @Roles('ADMIN')
  @Get('forms')
  list(@Query('status') status?: string) {
    return this.tax.list(status);
  }

  @Roles('ADMIN')
  @Get('forms/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.tax.detail(id);
  }

  @Roles('ADMIN')
  @Post('forms/:id/review')
  review(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TaxReviewDto) {
    return this.tax.review(user, id, dto.decision, dto.note);
  }

  /** The full taxpayer number (audited). */
  @Roles('ADMIN')
  @Post('forms/:id/reveal')
  reveal(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tax.revealTin(user, id);
  }

  @Roles('ADMIN')
  @Get('1099k')
  report(@CurrentUser() user: RequestUser, @Query('year', ParseIntPipe) year: number, @Query('includeTin') includeTin?: string) {
    return this.tax.report1099k(user, year, includeTin === 'true');
  }

  @Roles('ADMIN')
  @Post('1099k/:year/:sellerId/filed')
  filed(@CurrentUser() user: RequestUser, @Param('year', ParseIntPipe) year: number, @Param('sellerId', ParseUUIDPipe) sellerId: string, @Body() dto: TaxFiledDto) {
    return this.tax.markFiled(user, sellerId, year, dto.reference);
  }

  @Roles('ADMIN')
  @Delete('1099k/:year/:sellerId/filed')
  unfiled(@CurrentUser() user: RequestUser, @Param('year', ParseIntPipe) year: number, @Param('sellerId', ParseUUIDPipe) sellerId: string) {
    return this.tax.unmarkFiled(user, sellerId, year);
  }
}
