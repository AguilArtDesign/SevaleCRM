import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  createOrderOperationSchema,
  customerIdSchema,
  customerOrdersQuerySchema,
  orderIdSchema,
  orderActivityQuerySchema,
  orderListQuerySchema,
  orderOperationIdSchema,
  updateOrderOperationSchema,
  updateShipmentSchema,
} from '@sevale/validation';
import type { ZodType } from 'zod';
import type { AuthenticatedRequest } from '../auth/auth.guard.js';
import { RequirePermissions } from '../permissions/require-permissions.decorator.js';
import { OrdersService } from './orders.service.js';

function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new BadRequestException({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message: result.error.issues[0]?.message || 'Los datos enviados no son válidos.',
    },
  });
}

@Controller('orders')
@RequirePermissions('orders.read')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(@Query() query: unknown) {
    return this.orders.list(parseInput(orderListQuerySchema, query));
  }

  @Get('customer/:customerId')
  customerOrders(@Param('customerId') customerId: string, @Query() query: unknown) {
    return this.orders.customerOrders(
      parseInput(customerIdSchema, customerId),
      parseInput(customerOrdersQuerySchema, query),
    );
  }

  // Va antes de `:id`: si se declarara después, «mentionable-users» se tomaría como un id.
  @Get('mentionable-users')
  @RequirePermissions('orders.read', 'orders.comments.create')
  mentionableUsers() {
    return this.orders.mentionableUsers();
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.orders.detail(parseInput(orderOperationIdSchema, id));
  }

  @Post()
  @RequirePermissions('orders.create')
  create(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.orders.create(parseInput(createOrderOperationSchema, body), request.auth.user.id);
  }

  @Patch(':id')
  @RequirePermissions('orders.update')
  update(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.orders.update(
      parseInput(orderOperationIdSchema, id),
      parseInput(updateOrderOperationSchema, body),
      request.auth.user.id,
    );
  }

  @Delete(':id')
  @RequirePermissions('orders.delete')
  remove(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.remove(parseInput(orderOperationIdSchema, id), request.auth.user.id);
  }

  @Post(':id/reopen')
  @RequirePermissions('orders.update')
  reopen(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.reopen(parseInput(orderOperationIdSchema, id), request.auth.user.id);
  }

  /**
   * Reabre una operación completada del CRM para corregirla. Permiso propio y no `orders.update`:
   * reabrir una operación ya cerrada es una decisión administrativa, y al volver a completarla se
   * actualizan los pedidos que ya existen en las tiendas.
   */
  @Post(':id/reopen-completed')
  @RequirePermissions('orders.reopen')
  reopenCompleted(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.reopenCompleted(
      parseInput(orderOperationIdSchema, id),
      request.auth.user.id,
    );
  }

  @Post(':id/complete')
  @RequirePermissions('orders.complete')
  complete(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.complete(parseInput(orderOperationIdSchema, id), request.auth.user.id);
  }

  @Post(':id/sync')
  @RequirePermissions('orders.sync.retry')
  retrySync(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.retrySync(parseInput(orderOperationIdSchema, id), request.auth.user.id);
  }

  @Post('rows/:id/sync')
  @RequirePermissions('orders.sync.retry')
  retryOrderSync(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.retryOrderSync(parseInput(orderIdSchema, id), request.auth.user.id);
  }

  @Put(':id/shipment')
  @RequirePermissions('orders.shipping.update')
  updateShipment(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.orders.updateShipment(
      parseInput(orderOperationIdSchema, id),
      parseInput(updateShipmentSchema, body),
      request.auth.user.id,
    );
  }

  @Post(':id/shipment/sync')
  @RequirePermissions('orders.shipping.update')
  retryShipmentSync(@Param('id') id: string) {
    return this.orders.retryShipmentSync(parseInput(orderOperationIdSchema, id));
  }

  /**
   * Aviso manual al cliente con la transportadora y la guía. Logística decide cuándo enviarlo; no
   * sale automáticamente al cambiar el envío de estado.
   */
  @Post(':id/shipment/notify')
  @RequirePermissions('orders.shipping.update')
  notifyShipment(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.notifyShipment(parseInput(orderOperationIdSchema, id), request.auth.user.id);
  }

  @Get(':id/activity')
  @RequirePermissions('orders.activity.read')
  activity(@Param('id') id: string, @Query() query: unknown) {
    return this.orders.activity(
      parseInput(orderOperationIdSchema, id),
      parseInput(orderActivityQuerySchema, query),
    );
  }

  @Get(':id/siigo-quotation')
  @RequirePermissions('orders.siigo_quote.create')
  siigoQuotationPreview(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.siigoQuotationPreview(
      parseInput(orderOperationIdSchema, id),
      request.auth.user.id,
    );
  }

  @Post(':id/siigo-quotation')
  @RequirePermissions('orders.siigo_quote.create')
  createSiigoQuotation(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.orders.createSiigoQuotation(
      parseInput(orderOperationIdSchema, id),
      request.auth.user.id,
    );
  }
}
