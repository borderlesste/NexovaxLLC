import { Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/auth';
import { LiveReadinessService } from './live-readiness.service';

/** Production readiness (Admin → Configuración → Verificación de producción). */
@ApiTags('admin')
@Controller('admin/readiness')
export class AdminReadinessController {
  constructor(private readonly readiness: LiveReadinessService) {}

  /** Latest result (at most 10 minutes old). */
  @Roles('ADMIN')
  @Get()
  get() {
    return this.readiness.report();
  }

  /** Checks again now. */
  @Roles('ADMIN')
  @Post('run')
  run() {
    return this.readiness.report(true);
  }
}
