import { Controller, Get, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, RequestUser, requireSeller, Roles } from '../auth/auth';
import { OrderInvoicesService } from './order-invoices.service';

/** Invoice of one store order with the commission breakdown (Admin → Pedidos → pedido → Factura). `id` is the store order. */
@ApiTags('admin')
@Controller('admin/order-invoices')
export class AdminOrderInvoicesController {
  constructor(private readonly invoices: OrderInvoicesService) {}

  @Roles('ADMIN')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }

  @Roles('ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/send')
  send(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.sendToSeller(user, id);
  }
}

/** The order invoices the store may open (Vendedor → Finanzas → Facturas). */
@ApiTags('seller')
@Controller('seller/order-invoices')
export class SellerOrderInvoicesController {
  constructor(private readonly invoices: OrderInvoicesService) {}

  @Get()
  list(@CurrentUser() user: RequestUser, @Headers('x-seller-id') h?: string) {
    return this.invoices.sharedWith(requireSeller(user, h, 'FINANCE').id);
  }

  @Get(':id')
  get(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Headers('x-seller-id') h?: string) {
    return this.invoices.forSeller(requireSeller(user, h, 'FINANCE').id, id);
  }
}
