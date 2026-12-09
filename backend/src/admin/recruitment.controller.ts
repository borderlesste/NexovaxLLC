import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { MANUAL_STAGES } from './recruitment-prospects';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { RecruitmentService } from './recruitment.service';

export class RecruitmentKitDto {
  /** Whole kit; cleaned and checked by normalizeRecruitmentKit (limits, slugs, required texts). */
  @IsObject() kit: Record<string, unknown>;
}

export class ProspectDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(254) email?: string | null;
  @IsOptional() @IsString() @MaxLength(40) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(120) handle?: string | null;
  @IsOptional() @IsString() @MaxLength(5) locale?: string | null;
  @IsOptional() @IsString() @MaxLength(40) channelId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) sells?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
  @IsOptional() @IsIn(MANUAL_STAGES as unknown as string[]) status?: string;
  @IsOptional() @IsString() @MaxLength(200) nextStep?: string | null;
  @IsOptional() @IsString() @MaxLength(10) nextStepAt?: string | null;
}
export class TaskDto {
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(10) dueDate?: string;
  @IsOptional() @IsString() @MaxLength(40) channelId?: string | null;
  @IsOptional() @IsString() @MaxLength(40) templateId?: string | null;
  @IsOptional() @IsBoolean() done?: boolean;
}
export class LoadPlanDto {
  @IsString() @MaxLength(10) start: string;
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

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('prospects')
  prospects(@Query() q: Record<string, string>) {
    return this.recruitment.prospects({ stage: q.stage, channel: q.channel, search: q.search, due: q.due, page: Number(q.page) || 1 });
  }

  @Roles('ADMIN')
  @Post('prospects')
  createProspect(@CurrentUser() user: RequestUser, @Body() dto: ProspectDto) {
    return this.recruitment.createProspect(user, dto);
  }

  @Roles('ADMIN')
  @Put('prospects/:id')
  updateProspect(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProspectDto) {
    return this.recruitment.updateProspect(id, dto);
  }

  @Roles('ADMIN')
  @Delete('prospects/:id')
  deleteProspect(@Param('id', ParseUUIDPipe) id: string) {
    return this.recruitment.deleteProspect(id);
  }

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('tasks')
  tasks(@Query('done') done?: string) {
    return this.recruitment.tasks({ done });
  }

  @Roles('ADMIN')
  @Post('tasks')
  createTask(@CurrentUser() user: RequestUser, @Body() dto: TaskDto) {
    return this.recruitment.createTask(user, dto);
  }

  @Roles('ADMIN')
  @Post('tasks/plan')
  loadPlan(@CurrentUser() user: RequestUser, @Body() dto: LoadPlanDto) {
    return this.recruitment.loadPlan(user, dto.start);
  }

  @Roles('ADMIN')
  @Put('tasks/:id')
  updateTask(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TaskDto) {
    return this.recruitment.updateTask(user, id, dto);
  }

  @Roles('ADMIN')
  @Delete('tasks/:id')
  deleteTask(@Param('id', ParseUUIDPipe) id: string) {
    return this.recruitment.deleteTask(id);
  }
}
