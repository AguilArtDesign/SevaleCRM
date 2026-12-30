import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type {
  CreateOrderCommentInput,
  CreateOrderOperationInput,
  CustomerOrdersQuery,
  OrderActivityQuery,
  OrderCommentsQuery,
  OrderListQuery,
  UpdateShipmentInput,
  UpdateOrderOperationInput,
} from '@sevale/validation';
import {
  isLocalDispatch,
  isNotifiableShipmentCarrier,
  orderCurrency,
  resolveCouponType,
  resolvePaymentMethod,
  resolveShipmentStatus,
  resolveShipmentTracking,
  resolveShippingMethod,
  splitShippingCents,
  toShippingCents,
} from '@sevale/shared';
import { Prisma, type Product, type Store } from '../generated/prisma/client.js';
import { capitalizeCustomerName } from '../customers/customer-data-sanitizer.js';
import { OrdersRepository, type OrderOperationDetail } from './orders.repository.js';
import type {
  PreparedOperation,
  PreparedOrderCoupon,
  PreparedOrderItem,
  PreparedStoreOrder,
} from './orders.types.js';
import { WooOrderOutboundService } from './woo-order-outbound.service.js';
import { ShipmentSyncService } from './shipment-sync.service.js';
import { SiigoQuotationService } from './siigo-quotation.service.js';
import { quotableOrder } from './siigo-quotation-input.js';
import { completableStoreOperation } from './order-completion-window.js';
import { formattedReopenFrom, reopenableOrder } from './order-reopen-window.js';
import { OrderEventPublisher } from './order-event-publisher.service.js';
import { OrderEventsService } from './order-events.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { MailService } from '../auth/mail.service.js';

type OperationInput = CreateOrderOperationInput;

function businessError(
  Exception:
    | typeof BadRequestException
    | typeof ConflictException
    | typeof NotFoundException
    | typeof ServiceUnavailableException,
  code: string,
  message: string,
) {
  return new Exception({ success: false, error: { code, message } });
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function decimal(value: string | number | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function zero(): Prisma.Decimal {
  return decimal(0);
}

function sum(values: Prisma.Decimal[]): Prisma.Decimal {
  return values.reduce((total, value) => total.plus(value), zero());
}

function roundMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2);
}

function operationCode(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .formatToParts(date)
    .reduce<Record<string, string>>((result, part) => {
      if (part.type !== 'literal') result[part.type] = part.value;
      return result;
    }, {});
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const random = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `OP${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}${parts.second}${random}`;
}

function money(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

/**
 * Un nombre de persona se muestra con inicial mayúscula. Los pedidos creados antes de normalizar en
 * el alta guardaron lo que se escribió, así que se corrige al leer: la ficha, el recibo y el
 * formulario de edición coinciden con un pedido nuevo sin reescribir la fila guardada.
 *
 * No se puede recuperar la tilde: "HERNANDEZ" vuelve como "Hernandez", no como "Hernández". Un
 * nombre escrito sin tildes tampoco las gana.
 */
function capitalizedName(value: string | null): string | null {
  return value ? capitalizeCustomerName(value) : null;
}

/** El nombre visible de un cliente se normaliza solo si es persona: una empresa conserva su forma. */
function withNormalizedCustomer<T extends { personType?: string; displayName?: string | null }>(
  customer: T,
): T {
  if (customer.personType !== 'PERSON') return customer;
  return { ...customer, displayName: capitalizedName(customer.displayName ?? '') ?? '' };
}

function serializeItem(item: OrderOperationDetail['orders'][number]['items'][number]) {
  return {
    ...item,
    originalPrice: item.originalPrice ? money(item.originalPrice) : null,
    unitPrice: money(item.unitPrice),
    subtotal: money(item.subtotal),
    discountTotal: money(item.discountTotal),
    total: money(item.total),
  };
}

function serializeDetail(operation: OrderOperationDetail) {
  return {
    ...operation,
    // Los pedidos anteriores a la normalización guardaron el nombre tal como se escribió. Se
    // corrige al leer para que la ficha, el recibo y la edición muestren la misma forma que un
    // pedido nuevo, sin reescribir la fila.
    billingFirstName: capitalizedName(operation.billingFirstName),
    billingLastName: capitalizedName(operation.billingLastName),
    shippingFirstName: capitalizedName(operation.shippingFirstName),
    shippingLastName: capitalizedName(operation.shippingLastName),
    customer: withNormalizedCustomer(operation.customer),
    couponAmount: operation.couponAmount ? money(operation.couponAmount) : null,
    subtotal: money(operation.subtotal),
    discountTotal: money(operation.discountTotal),
    shippingTotal: money(operation.shippingTotal),
    total: money(operation.total),
    orders: operation.orders.map((order) => ({
      ...order,
      wooOrderId: order.wooOrderId?.toString() ?? null,
      subtotal: money(order.subtotal),
      discountTotal: money(order.discountTotal),
      shippingTotal: money(order.shippingTotal),
      total: money(order.total),
      items: order.items.map(serializeItem),
      coupons: order.coupons.map((coupon) => ({
        ...coupon,
        discountTotal: money(coupon.discountTotal),
      })),
    })),
    siigoQuotation: operation.siigoQuotation
      ? {
          ...operation.siigoQuotation,
          exchangeRate: operation.siigoQuotation.exchangeRate
            ? operation.siigoQuotation.exchangeRate.toFixed(6)
            : null,
        }
      : null,
  };
}

type OrderOperationCommentRow = Awaited<ReturnType<OrdersRepository['createComment']>>;

function serializeOrderOperationComment(comment: OrderOperationCommentRow) {
  return {
    id: comment.id,
    operationId: comment.operationId,
    comment: comment.comment,
    author: comment.user,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
  };
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly orders: OrdersRepository,
    private readonly outbound: WooOrderOutboundService,
    private readonly shipmentSync: ShipmentSyncService,
    private readonly siigoQuotation: SiigoQuotationService,
    private readonly events: OrderEventPublisher,
    private readonly trail: OrderEventsService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  async list(query: OrderListQuery) {
    const [orders, total] = await this.orders.list(query);
    // Una cotización que ya existe en Siigo puede necesitar reenvío aunque su último intento haya
    // fallado: se consultan de una vez todas las operaciones con documento externo, no fila por fila.
    const existingQuotations = orders
      .filter(({ operation }) => operation.siigoQuotation?.externalId)
      .map(({ operation }) => operation.id);
    const outdated = await this.siigoQuotation.outdatedQuotations(existingQuotations);
    return {
      data: orders.map(({ operation, ...order }) => ({
        ...order,
        operationId: operation.id,
        operationCode: operation.operationCode,
        source: operation.source,
        status: operation.status,
        currency: operation.currency,
        createdAt: operation.createdAt,
        updatedAt: operation.updatedAt,
        /**
         * Cuándo se reabrió un pedido de la tienda. La fila lo muestra en lugar del estado de la
         * tienda, que seguirá diciendo que está cancelado hasta que allá lo muevan.
         */
        reopenedAt: operation.reopenedAt,
        /**
         * Si el comercial puede cerrar la operación desde el CRM. La regla vive en el backend para
         * que el panel no la repita: una operación del CRM siempre, una de la tienda solo si la
         * reabrieron o si la tienda la dejó abierta esperando una gestión humana.
         */
        completionAllowed:
          operation.status === 'PENDING' &&
          (operation.source === 'CRM' ||
            completableStoreOperation(
              operation.orders,
              operation.createdAt,
              operation.reopenedAt != null,
            )),
        /**
         * Si hay algo que consultar del envío: un estado —«Preparando» incluido— o una guía. El panel
         * de Pedidos ofrece «Detalles de envío» solo entonces; asignarlo sigue siendo tarea del panel
         * de Envíos. Un despacho interno o local con estado ya muestra la acción.
         */
        shipmentReady: Boolean(
          operation.shipment && (operation.shipment.status || operation.shipment.trackingNumber),
        ),
        /**
         * Si el pedido puede reabrirse. El panel lo usa en vez de repetir la regla del corte: un
         * pedido anterior a la fecha de reapertura ya es historial y el backend lo rechazaría.
         */
        reopenAllowed:
          operation.source === 'WOOCOMMERCE' &&
          operation.status === 'CANCELLED' &&
          reopenableOrder(order.wooCreatedAt ?? operation.createdAt),
        customer: withNormalizedCustomer(operation.customer),
        /**
         * Qué ofrece la acción de la fila. "Ver" cuando Siigo ya tiene exactamente este pedido;
         * "Actualizar" cuando la cotización existe pero el pedido cambió después; "Crear" mientras
         * no haya nada enviado.
         */
        quotationAction: !operation.siigoQuotation?.externalId
          ? ('CREATE' as const)
          : outdated.has(operation.id)
            ? ('UPDATE' as const)
            : ('VIEW' as const),
        /**
         * La cotización ya creada en Siigo, para su propia columna del listado. `name` es el
         * identificador que ve el cliente (`C-1-844`) y `url` el enlace público del documento.
         * Mientras no haya nada enviado, la fila no tiene cotización.
         */
        quotation: operation.siigoQuotation?.name
          ? {
              number: operation.siigoQuotation.number,
              name: operation.siigoQuotation.name,
              url: operation.siigoQuotation.url,
            }
          : null,
        /**
         * Si el pedido admite que se le cree o actualice la cotización. El panel lo usa en vez de
         * repetir la regla: el corte de los pedidos completados vive en un solo sitio.
         */
        quotationAllowed: quotableOrder(
          order.wooStatus,
          order.wooCreatedAt ?? operation.createdAt,
          operation.status,
          operation.reopenedAt != null,
        ),
        wooOrderId: order.wooOrderId?.toString() ?? null,
        wooStatus: order.wooStatus,
        subtotal: money(order.subtotal),
        discountTotal: money(order.discountTotal),
        shippingTotal: money(order.shippingTotal),
        total: money(order.total),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  async detail(id: number) {
    const operation = await this.orders.detail(id);
    if (!operation) {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    return serializeDetail(operation);
  }

  activity(id: number, query: OrderActivityQuery) {
    return this.trail.list(id, query);
  }

  /**
   * Novedades de la operación, en orden cronológico. La conversación es de la venta, no de cada
   * pedido de tienda: una operación partida en Seratus y Pali comparte el mismo historial desde las
   * dos filas.
   */
  async comments(operationId: number, query: OrderCommentsQuery) {
    await this.ensureOperation(operationId);
    const [rows, total] = await this.orders.comments(operationId, query.page, query.pageSize);
    return {
      data: rows.map(serializeOrderOperationComment),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  async addComment(operationId: number, input: CreateOrderCommentInput, userId: string) {
    const operation = await this.ensureOperation(operationId);
    const comment = await this.orders.createComment(operationId, userId, input);
    await this.notifyMentions(operation, comment.comment, input.mentionUserIds, userId);
    return serializeOrderOperationComment(comment);
  }

  mentionableUsers() {
    return this.orders.mentionableUsers();
  }

  /**
   * Avisa solo a las personas mencionadas que siguen activas y cuyo `@nombre` sigue en el texto. El
   * autor no se avisa a sí mismo. Los ids los aporta la interfaz al seleccionar a la persona; el
   * texto confirma que la mención no se borró antes de enviar.
   */
  private async notifyMentions(
    operation: {
      id: number;
      operationCode: string;
      siigoQuotation: { name: string | null } | null;
    },
    comment: string,
    mentionUserIds: string[],
    actorUserId: string,
  ) {
    const ids = [...new Set(mentionUserIds)].filter((id) => id !== actorUserId);
    if (ids.length === 0) return;
    const users = await this.orders.activeUsersByIds(ids);
    const mentioned = users.filter(({ name }) => comment.includes(`@${name}`));
    if (mentioned.length === 0) return;
    await this.notifications.createOrderCommentMention({
      operation,
      actorUserId,
      targetUserIds: mentioned.map(({ id }) => id),
    });
  }

  /** Borrado reservado al administrador para limpiar contenido de prueba, como en Convenios. */
  async removeComment(operationId: number, commentId: number) {
    await this.ensureOperation(operationId);
    const comment = await this.orders.findComment(operationId, commentId);
    if (!comment) {
      throw businessError(NotFoundException, 'ORDER_COMMENT_NOT_FOUND', 'El comentario no existe.');
    }
    await this.orders.deleteComment(commentId);
    return { success: true as const, id: commentId };
  }

  /** Vacía la conversación completa de una operación. Devuelve cuántos comentarios se borraron. */
  async clearComments(operationId: number) {
    await this.ensureOperation(operationId);
    const { count } = await this.orders.clearComments(operationId);
    return { success: true as const, removed: count };
  }

  private async ensureOperation(id: number) {
    const operation = await this.orders.findOperation(id);
    if (!operation) {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    return operation;
  }

  /**
   * Historial del cliente consultado desde su detalle. Devuelve una fila por pedido de tienda y, en
   * la misma respuesta, el resumen del histórico completo para no tener que recorrer las páginas.
   */
  async customerOrders(customerId: number, query: CustomerOrdersQuery) {
    const customer = await this.orders.findCustomer(customerId);
    if (!customer) {
      throw businessError(NotFoundException, 'CUSTOMER_NOT_FOUND', 'El cliente no existe.');
    }

    const [[rows, total], [totalOrders, completedTotals]] = await Promise.all([
      this.orders.customerOrders(customerId, query.page, query.pageSize),
      this.orders.customerOrdersSummary(customerId),
    ]);

    return {
      data: rows.map(({ operation, ...order }) => ({
        ...order,
        operationId: operation.id,
        operationCode: operation.operationCode,
        source: operation.source,
        status: operation.status,
        currency: operation.currency,
        createdAt: operation.createdAt,
        updatedAt: operation.updatedAt,
        wooOrderId: order.wooOrderId?.toString() ?? null,
        wooStatus: order.wooStatus,
        subtotal: money(order.subtotal),
        discountTotal: money(order.discountTotal),
        shippingTotal: money(order.shippingTotal),
        total: money(order.total),
        paymentMethod: operation.paymentMethod,
        paymentMethodTitle: operation.paymentMethodTitle,
        createdBy: operation.createdBy,
        billing: {
          firstName: capitalizedName(operation.billingFirstName),
          lastName: capitalizedName(operation.billingLastName),
          company: operation.billingCompany,
          address1: operation.billingAddress1,
          address2: operation.billingAddress2,
          city: operation.billingCity,
          state: operation.billingState,
          postcode: operation.billingPostcode,
          country: operation.billingCountry,
          email: operation.billingEmail,
          phone: operation.billingPhone,
        },
        shipping: {
          method: operation.shippingMethod,
          methodTitle: operation.shippingMethodTitle,
          firstName: capitalizedName(operation.shippingFirstName),
          lastName: capitalizedName(operation.shippingLastName),
          address1: operation.shippingAddress1,
          address2: operation.shippingAddress2,
          city: operation.shippingCity,
          state: operation.shippingState,
          postcode: operation.shippingPostcode,
          country: operation.shippingCountry,
          phone: operation.shippingPhone,
        },
        items: order.items.map(serializeItem),
        coupons: order.coupons.map((coupon) => ({
          ...coupon,
          discountTotal: money(coupon.discountTotal),
        })),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
      summary: {
        totalOrders,
        completedTotals: completedTotals.map((row) => ({
          currency: row.currency,
          total: row._sum.total ? money(row._sum.total) : '0.00',
        })),
      },
    };
  }

  async create(input: CreateOrderOperationInput, createdByUserId: string) {
    const prepared = await this.prepare(input);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const operation = await this.orders.create(operationCode(), createdByUserId, prepared);
        await this.events.operationCreated(operation, createdByUserId);
        await this.trail.recordCreated(
          {
            id: operation.id,
            operationCode: operation.operationCode,
            customerName: operation.customer.displayName,
          },
          createdByUserId,
        );
        return serializeDetail(operation);
      } catch (error) {
        if (isUniqueConstraintError(error) && attempt < 4) continue;
        throw error;
      }
    }
    throw businessError(
      ConflictException,
      'ORDER_CODE_CONFLICT',
      'No fue posible generar un código único para la operación.',
    );
  }

  async update(id: number, input: UpdateOrderOperationInput, userId: string) {
    const prepared = await this.prepare(input);
    const before = await this.orders.detail(id);
    const result = await this.orders.updatePending(id, prepared, userId);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (result.outcome === 'NOT_EDITABLE') {
      throw businessError(
        ConflictException,
        'ORDER_NOT_EDITABLE',
        'Solo las operaciones pendientes pueden editarse.',
      );
    }
    if (result.outcome === 'CURRENCY_LOCKED') {
      throw businessError(
        ConflictException,
        'ORDER_CURRENCY_LOCKED',
        'La moneda de la operación no se puede cambiar después de crearla.',
      );
    }
    this.events.operationUpdated(result.operation);
    if (before) await this.trail.recordUpdated(before, result.operation, userId);
    return serializeDetail(result.operation);
  }

  async retryShipmentSync(id: number) {
    const operation = await this.orders.detail(id);
    if (!operation) {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (!operation.shipment) {
      throw businessError(
        ConflictException,
        'SHIPMENT_NOT_FOUND',
        'La operación todavía no tiene información de envío.',
      );
    }
    const synchronized = await this.shipmentSync.synchronize(operation.shipment.id, true);
    if (!synchronized) {
      throw businessError(
        ConflictException,
        'SHIPMENT_SYNC_NOT_REQUIRED',
        'El envío no tiene integraciones con error pendientes de reintento.',
      );
    }
    const updated = await this.orders.detail(id);
    if (!updated)
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    this.events.shipmentUpdated(updated);
    return serializeDetail(updated);
  }

  async createSiigoQuotation(id: number, userId: string) {
    const claim = await this.siigoQuotation.claim(id);
    if (claim.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (claim.outcome === 'NOT_ALLOWED') {
      throw businessError(
        ConflictException,
        'SIIGO_QUOTATION_NOT_ALLOWED',
        'No puedes crear una cotización para una operación cancelada.',
      );
    }
    if (claim.outcome === 'IN_PROGRESS') {
      throw businessError(
        ConflictException,
        'SIIGO_QUOTATION_IN_PROGRESS',
        'La cotización ya se está creando en Siigo.',
      );
    }
    if (claim.outcome === 'ALREADY_SYNCED') {
      // El pedido no cambió desde la última vez: Siigo ya tiene exactamente esto.
      return this.detail(id);
    }
    if (claim.outcome === 'CLAIMED') {
      await this.siigoQuotation.synchronize(claim.quotationId, userId);
      const updated = await this.orders.detail(id);
      if (!updated) {
        throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
      }
      this.events.siigoQuotationUpdated(updated);
      await this.trail.recordQuoted(updated, userId);
      return serializeDetail(updated);
    }
    return this.detail(id);
  }

  /** Lo que se enviaría a Siigo y lo que lo impide, sin crear nada. */
  siigoQuotationPreview(id: number, userId: string) {
    return this.siigoQuotation.preview(id, userId);
  }
  async remove(id: number, userId: string) {
    const result = await this.orders.delete(id);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    this.events.operationUpdated(result.operation);
    await this.trail.recordDeleted(result.operation, userId);
    return serializeDetail(result.operation);
  }

  async complete(id: number, userId: string) {
    const claim = await this.orders.claimCompletion(id, userId);
    if (claim.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (claim.outcome === 'NOT_COMPLETABLE') {
      throw businessError(
        ConflictException,
        'ORDER_NOT_COMPLETABLE',
        'Solo una operación pendiente creada en el CRM puede completarse.',
      );
    }
    if (claim.outcome === 'CLAIMED') {
      const outcomes = await this.outbound.synchronize(claim.orderIds);
      const updated = await this.orders.detail(id);
      if (!updated) {
        throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
      }
      this.events.operationCompleted(updated);
      await this.trail.recordCompleted(updated, userId);
      await this.trail.recordSynced(updated, outcomes, userId);
      return serializeDetail(updated);
    }
    return this.detail(id);
  }

  /**
   * Reabre una operación completada creada en el CRM para que el administrador corrija lo que haga
   * falta y vuelva a sincronizarla. Es un ajuste administrativo: la operación vuelve a pendiente y,
   * al completarla otra vez, los pedidos existentes en las tiendas se actualizan con `PUT`.
   */
  async reopenCompleted(id: number, userId: string) {
    const result = await this.orders.reopenCompleted(id, userId);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (result.outcome === 'NOT_REOPENABLE') {
      throw businessError(
        ConflictException,
        'ORDER_NOT_REOPENABLE',
        'Solo se puede reabrir para corregir una operación completada creada en el CRM.',
      );
    }
    this.events.operationUpdated(result.operation);
    await this.trail.recordReopened(result.operation, userId);
    return serializeDetail(result.operation);
  }

  /**
   * Reabre un pedido de la tienda que llegó cancelado, fallido o reembolsado. El comercial lo hace
   * cuando el cliente decide continuar; a partir de ahí la operación se edita, se cotiza y se puede
   * cerrar desde el CRM.
   */
  async reopen(id: number, userId: string) {
    const result = await this.orders.reopen(id, userId);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (result.outcome === 'NOT_REOPENABLE') {
      throw businessError(
        ConflictException,
        'ORDER_NOT_REOPENABLE',
        'Solo se puede reabrir un pedido cancelado que venga de la tienda.',
      );
    }
    if (result.outcome === 'CLOSED') {
      throw businessError(
        ConflictException,
        'ORDER_REOPEN_CLOSED',
        `Solo se pueden reabrir pedidos creados desde el ${formattedReopenFrom()}. Los anteriores ya son parte del historial.`,
      );
    }
    this.events.operationUpdated(result.operation);
    return serializeDetail(result.operation);
  }

  async retrySync(id: number, userId: string) {
    const claim = await this.orders.claimRetry(id);
    if (claim.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (claim.outcome === 'NOT_RETRYABLE') {
      throw businessError(
        ConflictException,
        'ORDER_SYNC_NOT_RETRYABLE',
        'Solo las operaciones completadas desde el CRM pueden reintentar la sincronización.',
      );
    }
    if (claim.outcome === 'NOTHING_TO_RETRY') {
      throw businessError(
        ConflictException,
        'ORDER_SYNC_NOT_REQUIRED',
        'La operación no tiene pedidos con error pendientes de reintento.',
      );
    }
    const outcomes = await this.outbound.synchronize(claim.orderIds);
    const updated = await this.orders.detail(id);
    if (!updated)
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    this.events.syncUpdated(updated);
    await this.trail.recordSynced(updated, outcomes, userId);
    return serializeDetail(updated);
  }

  async retryOrderSync(id: number, userId: string) {
    const claim = await this.orders.claimOrderRetry(id);
    if (claim.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'El pedido no existe.');
    }
    if (claim.outcome === 'NOT_RETRYABLE') {
      throw businessError(
        ConflictException,
        'ORDER_SYNC_NOT_RETRYABLE',
        'Solo los pedidos de operaciones completadas desde el CRM pueden reintentarse.',
      );
    }
    if (claim.outcome === 'NOTHING_TO_RETRY') {
      throw businessError(
        ConflictException,
        'ORDER_SYNC_NOT_REQUIRED',
        'Este pedido no tiene un error de sincronización pendiente.',
      );
    }
    const outcomes = await this.outbound.synchronize(claim.orderIds);
    const updated = await this.orders.detail(claim.operationId);
    if (!updated)
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    this.events.syncUpdated(updated);
    await this.trail.recordSynced(updated, outcomes, userId);
    return serializeDetail(updated);
  }

  async updateShipment(id: number, input: UpdateShipmentInput, actorId: string) {
    const result = await this.orders.updateShipment(id, input, actorId);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    if (result.outcome === 'NOT_ALLOWED') {
      throw businessError(
        ConflictException,
        'SHIPMENT_NOT_ALLOWED',
        'La operación debe tener una cotización creada en Siigo para asignar información de envío.',
      );
    }
    if (result.outcome === 'LOCKED') {
      throw businessError(
        ConflictException,
        'SHIPMENT_LOCKED',
        'La transportadora y el número de guía ya fueron asignados y no se pueden modificar.',
      );
    }
    if (result.outcome === 'STATUS_REGRESSION') {
      throw businessError(
        ConflictException,
        'SHIPMENT_STATUS_REGRESSION',
        'El estado del envío no puede retroceder a uno anterior.',
      );
    }
    const shipmentId = result.operation.shipment?.id;
    // Un guardado idéntico no cambia el envío: no hay nada que volver a sincronizar con las tiendas.
    if (result.changed && shipmentId) await this.shipmentSync.synchronize(shipmentId);
    const updated = await this.orders.detail(id);
    if (!updated)
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    this.events.shipmentUpdated(updated);
    return serializeDetail(updated);
  }

  /**
   * Envía al cliente la transportadora, la guía y el estado del envío, o el aviso de que un
   * distribuidor local entregará el pedido. Es una acción manual de logística: no sale al cambiar
   * de estado. La marca `notifiedAt` se reserva antes de enviar para que dos peticiones simultáneas
   * no manden dos correos; si el envío falla, se retira para poder reintentar.
   */
  async notifyShipment(id: number, actorId: string) {
    const operation = await this.orders.detail(id);
    if (!operation) {
      throw businessError(NotFoundException, 'ORDER_NOT_FOUND', 'La operación no existe.');
    }
    const shipment = operation.shipment;
    // El despacho local no lleva guía: con la transportadora basta para avisar al cliente.
    const localDispatch = isLocalDispatch(shipment?.carrier);
    if (!shipment?.carrier || (!shipment.trackingNumber && !localDispatch)) {
      throw businessError(
        BadRequestException,
        'SHIPMENT_NOT_READY',
        'Asigna la transportadora y el número de guía antes de notificar al cliente.',
      );
    }
    if (!isNotifiableShipmentCarrier(shipment.carrier)) {
      throw businessError(
        BadRequestException,
        'SHIPMENT_CARRIER_NOT_NOTIFIABLE',
        'Solo se puede notificar con Coordinadora, FedEx, Interrapidísimo o Despacho local.',
      );
    }
    if (shipment.notifiedAt) {
      throw businessError(
        ConflictException,
        'SHIPMENT_ALREADY_NOTIFIED',
        'El envío ya fue notificado al cliente.',
      );
    }
    const email = operation.customer.email?.trim();
    if (!email) {
      throw businessError(
        BadRequestException,
        'SHIPMENT_CUSTOMER_EMAIL_MISSING',
        'El cliente no tiene correo registrado.',
      );
    }

    const notifiedAt = new Date();
    if (!(await this.orders.claimShipmentNotification(shipment.id, notifiedAt))) {
      throw businessError(
        ConflictException,
        'SHIPMENT_ALREADY_NOTIFIED',
        'El envío ya fue notificado al cliente.',
      );
    }

    try {
      if (localDispatch) {
        await this.mail.sendLocalDispatchDetails(email, {
          customerName: operation.customer.displayName,
        });
      } else {
        await this.mail.sendShipmentDetails(email, {
          customerName: operation.customer.displayName,
          carrier: shipment.carrier,
          trackingNumber: shipment.trackingNumber!,
          statusLabel: resolveShipmentStatus(shipment.status).label,
          trackingUrl:
            resolveShipmentTracking(shipment.carrier, shipment.trackingNumber)?.url ?? null,
        });
      }
    } catch (error) {
      await this.orders.releaseShipmentNotification(shipment.id, notifiedAt);
      this.logger.warn(
        `No se pudo notificar al cliente el envío de ${operation.operationCode}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
      throw businessError(
        ServiceUnavailableException,
        'SHIPMENT_NOTIFICATION_FAILED',
        'No se pudo enviar el correo al cliente. Inténtalo de nuevo.',
      );
    }

    try {
      await this.orders.createComment(operation.id, actorId, {
        comment: 'Se han enviado los detalles del envío al correo registrado del cliente.',
        mentionUserIds: [],
      });
    } catch (error) {
      // El correo ya salió y la marca impide reenviarlo: la constancia es útil, pero no revierte
      // el aviso ni habilita un segundo envío.
      this.logger.warn(
        `No se pudo dejar la constancia del correo de ${operation.operationCode}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }

    const updated = await this.orders.detail(id);
    if (updated) this.events.shipmentUpdated(updated);
    return { success: true, notifiedAt: notifiedAt.toISOString() };
  }

  private async prepare(input: OperationInput): Promise<PreparedOperation> {
    const paymentMethod = resolvePaymentMethod(input.paymentMethod);
    if (!paymentMethod) {
      throw businessError(
        BadRequestException,
        'ORDER_PAYMENT_METHOD_INVALID',
        'El método de pago seleccionado no es válido.',
      );
    }
    const shippingMethod = resolveShippingMethod(input.shippingMethod);
    if (!shippingMethod) {
      throw businessError(
        BadRequestException,
        'ORDER_SHIPPING_METHOD_INVALID',
        'El método de envío seleccionado no es válido.',
      );
    }

    const [customer, products, coupon] = await Promise.all([
      this.orders.findCustomer(input.customerId),
      this.orders.findProducts(input.items.map(({ productId }) => productId)),
      input.couponId ? this.orders.findCoupon(input.couponId) : Promise.resolve(null),
    ]);
    if (!customer) {
      throw businessError(NotFoundException, 'CUSTOMER_NOT_FOUND', 'El cliente no existe.');
    }
    if (products.length !== input.items.length) {
      throw businessError(
        NotFoundException,
        'PRODUCT_NOT_FOUND',
        'Uno o más productos no existen.',
      );
    }
    if (input.couponId && !coupon) {
      throw businessError(
        BadRequestException,
        'ORDER_COUPON_NOT_AVAILABLE',
        'El cupón seleccionado no existe.',
      );
    }
    if (coupon && !resolveCouponType(coupon.type)) {
      throw businessError(
        BadRequestException,
        'ORDER_COUPON_TYPE_INVALID',
        'El tipo del cupón seleccionado no está permitido.',
      );
    }
    if (coupon && (coupon.amount.lessThanOrEqualTo(0) || coupon.amount.greaterThan(100))) {
      throw businessError(
        BadRequestException,
        'ORDER_COUPON_AMOUNT_INVALID',
        'El porcentaje del cupón seleccionado no es válido.',
      );
    }

    const productsById = new Map(products.map((product) => [product.id, product]));
    const itemsByStore = new Map<Store, PreparedOrderItem[]>();
    for (const item of input.items) {
      const product = productsById.get(item.productId);
      if (!product) continue;
      const preparedItem = this.prepareItem(product, item, input.currency);
      const current = itemsByStore.get(product.store) ?? [];
      current.push(preparedItem);
      itemsByStore.set(product.store, current);
    }

    // El subtotal de la operación alimenta las reglas de envío (mínimos y umbrales) igual que antes.
    const subtotal = sum(
      [...itemsByStore.values()].flatMap((items) => items.map((item) => item.subtotal)),
    );
    const shippingTotal = this.shippingTotal(
      shippingMethod,
      input.currency,
      subtotal,
      input.customShippingTotal,
    );
    const shippingShares = splitShippingCents(
      toShippingCents(shippingTotal.toNumber()),
      itemsByStore.size,
    );

    const storeOrders: PreparedStoreOrder[] = [...itemsByStore.entries()].map(
      ([store, items], index) => {
        const storeSubtotal = sum(items.map((item) => item.subtotal));
        const couponEligibleSubtotal = sum(
          items
            .filter((item) => !item.unitPrice.lessThan(item.originalPrice))
            .map((item) => item.subtotal),
        );
        const discountTotal = coupon
          ? roundMoney(couponEligibleSubtotal.times(coupon.amount).dividedBy(100))
          : zero();
        const coupons: PreparedOrderCoupon[] = coupon
          ? [{ code: coupon.coupon, discountTotal }]
          : [];
        const shippingShare = decimal(shippingShares[index] ?? 0).dividedBy(100);
        return {
          store,
          items,
          coupons,
          subtotal: storeSubtotal,
          discountTotal,
          shippingTotal: shippingShare,
          total: storeSubtotal.minus(discountTotal).plus(shippingShare),
        };
      },
    );

    const discountTotal = sum(storeOrders.map((order) => order.discountTotal));

    return {
      customerId: input.customerId,
      currency: input.currency,
      paymentMethod: paymentMethod.payment_method,
      paymentMethodTitle: paymentMethod.payment_method_title,
      shippingMethod: shippingMethod.shipping_method,
      shippingMethodTitle: shippingMethod.shipping_method_title,
      // Sin nota se guarda `null` en lugar de cadena vacía: el panel distingue «sin nota» de «nota
      // en blanco» y la vista no dibuja el bloque si no hay texto.
      customerNote: input.customerNote?.trim() || null,
      couponId: coupon?.id ?? null,
      couponCode: coupon?.coupon ?? null,
      couponType: coupon?.type ?? null,
      couponAmount: coupon?.amount ?? null,
      subtotal,
      discountTotal,
      shippingTotal,
      total: subtotal.minus(discountTotal).plus(shippingTotal),
      // El pedido copia los datos del cliente y los envía a WooCommerce tal cual, así que los
      // nombres se guardan con la misma forma que en Clientes: inicial mayúscula, no lo que se
      // haya escrito en el formulario.
      billingFirstName: capitalizeCustomerName(input.billing.firstName),
      billingLastName: capitalizeCustomerName(input.billing.lastName),
      billingCompany: input.billing.company,
      billingAddress1: input.billing.address1,
      billingAddress2: input.billing.address2,
      billingCity: input.billing.city,
      billingState: input.billing.state,
      billingPostcode: input.billing.postcode,
      billingCountry: input.billing.country?.toUpperCase() ?? null,
      billingEmail: input.billing.email,
      billingPhone: input.billing.phone,
      shippingFirstName: capitalizeCustomerName(input.shipping.firstName),
      shippingLastName: capitalizeCustomerName(input.shipping.lastName),
      shippingCompany: input.shipping.company,
      shippingAddress1: input.shipping.address1,
      shippingAddress2: input.shipping.address2,
      shippingCity: input.shipping.city,
      shippingState: input.shipping.state,
      shippingPostcode: input.shipping.postcode,
      shippingCountry: input.shipping.country?.toUpperCase() ?? null,
      shippingPhone: input.shipping.phone,
      orders: storeOrders,
    };
  }

  private shippingTotal(
    method: NonNullable<ReturnType<typeof resolveShippingMethod>>,
    currency: OperationInput['currency'],
    subtotal: Prisma.Decimal,
    customShippingTotal: OperationInput['customShippingTotal'],
  ): Prisma.Decimal {
    if (method.shipping_method === 'custom') {
      if (customShippingTotal === null) {
        throw businessError(
          BadRequestException,
          'ORDER_CUSTOM_SHIPPING_REQUIRED',
          'Ingresa el valor del envío personalizado.',
        );
      }
      return decimal(customShippingTotal);
    }

    const rule = method.rules[currency];
    if (!rule) {
      throw businessError(
        BadRequestException,
        'ORDER_SHIPPING_RULE_NOT_FOUND',
        'No existe una regla de envío para la moneda seleccionada.',
      );
    }
    if (method.shipping_method === 'free_shipping') {
      const minimum = 'minimum_order_total' in rule ? rule.minimum_order_total : undefined;
      if (typeof minimum !== 'number' || subtotal.lessThan(minimum)) {
        throw businessError(
          BadRequestException,
          'ORDER_FREE_SHIPPING_NOT_AVAILABLE',
          'El subtotal de la operación no alcanza el mínimo para envío gratis.',
        );
      }
      return decimal(rule.shipping_total);
    }
    const maximum = 'maximum_order_total' in rule ? rule.maximum_order_total : undefined;
    if (typeof maximum !== 'number' || !subtotal.lessThan(maximum)) {
      throw businessError(
        BadRequestException,
        'ORDER_FLAT_RATE_NOT_AVAILABLE',
        'El subtotal de la operación corresponde a envío gratis.',
      );
    }
    return decimal(rule.shipping_total);
  }

  private prepareItem(
    product: Product,
    input: OperationInput['items'][number],
    currency: OperationInput['currency'],
  ): PreparedOrderItem {
    // El precio sale del campo que corresponde a la moneda. `wooPriceMxn` y `wooPriceEur` son
    // opcionales en el inventario, así que un producto sin precio en esa moneda no se puede vender.
    const originalPrice = product[orderCurrency(currency)?.priceField ?? 'wooPriceCop'];
    if (originalPrice === null) {
      throw businessError(
        BadRequestException,
        'ORDER_ITEM_PRICE_NOT_AVAILABLE',
        `${product.productName} no tiene precio en ${currency}.`,
      );
    }
    const unitPrice = input.unitPrice === undefined ? originalPrice : decimal(input.unitPrice);
    if (unitPrice.greaterThan(originalPrice)) {
      throw businessError(
        BadRequestException,
        'ORDER_ITEM_PRICE_EXCEEDS_ORIGINAL',
        `El precio de ${product.productName} no puede superar su valor original de ${money(originalPrice)}.`,
      );
    }
    const subtotal = unitPrice.times(input.quantity);
    const discountTotal = zero();
    return {
      productId: product.id,
      skuSnapshot: product.sku,
      nameSnapshot: product.productName,
      storeSnapshot: product.store,
      quantity: input.quantity,
      originalPrice,
      unitPrice,
      priceModified: !unitPrice.equals(originalPrice),
      subtotal,
      discountTotal,
      total: subtotal.minus(discountTotal),
    };
  }
}
