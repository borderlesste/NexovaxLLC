import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser, FreshUser, RequestUser, requireSeller, Roles } from '../auth/auth';
import { IsCleanText, IsPhone } from '../common/validators';
import { HUB_DELIVERY_LIMITS, HUB_SIZES, HubSize } from './hub-delivery';
import { HubDeliveryService } from './hub-delivery.service';
import { HubPackageAction, HubPackagesService } from './hub-packages.service';
import { HubHoursDto, hubUpload, sendPrivateFile } from './hubs.controller';

const SIZE_MESSAGE = 'Elige el tamaño de la caja.';
const CODE_MESSAGE = 'Escribe los 6 números del código.';

class HubCheckInDto {
  @IsIn(HUB_SIZES as unknown as string[], { message: SIZE_MESSAGE }) size: HubSize;
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() damaged?: boolean;
  @IsOptional() @IsCleanText(0, 300) note?: string;
}
class HubCodeDto {
  @Transform(({ value }) => String(value ?? '').replace(/\D/g, '')) @Matches(/^\d{6}$/, { message: CODE_MESSAGE }) code: string;
}
class HubPickupDto extends HubCodeDto {
  @IsBoolean() confirm: boolean;
}
class OwnHubDto {
  @IsPhone() phone: string;
  @IsOptional() @IsCleanText(0, 200) reference?: string;
  @IsArray() @ArrayMaxSize(21) @ValidateNested({ each: true }) @Type(() => HubHoursDto) hours: HubHoursDto[];
  @IsInt({ message: 'Indica cuántos paquetes puedes guardar (número entero).' }) @Min(1, { message: 'Indica cuántos paquetes puedes guardar (número entero).' })
  @Max(10000, { message: 'Indica cuántos paquetes puedes guardar (número entero).' }) capacityPackages: number;
}
class ProductHubSizeDto {
  @ValidateIf((o) => o.size !== null) @IsIn(HUB_SIZES as unknown as string[], { message: SIZE_MESSAGE }) size: HubSize | null;
}
class HubPackageActionDto {
  @IsIn(['UNLOCK', 'DELIVER', 'EXTEND', 'SEND_BACK', 'CONFIRM_RETURN', 'LOST']) action: HubPackageAction;
  @IsOptional() @IsCleanText(0, 500) note?: string;
  @IsOptional() @IsInt() @Min(HUB_DELIVERY_LIMITS.storageDays[0]) @Max(HUB_DELIVERY_LIMITS.storageDays[1]) days?: number;
}
class HubFindDto {
  @IsString() @MaxLength(40) q: string;
}

/** Mi cuenta → Hub → Paquetes: what the person in charge of a Hub does with the boxes. */
@ApiTags('hubs')
@Controller('me/hub/packages')
export class HubPackagesController {
  constructor(private readonly packages: HubPackagesService) {}

  @Get()
  panel(@CurrentUser() user: RequestUser) {
    return this.packages.panel(user);
  }

  @Get('find')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  find(@CurrentUser() user: RequestUser, @Query() dto: HubFindDto) {
    return this.packages.find(user, dto.q);
  }

  @Put('hub')
  @FreshUser()
  hub(@CurrentUser() user: RequestUser, @Body() dto: OwnHubDto) {
    return this.packages.updateOwnHub(user, dto);
  }

  @Post(':id/check-in')
  @FreshUser()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', hubUpload))
  checkIn(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubCheckInDto, @UploadedFile() file?: Express.Multer.File) {
    return this.packages.checkIn(user, id, dto, file);
  }

  @Post(':id/pickup')
  @FreshUser()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  pickup(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubPickupDto) {
    return this.packages.pickup(user, id, dto.code, dto.confirm);
  }

  @Post(':id/return')
  @FreshUser()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  returned(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubCodeDto) {
    return this.packages.returnToStore(user, id, dto.code);
  }
}

/** Photos of the box in the buyer's order, and the store's part: size of each product and photo before sending. */
@ApiTags('hubs')
@Controller()
export class HubOrdersController {
  constructor(
    private readonly packages: HubPackagesService,
    private readonly delivery: HubDeliveryService,
  ) {}

  @Get('me/hub-packages/:id/files/:fileId')
  async buyerFile(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    sendPrivateFile(res, await this.packages.file({ kind: 'customer', userId: user.id }, id, fileId));
  }

  @Get('seller/hub-packages/:id/files/:fileId')
  async sellerFile(
    @CurrentUser() user: RequestUser, @Headers('x-seller-id') sid: string | undefined, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response,
  ) {
    sendPrivateFile(res, await this.packages.file({ kind: 'seller', sellerId: requireSeller(user, sid, 'ORDERS').id, userId: user.id }, id, fileId));
  }

  @Post('seller/seller-orders/:id/hub-photo')
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @UseInterceptors(FileInterceptor('file', hubUpload))
  photo(@CurrentUser() user: RequestUser, @Headers('x-seller-id') sid: string | undefined, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: Express.Multer.File) {
    return this.packages.sellerPhoto(requireSeller(user, sid, 'ORDERS').id, id, user.id, file);
  }

  @Get('seller/products/:id/hub-size')
  size(@CurrentUser() user: RequestUser, @Headers('x-seller-id') sid: string | undefined, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.productSize(requireSeller(user, sid, 'PRODUCTS').id, id);
  }

  @Put('seller/products/:id/hub-size')
  setSize(@CurrentUser() user: RequestUser, @Headers('x-seller-id') sid: string | undefined, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductHubSizeDto) {
    return this.delivery.setProductSize(requireSeller(user, sid, 'PRODUCTS').id, id, dto.size, user.id);
  }
}

/** Admin → Hubs → Paquetes. */
@ApiTags('admin')
@Controller('admin/hub-packages')
export class AdminHubPackagesController {
  constructor(private readonly packages: HubPackagesService) {}

  @Roles('ADMIN')
  @Get()
  list(@Query('filter') filter?: string) {
    return this.packages.list(filter ?? '');
  }

  @Roles('ADMIN')
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.packages.detail(id);
  }

  @Roles('ADMIN')
  @Get(':id/files/:fileId')
  async file(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    sendPrivateFile(res, await this.packages.file({ kind: 'admin', userId: user.id }, id, fileId));
  }

  @Roles('ADMIN')
  @FreshUser()
  @Post(':id/action')
  act(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubPackageActionDto) {
    return this.packages.act(user, id, dto.action, dto);
  }
}
