import { Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequestUser, Roles } from '../auth/auth';
import { ProductPhotoColorsService } from './product-photo-colors.service';

/** Admin → Configuración → Asistente de IA: link the photos of existing products to their colors. */
@ApiTags('admin')
@Controller('admin/product-ai/photo-colors')
export class ProductPhotoColorsController {
  constructor(private readonly photos: ProductPhotoColorsService) {}

  @Roles('ADMIN')
  @Get()
  status() {
    return this.photos.status();
  }

  @Roles('ADMIN')
  @Post()
  start(@CurrentUser() user: RequestUser) {
    return this.photos.startBackfill(user?.id);
  }
}
