import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { hashPassword } from 'better-auth/crypto';
import { io, type Socket } from 'socket.io-client';
import { AppModule } from '../apps/api/src/app.module.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { Role } from '../apps/api/src/generated/prisma/client.js';
import { RealtimeGateway } from '../apps/api/src/realtime/realtime.gateway.js';

process.env.BETTER_AUTH_SECRET ||= 'local-realtime-smoke-secret-at-least-32-characters';

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
  logger: false,
});
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');

const prisma = app.get(PrismaService);
const realtime = app.get(RealtimeGateway);
const baseUrl = await app.getUrl();
const origin = process.env.FRONTEND_URL || 'http://localhost:5173';
const password = `S-${randomUUID()}-9a!`;
const users = [
  {
    id: randomUUID(),
    email: `realtime-active-${randomUUID()}@example.invalid`,
    name: 'Realtime Active',
  },
  {
    id: randomUUID(),
    email: `realtime-inactive-${randomUUID()}@example.invalid`,
    name: 'Realtime Inactive',
  },
  {
    id: randomUUID(),
    email: `realtime-other-${randomUUID()}@example.invalid`,
    name: 'Realtime Other',
  },
] as const;
const sockets: Socket[] = [];

function socketClient(cookie?: string) {
  const socket = io(baseUrl, {
    autoConnect: false,
    reconnection: false,
    timeout: 2_000,
    transports: ['websocket'],
    extraHeaders: {
      origin,
      ...(cookie ? { cookie } : {}),
    },
  });
  sockets.push(socket);
  return socket;
}

function waitFor<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`No se recibió ${event}.`)), 3_000);
    socket.once(event, (payload: T) => {
      clearTimeout(timeout);
      resolve(payload);
    });
  });
}

function expectRejected(socket: Socket, context: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`${context}: la conexión no respondió.`)),
      3_000,
    );
    socket.once('connect', () => {
      clearTimeout(timeout);
      reject(new Error(`${context}: la conexión fue aceptada.`));
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timeout);
      if (error.message !== 'UNAUTHORIZED') {
        reject(new Error(`${context}: se expuso un error inesperado.`));
        return;
      }
      resolve();
    });
    socket.connect();
  });
}

function expectConnected(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('La conexión autenticada expiró.')), 3_000);
    socket.once('connect', () => {
      clearTimeout(timeout);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    socket.connect();
  });
}

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      'x-captcha-response': 'XXXX.DUMMY.TOKEN.XXXX',
    },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 200) throw new Error(`No se pudo iniciar sesión: ${response.status}.`);
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  if (!cookie) throw new Error('Better Auth no creó la cookie de sesión.');
  return cookie;
}

try {
  const passwordHash = await hashPassword(password);
  for (const user of users) {
    await prisma.user.create({
      data: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: true,
        role: Role.ADMIN,
        active: true,
        accounts: {
          create: {
            id: randomUUID(),
            accountId: user.id,
            providerId: 'credential',
            issuer: 'local:credential',
            password: passwordHash,
          },
        },
      },
    });
  }

  const activeCookie = await login(users[0].email);
  const inactiveCookie = await login(users[1].email);
  const otherCookie = await login(users[2].email);
  await prisma.user.update({ where: { id: users[1].id }, data: { active: false } });

  await expectRejected(socketClient(), 'Socket anónimo');
  await expectRejected(socketClient(inactiveCookie), 'Socket de cuenta inactiva');

  const socket = socketClient(activeCookie);
  await expectConnected(socket);
  const otherSocket = socketClient(otherCookie);
  await expectConnected(otherSocket);

  const createdPromise = waitFor<{ productId: number; sku: string }>(socket, 'product.created');
  realtime.emitProductCreated({ id: 501, sku: 'SOCKET-501' });
  const created = await createdPromise;
  if (created.productId !== 501 || created.sku !== 'SOCKET-501') {
    throw new Error('product.created no devolvió el payload normalizado esperado.');
  }

  const updatedPromise = waitFor<{ changedFields: string[] }>(socket, 'product.updated');
  const stockPromise = waitFor<{ change: { previous: number; current: number } }>(
    socket,
    'product.stock.updated',
  );
  const pricePromise = waitFor<{
    priceCop: { previous: number | null; current: number | null } | null;
    priceMxn: { previous: number | null; current: number | null } | null;
    priceEur: { previous: number | null; current: number | null } | null;
  }>(socket, 'product.price.updated');
  const statusPromise = waitFor<{ change: { previous: string; current: string } }>(
    socket,
    'product.sync.status_changed',
  );
  realtime.emitProductUpdated(
    { id: 501, sku: 'SOCKET-501' },
    {
      priceCop: { previous: 90_000, current: 95_000 },
      priceUsd: null,
      priceMxn: { previous: null, current: 847 },
      priceEur: { previous: 40, current: 45 },
      stock: { previous: 10, current: 7 },
      syncStatus: { previous: 'SYNCED', current: 'OUT_OF_SYNC' },
    },
  );
  const [updated, stock, price, status] = await Promise.all([
    updatedPromise,
    stockPromise,
    pricePromise,
    statusPromise,
  ]);
  if (
    updated.changedFields.join(',') !== 'priceCop,priceMxn,priceEur,stock,syncStatus' ||
    stock.change.previous !== 10 ||
    stock.change.current !== 7 ||
    price.priceCop?.current !== 95_000 ||
    price.priceMxn?.current !== 847 ||
    price.priceEur?.current !== 45 ||
    status.change.current !== 'OUT_OF_SYNC'
  ) {
    throw new Error('Los eventos de actualización no devolvieron los cambios esperados.');
  }

  const productsUpdatedPromise = waitFor<{ count: number; occurredAt: string }>(
    socket,
    'products.updated',
  );
  realtime.emitProductsUpdated(100);
  const productsUpdated = await productsUpdatedPromise;
  if (productsUpdated.count !== 100 || !productsUpdated.occurredAt) {
    throw new Error('products.updated no devolvió el resumen masivo esperado.');
  }

  const customerCreatedPromise = waitFor<{ customerId: number; displayName: string }>(
    socket,
    'customer.created',
  );
  realtime.emitCustomerCreated({ id: 701, displayName: 'Cliente Socket' });
  const customerCreated = await customerCreatedPromise;
  if (customerCreated.customerId !== 701 || customerCreated.displayName !== 'Cliente Socket') {
    throw new Error('customer.created no devolvió el payload normalizado esperado.');
  }

  const customerDeletedPromise = waitFor<{ customerId: number; displayName: string }>(
    socket,
    'customer.deleted',
  );
  realtime.emitCustomerDeleted({ id: 701, displayName: 'Cliente Socket' });
  const customerDeleted = await customerDeletedPromise;
  if (customerDeleted.customerId !== 701 || customerDeleted.displayName !== 'Cliente Socket') {
    throw new Error('customer.deleted no devolvió el payload normalizado esperado.');
  }

  const integrationPromise = waitFor<{ provider: string; status: string }>(
    socket,
    'customer.integration.updated',
  );
  realtime.emitCustomerIntegrationUpdated(
    { id: 701, displayName: 'Cliente Socket' },
    { provider: 'PALI', status: 'ERROR' },
  );
  const integration = await integrationPromise;
  if (integration.provider !== 'PALI' || integration.status !== 'ERROR') {
    throw new Error('customer.integration.updated no devolvió el estado esperado.');
  }

  const orderOperation = {
    id: 901,
    operationCode: 'OP-SOCKET-901',
    source: 'CRM',
    status: 'PENDING',
  };
  const orderCreatedPromise = waitFor<{ operationId: number; operationCode: string }>(
    socket,
    'order.operation.created',
  );
  realtime.emitOrderOperationCreated(orderOperation);
  const orderCreated = await orderCreatedPromise;
  if (orderCreated.operationId !== 901 || orderCreated.operationCode !== 'OP-SOCKET-901') {
    throw new Error('order.operation.created no devolvió la operación esperada.');
  }

  const orderUpdatedPromise = waitFor<{ status: string }>(socket, 'order.operation.updated');
  realtime.emitOrderOperationUpdated({ ...orderOperation, status: 'COMPLETED' });
  if ((await orderUpdatedPromise).status !== 'COMPLETED') {
    throw new Error('order.operation.updated no devolvió el estado esperado.');
  }

  const orderSyncPromise = waitFor<{ stores: Array<{ store: string; syncStatus: string }> }>(
    socket,
    'order.sync.updated',
  );
  realtime.emitOrderSyncUpdated(orderOperation, [
    { store: 'SERATUS', syncStatus: 'SYNCED' },
    { store: 'PALI', syncStatus: 'ERROR' },
  ]);
  const orderSync = await orderSyncPromise;
  if (
    orderSync.stores.length !== 2 ||
    orderSync.stores.find(({ store }) => store === 'PALI')?.syncStatus !== 'ERROR'
  ) {
    throw new Error('order.sync.updated no devolvió los estados por tienda esperados.');
  }

  const shipmentPromise = waitFor<{ shipment: { trackingNumber: string | null } }>(
    socket,
    'order.shipment.updated',
  );
  realtime.emitOrderShipmentUpdated(orderOperation, {
    status: 'IN_TRANSIT',
    trackingNumber: 'TRACK-SOCKET-901',
  });
  if ((await shipmentPromise).shipment.trackingNumber !== 'TRACK-SOCKET-901') {
    throw new Error('order.shipment.updated no devolvió el envío esperado.');
  }

  const quotationPromise = waitFor<{ quotation: { externalId: string | null } }>(
    socket,
    'order.siigo-quotation.updated',
  );
  realtime.emitOrderSiigoQuotationUpdated(orderOperation, {
    status: 'SYNCED',
    externalId: 'SIIGO-SOCKET-901',
  });
  if ((await quotationPromise).quotation.externalId !== 'SIIGO-SOCKET-901') {
    throw new Error('order.siigo-quotation.updated no devolvió la cotización esperada.');
  }

  const notificationPromise = waitFor<{
    notificationId: number;
    productId: number | null;
    orderOperationId: number | null;
  }>(socket, 'notification.created');
  realtime.emitNotificationCreated({
    id: 801,
    type: 'TEST_NOTIFICATION',
    title: 'Notificación de prueba',
    message: 'Contenido normalizado',
    productId: 501,
    customerId: null,
    orderOperationId: 901,
    requiredPermission: null,
    createdAt: new Date(),
  });
  const notification = await notificationPromise;
  if (
    notification.notificationId !== 801 ||
    notification.productId !== 501 ||
    notification.orderOperationId !== 901
  ) {
    throw new Error('notification.created no devolvió el payload esperado.');
  }

  // Un aviso dirigido (una mención) solo debe llegar a la sala de su destinatario.
  const otherNotificationIds: number[] = [];
  otherSocket.on('notification.created', (payload: { notificationId: number }) => {
    otherNotificationIds.push(payload.notificationId);
  });
  const targetedPromise = waitFor<{ notificationId: number }>(socket, 'notification.created');
  realtime.emitNotificationCreated({
    id: 802,
    type: 'TEST_NOTIFICATION',
    title: 'Aviso dirigido',
    message: 'Solo para la persona mencionada',
    productId: null,
    customerId: null,
    orderOperationId: null,
    requiredPermission: null,
    targetUserId: users[0].id,
    createdAt: new Date(),
  });
  const targeted = await targetedPromise;
  // Margen para que un eventual aviso filtrado llegue al otro socket antes de comprobarlo.
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (targeted.notificationId !== 802 || otherNotificationIds.includes(802)) {
    throw new Error(
      `El aviso dirigido no llegó solo a su destinatario (recibido=${targeted.notificationId}, otros=${otherNotificationIds.join(',')}).`,
    );
  }

  process.stdout.write(
    'Realtime smoke: authentication, permission rooms and inventory, customer, order and notification events passed.\n',
  );
} finally {
  for (const socket of sockets) socket.disconnect();
  await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  await app.close();
}
