import { Body, Controller, Get, Header, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsObject } from 'class-validator';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { RecruitmentService } from './recruitment.service';

export class RecruitmentKitDto {
  /** Whole kit; cleaned and checked by normalizeRecruitmentKit (limits, slugs, required texts). */
  @IsObject() kit: Record<string, unknown>;
}

/** Admin → Captación de vendedores. */
@ApiTags('admin')
@Controller('admin/recruitment')
export class RecruitmentController {
  constructor(private readonly recruitment: RecruitmentService) {}

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get()
  kit() {
    return this.recruitment.kit();
  }

  @Roles('ADMIN')
  @Put()
  save(@CurrentUser() user: RequestUser, @Body() dto: RecruitmentKitDto) {
    return this.recruitment.saveKit(user, dto.kit);
  }

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('report')
  report(@Query('from') from?: string, @Query('to') to?: string) {
    return this.recruitment.report({ from, to });
  }
}
