import { Injectable, NotFoundException } from '@nestjs/common';
import { rolePermissions, roles, type Permission } from '@sevale/permissions';
import type { NotificationListQuery } from '@sevale/validation';
import type { Product } from '../generated/prisma/client.js';
import { RealtimeGateway, type ProductUpdateChanges } from '../realtime/realtime.gateway.js';
import { NotificationsRepository } from './notifications.repository.js';

function permissionsFor(role: unknown): readonly Permission[] {
  const validRole = roles.find((candidate) => candidate === role);
  return validRole ? rolePermissions[validRole] : [];
}

type NotificationActor = { id: string; name: string; email: string };

/**
 * Quién hizo la acción del aviso. Un aviso de pedido lo firma quien creó el pedido —nadie, cuando lo
 * trajo la tienda— y uno de cliente, quien creó la ficha. Mostrar en su lugar al cliente del pedido
 * pintaba el avatar con el color de otra persona.
 */
function notificationActor(notification: {
  actorUser: NotificationActor | null;
  orderOperationId: number | null;
  customer: { createdBy: NotificationActor | null } | null;
  orderOperation: { createdBy: NotificationActor | null } | null;
}): NotificationActor | null {
  // Una mención la firma quien escribió el comentario, no el autor del pedido.
  if (notification.actorUser) return notification.actorUser;
  return notification.orderOperationId
    ? (notification.orderOperation?.createdBy ?? null)
    : (notification.customer?.createdBy ?? null);
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly repository: NotificationsRepository,
    private readonly realtime: RealtimeGateway,
  ) {}

  async list(userId: string, role: unknown, query: NotificationListQuery) {
    const [notifications, total, unreadCount] = await this.repository.list(
      userId,
      query,
      permissionsFor(role),
    );
    return {
      data: notifications.map((notification) => ({
        id: notification.id,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        productId: notification.productId,
        product: notification.product,
        customerId: notification.customerId,
        customer: notification.customer,
        orderOperationId: notification.orderOperationId,
        orderOperation: notification.orderOperation,
        /** Quién hizo la acción que cuenta el aviso; nulo cuando la hizo la tienda. */
        actor: notificationActor(notification),
        createdAt: notification.createdAt,
        readAt: notification.reads[0]?.readAt ?? null,
      })),
      unreadCount,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  async markRead(notificationId: number, userId: string, role: unknown) {
    if (!(await this.repository.findById(notificationId, userId, permissionsFor(role)))) {
      throw new NotFoundException({
        success: false,
        error: { code: 'NOTIFICATION_NOT_FOUND', message: 'La notificación no existe.' },
      });
    }
    const read = await this.repository.markRead(notificationId, userId);
    return { success: true, notificationId, readAt: read.readAt };
  }

  async markAllRead(userId: string, role: unknown) {
    const updated = await this.repository.markAllRead(userId, permissionsFor(role));
    return { success: true, updated };
  }

  /**
   * Solo la actualización que llega desde n8n avisa: es el único canal que confirma stock y precios
   * contra Siigo y la tienda. Vincular o refrescar el enlace a mano queda en el propio producto y no
   * llena la campana.
   */
  createSiigoProductUpdate(product: Product, changes: ProductUpdateChanges, syncConfirmed = false) {
    if (
      !changes.stock &&
      !changes.priceCop &&
      !changes.priceUsd &&
      !changes.priceMxn &&
      !changes.priceEur &&
      !syncConfirmed
    ) {
      return null;
    }

    return this.create({
      type: 'SIIGO_PRODUCT_UPDATED',
      title: 'Producto actualizado',
      message: product.productName,
      productId: product.id,
    });
  }

  /**
   * Un cliente nuevo. Solo se avisa el alta: la sincronización con las tiendas y con Siigo ya queda
   * en la actividad de la ficha, que es donde se consulta.
   */
  async createCustomerCreated(
    customer: { id: number; displayName: string },
    actorUserId: string | null,
  ) {
    return this.create({
      type: 'CUSTOMER_CREATED',
      title: 'Nuevo Cliente',
      message: `${await this.actorName(actorUserId)} ha creado un nuevo cliente ➝ ${customer.displayName}`,
      customerId: customer.id,
      requiredPermission: 'customers.read',
    });
  }

  /**
   * Un pedido nuevo, y nada más: completar, sincronizar o cotizar no avisa aquí. Esos movimientos
   * viven en la actividad del pedido, donde están todos juntos y con su autor.
   */
  async createOrderOperation(
    operation: { id: number; operationCode: string },
    source: 'CRM' | 'WOOCOMMERCE',
    actorUserId: string | null,
  ) {
    return this.create({
      type: 'ORDER_OPERATION_CREATED',
      title: 'Nuevo Pedido',
      // Un pedido de la tienda no lo creó nadie del CRM: lo trajo WooCommerce, y decirlo así evita
      // atribuírselo a quien lo está viendo.
      message:
        source === 'WOOCOMMERCE'
          ? `WooCommerce ha enviado un nuevo pedido ${operation.operationCode}`
          : `${await this.actorName(actorUserId)} ha creado un nuevo pedido ${operation.operationCode}`,
      orderOperationId: operation.id,
      requiredPermission: 'orders.read',
    });
  }

  /**
   * Aviso dirigido a una persona mencionada en un comentario. No lleva `requiredPermission`: solo
   * el destinatario lo ve, aunque su rol no tenga acceso general al área.
   */
  async createOrderCommentMention(input: {
    operation: {
      id: number;
      operationCode: string;
      siigoQuotation: { name: string | null } | null;
    };
    actorUserId: string;
    targetUserIds: string[];
  }) {
    if (input.targetUserIds.length === 0) return [];
    const actor = await this.actorName(input.actorUserId);
    const reference = input.operation.siigoQuotation?.name
      ? `la Cotización ${input.operation.siigoQuotation.name}`
      : `la operación ${input.operation.operationCode}`;

    return Promise.all(
      input.targetUserIds.map((targetUserId) =>
        this.create({
          type: 'ORDER_COMMENT_MENTION',
          title: 'Te mencionaron en un comentario',
          message: `${actor} te ha dejado un comentario en ${reference}`,
          orderOperationId: input.operation.id,
          targetUserId,
          actorUserId: input.actorUserId,
        }),
      ),
    );
  }

  /** Quién hizo la acción. Sin usuario —lo hizo una integración— el aviso lo atribuye al sistema. */
  private async actorName(userId: string | null): Promise<string> {
    if (!userId) return 'Sistema';
    const user = await this.repository.userName(userId);
    return user?.name ?? 'Sistema';
  }

  private async create(data: {
    type: string;
    title: string;
    message: string;
    productId?: number;
    customerId?: number;
    orderOperationId?: number;
    requiredPermission?: string;
    targetUserId?: string;
    actorUserId?: string;
  }) {
    const notification = await this.repository.create(data);
    this.realtime.emitNotificationCreated(notification);
    return notification;
  }
}
