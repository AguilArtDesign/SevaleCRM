import { Injectable } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayInit,
} from '@nestjs/websockets';
import {
  permissions,
  rolePermissions,
  roles,
  type Permission,
  type Role,
} from '@sevale/permissions';
import type { IncomingHttpHeaders } from 'node:http';
import type { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service.js';
import { getFrontendOrigin } from '../config/environment.js';
import { PrismaService } from '../database/prisma.service.js';
import type { SyncStatus } from '../generated/prisma/client.js';

export type RealtimeChange<T> = { previous: T; current: T } | null;

export type ProductUpdateChanges = {
  // Las monedas pueden pasar de «sin dato» a un precio: el nulo es un valor legítimo aquí.
  priceCop: RealtimeChange<number | null>;
  priceUsd: RealtimeChange<number | null>;
  priceMxn: RealtimeChange<number | null>;
  priceEur: RealtimeChange<number | null>;
  stock: RealtimeChange<number>;
  syncStatus: RealtimeChange<SyncStatus>;
};

type ProductEventBase = {
  productId: number;
  sku: string;
  occurredAt: string;
};

type CustomerEventBase = {
  customerId: number;
  displayName: string;
  occurredAt: string;
};

type OrderEventBase = {
  operationId: number;
  operationCode: string;
  source: string;
  status: string;
  occurredAt: string;
};

type AgreementEventBase = {
  agreementId: number;
  companyName: string;
  occurredAt: string;
};

type ProspectEventBase = {
  prospectId: number;
  displayName: string;
  status: string;
  occurredAt: string;
};

const permissionRoom = (permission: Permission) => `permission:${permission}`;
const userRoom = (userId: string) => `user:${userId}`;

type SocketAuth = { userId: string; permissions: Permission[] };

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && roles.some((role) => role === value);
}

@Injectable()
@WebSocketGateway({
  cors: {
    origin: (origin, callback) => callback(null, !origin || origin === getFrontendOrigin()),
    credentials: true,
  },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  private server!: Server;
  private readonly socketAuth = new WeakMap<Socket, SocketAuth>();

  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  afterInit(server: Server) {
    server.use((socket, next) => {
      void this.authenticate(socket.handshake.headers).then(
        (auth) => {
          this.socketAuth.set(socket, auth);
          next();
        },
        () => next(new Error('UNAUTHORIZED')),
      );
    });
  }

  handleConnection(socket: Socket) {
    const auth = this.socketAuth.get(socket);
    if (!auth) return;
    // La sala propia permite entregar avisos dirigidos (menciones) sin difundirlos a los demás.
    void socket.join(userRoom(auth.userId));
    for (const permission of auth.permissions) void socket.join(permissionRoom(permission));
  }

  private async authenticate(headers: IncomingHttpHeaders): Promise<SocketAuth> {
    const session = await this.authService.getSession(headers);
    if (!session) throw new Error('UNAUTHORIZED');
    const user = await this.prisma.user.findUnique({
      where: { id: session.user.id },
      select: { active: true },
    });
    if (!user?.active || !isRole(session.user.role)) throw new Error('UNAUTHORIZED');
    return {
      userId: session.user.id,
      permissions: [...rolePermissions[session.user.role]] as Permission[],
    };
  }

  emitProductCreated(product: { id: number; sku: string }) {
    this.server.emit('product.created', this.productEvent(product));
  }

  emitProductUpdated(product: { id: number; sku: string }, changes: ProductUpdateChanges) {
    const base = this.productEvent(product);
    this.server.emit('product.updated', {
      ...base,
      changedFields: Object.entries(changes)
        .filter(([, change]) => change !== null)
        .map(([field]) => field),
    });
    if (changes.stock) {
      this.server.emit('product.stock.updated', { ...base, change: changes.stock });
    }
    if (changes.priceCop || changes.priceUsd || changes.priceMxn || changes.priceEur) {
      this.server.emit('product.price.updated', {
        ...base,
        priceCop: changes.priceCop,
        priceUsd: changes.priceUsd,
        priceMxn: changes.priceMxn,
        priceEur: changes.priceEur,
      });
    }
    if (changes.syncStatus) {
      this.server.emit('product.sync.status_changed', {
        ...base,
        change: changes.syncStatus,
      });
    }
  }

  emitProductDeleted(product: { id: number; sku: string }) {
    this.server.emit('product.deleted', this.productEvent(product));
  }

  emitProductsUpdated(count: number) {
    this.server.emit('products.updated', {
      count,
      occurredAt: new Date().toISOString(),
    });
  }

  emitCustomerCreated(customer: { id: number; displayName: string }) {
    this.customerAudience().emit('customer.created', this.customerEvent(customer));
  }

  emitCustomerUpdated(customer: { id: number; displayName: string }) {
    this.customerAudience().emit('customer.updated', this.customerEvent(customer));
  }

  emitCustomerDeleted(customer: { id: number; displayName: string }) {
    this.customerAudience().emit('customer.deleted', this.customerEvent(customer));
  }

  emitCustomerIntegrationUpdated(
    customer: { id: number; displayName: string },
    integration: { provider: string; status: string },
  ) {
    this.customerAudience().emit('customer.integration.updated', {
      ...this.customerEvent(customer),
      provider: integration.provider,
      status: integration.status,
    });
  }

  emitOrderOperationCreated(operation: {
    id: number;
    operationCode: string;
    source: string;
    status: string;
  }) {
    this.orderAudience().emit('order.operation.created', this.orderEvent(operation));
  }

  emitOrderOperationUpdated(operation: {
    id: number;
    operationCode: string;
    source: string;
    status: string;
  }) {
    this.orderAudience().emit('order.operation.updated', this.orderEvent(operation));
  }

  emitOrderSyncUpdated(
    operation: { id: number; operationCode: string; source: string; status: string },
    stores: Array<{ store: string; syncStatus: string }>,
  ) {
    this.orderAudience().emit('order.sync.updated', {
      ...this.orderEvent(operation),
      stores,
    });
  }

  emitOrderShipmentUpdated(
    operation: { id: number; operationCode: string; source: string; status: string },
    shipment: { status: string | null; trackingNumber: string | null },
  ) {
    this.orderAudience().emit('order.shipment.updated', {
      ...this.orderEvent(operation),
      shipment,
    });
  }

  emitOrderSiigoQuotationUpdated(
    operation: { id: number; operationCode: string; source: string; status: string },
    quotation: { status: string | null; externalId: string | null },
  ) {
    this.orderAudience().emit('order.siigo-quotation.updated', {
      ...this.orderEvent(operation),
      quotation,
    });
  }

  emitNotificationCreated(notification: {
    id: number;
    type: string;
    title: string;
    message: string;
    productId: number | null;
    customerId: number | null;
    orderOperationId: number | null;
    requiredPermission: string | null;
    targetUserId?: string | null;
    createdAt: Date;
  }) {
    // Una mención va solo a la sala de la persona destinataria; el resto de avisos conserva la
    // audiencia por permiso (o general).
    const audience = notification.targetUserId
      ? this.server.to(userRoom(notification.targetUserId))
      : (() => {
          const permission = permissions.find(
            (candidate) => candidate === notification.requiredPermission,
          );
          return permission ? this.server.to(permissionRoom(permission)) : this.server;
        })();
    audience.emit('notification.created', {
      notificationId: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      productId: notification.productId,
      customerId: notification.customerId,
      orderOperationId: notification.orderOperationId,
      occurredAt: notification.createdAt.toISOString(),
    });
  }

  emitAgreementCreated(agreement: { id: number; companyName: string }) {
    this.agreementAudience().emit('agreement.created', this.agreementEvent(agreement));
  }

  emitAgreementUpdated(agreement: { id: number; companyName: string }) {
    this.agreementAudience().emit('agreement.updated', this.agreementEvent(agreement));
  }

  emitAgreementCommentAdded(
    agreement: { id: number; companyName: string },
    comment: { id: number; comment: string },
  ) {
    this.agreementAudience().emit('agreement.comment.added', {
      ...this.agreementEvent(agreement),
      commentId: comment.id,
      preview: comment.comment.slice(0, 120),
    });
  }

  emitAgreementCommentDeleted(
    agreement: { id: number; companyName: string },
    comment: { id: number },
  ) {
    this.agreementAudience().emit('agreement.comment.deleted', {
      ...this.agreementEvent(agreement),
      commentId: comment.id,
    });
  }

  emitAgreementCommentsCleared(agreement: { id: number; companyName: string }, removed: number) {
    this.agreementAudience().emit('agreement.comments.cleared', {
      ...this.agreementEvent(agreement),
      removed,
    });
  }

  emitAgreementTaskUpdated(
    agreement: { id: number; companyName: string },
    task: { id: number; title: string; status: string },
  ) {
    this.agreementAudience().emit('agreement.task.updated', {
      ...this.agreementEvent(agreement),
      taskId: task.id,
      title: task.title,
      status: task.status,
    });
  }

  emitAgreementTaskDeleted(
    agreement: { id: number; companyName: string },
    task: { id: number; title: string },
  ) {
    this.agreementAudience().emit('agreement.task.deleted', {
      ...this.agreementEvent(agreement),
      taskId: task.id,
      title: task.title,
    });
  }

  emitProspectCreated(prospect: { id: number; displayName: string; status: string }) {
    this.prospectAudience().emit('prospect.created', this.prospectEvent(prospect));
  }

  emitProspectUpdated(prospect: { id: number; displayName: string; status: string }) {
    this.prospectAudience().emit('prospect.updated', this.prospectEvent(prospect));
  }

  emitProspectDeleted(prospect: { id: number; displayName: string; status: string }) {
    this.prospectAudience().emit('prospect.deleted', this.prospectEvent(prospect));
  }

  emitProspectConverted(prospect: { id: number; displayName: string; status: string }) {
    this.prospectAudience().emit('prospect.converted', this.prospectEvent(prospect));
  }

  private prospectEvent(prospect: {
    id: number;
    displayName: string;
    status: string;
  }): ProspectEventBase {
    return {
      prospectId: prospect.id,
      displayName: prospect.displayName,
      status: prospect.status,
      occurredAt: new Date().toISOString(),
    };
  }

  private productEvent(product: { id: number; sku: string }): ProductEventBase {
    return { productId: product.id, sku: product.sku, occurredAt: new Date().toISOString() };
  }
  private agreementEvent(agreement: { id: number; companyName: string }): AgreementEventBase {
    return {
      agreementId: agreement.id,
      companyName: agreement.companyName,
      occurredAt: new Date().toISOString(),
    };
  }

  private customerEvent(customer: { id: number; displayName: string }): CustomerEventBase {
    return {
      customerId: customer.id,
      displayName: customer.displayName,
      occurredAt: new Date().toISOString(),
    };
  }

  private orderEvent(operation: {
    id: number;
    operationCode: string;
    source: string;
    status: string;
  }): OrderEventBase {
    return {
      operationId: operation.id,
      operationCode: operation.operationCode,
      source: operation.source,
      status: operation.status,
      occurredAt: new Date().toISOString(),
    };
  }

  private customerAudience() {
    return this.server.to(permissionRoom('customers.read'));
  }

  private orderAudience() {
    return this.server.to(permissionRoom('orders.read'));
  }

  private agreementAudience() {
    return this.server.to(permissionRoom('agreements.read'));
  }

  private prospectAudience() {
    return this.server.to(permissionRoom('prospects.read'));
  }
}
