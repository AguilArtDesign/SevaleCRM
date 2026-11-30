import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createOrderCommentSchema,
  orderCommentIdSchema,
  orderCommentsQuerySchema,
  orderOperationIdSchema,
} from '@sevale/validation';
import type { ZodType } from 'zod';
import type { AuthenticatedRequest } from '../auth/auth.guard.js';
import { requireCommentsDeletionEnabled } from '../common/comments-deletion.js';
import { RequirePermissions } from '../permissions/require-permissions.decorator.js';
import { OrdersService } from './orders.service.js';

function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BadRequestException({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: result.error.issues[0]?.message || 'Los datos enviados no son válidos.',
      },
    });
  }
  return result.data;
}

// Novedades de una operación. La conversación es de la venta, no de cada pedido de tienda: una
// operación partida en Seratus y Pali comparte el mismo historial desde las dos filas. El borrado
// existe solo para que el administrador limpie contenido de prueba.
@Controller('orders/:operationId/comments')
@RequirePermissions('orders.read')
export class OrderCommentsController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(@Param('operationId') operationId: string, @Query() query: unknown) {
    return this.orders.comments(
      parseInput(orderOperationIdSchema, operationId),
      parseInput(orderCommentsQuerySchema, query),
    );
  }

  @Post()
  @RequirePermissions('orders.comments.create')
  create(
    @Param('operationId') operationId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.orders.addComment(
      parseInput(orderOperationIdSchema, operationId),
      parseInput(createOrderCommentSchema, body),
      request.auth.user.id,
    );
  }

  @Delete(':commentId')
  @RequirePermissions('orders.comments.delete')
  remove(@Param('operationId') operationId: string, @Param('commentId') commentId: string) {
    requireCommentsDeletionEnabled();
    return this.orders.removeComment(
      parseInput(orderOperationIdSchema, operationId),
      parseInput(orderCommentIdSchema, commentId),
    );
  }

  // Vaciar la conversación entera. Sin `:commentId` para no chocar con el borrado individual.
  @Delete()
  @RequirePermissions('orders.comments.delete')
  clear(@Param('operationId') operationId: string) {
    requireCommentsDeletionEnabled();
    return this.orders.clearComments(parseInput(orderOperationIdSchema, operationId));
  }
}
