import { Controller, Get, Header, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../auth/auth';
import { CapacityService, isResource } from './capacity.service';

/** Admin → Capacidad: what fails, what is healthy and what needs more resources. */
@ApiTags('admin')
@Controller('admin/capacity')
export class CapacityController {
  constructor(private readonly capacity: CapacityService) {}

  /** Latest check (every 5 minutes) with the server's memory and processor of the moment. */
  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get()
  get() {
    return this.capacity.report();
  }

  /** Checks everything again now. */
  @Roles('ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('run')
  run() {
    return this.capacity.report(true);
  }

  /** How many things fail or need an increase (number in the menu). */
  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('attention')
  attention() {
    return this.capacity.attention();
  }

  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Get('history')
  history(@Query('metric') metric?: string, @Query('days') days?: string) {
    return this.capacity.history(isResource(metric) ? metric : 'MEMORY', [1, 7, 30].includes(Number(days)) ? Number(days) : 7);
  }
}
