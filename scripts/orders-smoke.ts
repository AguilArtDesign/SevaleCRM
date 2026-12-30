import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { hashPassword } from 'better-auth/crypto';
import { AppModule } from '../apps/api/src/app.module.js';
import {
  buildLocalDispatchEmail,
  buildShipmentEmail,
} from '../apps/api/src/auth/shipment-email.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { Role, Store } from '../apps/api/src/generated/prisma/client.js';
import { OrdersRepository } from '../apps/api/src/orders/orders.repository.js';

process.env.BETTER_AUTH_SECRET ||= 'local-orders-smoke-secret-at-least-32-characters';

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
  logger: false,
});
app.setGlobalPrefix('api');
const origin = process.env.FRONTEND_URL || 'http://localhost:5173';
app.enableCors({ origin, credentials: true });
await app.listen(0, '127.0.0.1');

const prisma = app.get(PrismaService);
const ordersRepository = app.get(OrdersRepository);
const baseUrl = await app.getUrl();
const runId = randomUUID();
const password = `O-${randomUUID()}-9a!`;
const userIds: string[] = [];
const operationIds: number[] = [];
let customerId: number | null = null;
let couponId: number | null = null;
const productIds: number[] = [];

function expectStatus(response: Response, status: number, context: string) {
  if (response.status !== status) {
    throw new Error(`${context}: se esperaba ${status} y se recibió ${response.status}.`);
  }
}

function isDateText(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** Comprueba que las filas vengan de la fecha de creación más reciente a la más antigua. */
function orderedByCreation(rows: Array<{ wooCreatedAt: string | null }>): boolean {
  return rows.every((row, index) => {
    const previous = rows[index - 1];
    if (!previous) return true;
    if (!isDateText(previous.wooCreatedAt) || !isDateText(row.wooCreatedAt)) return false;
    return Date.parse(previous.wooCreatedAt as string) >= Date.parse(row.wooCreatedAt as string);
  });
}

async function createUser(role: Role) {
  const id = randomUUID();
  const email = `orders-${role.toLowerCase()}-${runId}@example.invalid`;
  userIds.push(id);
  await prisma.user.create({
    data: {
      id,
      name: `Orders Smoke ${role}`,
      email,
      emailVerified: true,
      role,
      active: true,
      accounts: {
        create: {
          id: randomUUID(),
          accountId: id,
          providerId: 'credential',
          issuer: 'local:credential',
          password: await hashPassword(password),
        },
      },
    },
  });
  const response = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      'x-captcha-response': 'XXXX.DUMMY.TOKEN.XXXX',
    },
    body: JSON.stringify({ email, password }),
  });
  expectStatus(response, 200, `Inicio de sesión ${role}`);
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  if (!cookie) throw new Error(`No se creó la sesión ${role}.`);
  return cookie;
}

function api(path: string, cookie?: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      origin,
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...init?.headers,
    },
  });
}

try {
  const [adminCookie, commercialCookie, logisticsCookie] = await Promise.all([
    createUser(Role.ADMIN),
    createUser(Role.COMMERCIAL),
    createUser(Role.LOGISTICS),
  ]);

  const customer = await prisma.customer.create({
    data: {
      personType: 'PERSON',
      firstName: 'Cliente',
      lastName: 'Pedidos API',
      displayName: `Cliente Pedidos API ${runId}`,
      documentType: '13',
      documentNumber: Date.now().toString(),
      email: `customer-${runId}@example.invalid`,
      fiscalResponsibilities: ['R-99-PN'],
    },
  });
  customerId = customer.id;

  const seratus = await prisma.product.create({
    data: {
      siigoId: `siigo-seratus-${runId}`,
      sku: `SERATUS-${runId}`,
      siigoPriceCop: 127000,
      siigoPriceUsd: 150,
      siigoStock: 10,
      store: Store.SERATUS,
      wooParentId: BigInt(8000),
      wooVariationId: BigInt(8001),
      wooSku: `SERATUS-${runId}`,
      wooPriceCop: 127000,
      wooPriceUsd: 150,
      wooPriceMxn: 1800,
      wooPriceEur: 120,
      wooStock: 10,
      syncStatus: 'SYNCED',
      productName: 'Producto Seratus Pedidos',
    },
  });
  productIds.push(seratus.id);
  const pali = await prisma.product.create({
    data: {
      siigoId: `siigo-pali-${runId}`,
      sku: `PALI-${runId}`,
      siigoPriceCop: 80000,
      siigoPriceUsd: 30,
      siigoStock: 8,
      store: Store.PALI,
      wooParentId: BigInt(8100),
      wooVariationId: BigInt(8101),
      wooSku: `PALI-${runId}`,
      wooPriceCop: 80000,
      wooPriceUsd: 30,
      wooStock: 8,
      syncStatus: 'SYNCED',
      productName: 'Producto Pali Pedidos',
    },
  });
  productIds.push(pali.id);

  const coupon = await prisma.coupon.create({
    data: {
      coupon: `orders-${runId}`,
      description: 'Cupón porcentual para pruebas de pedidos',
      type: 'percent',
      amount: 20,
    },
  });
  couponId = coupon.id;

  const address = {
    firstName: 'Cliente',
    lastName: 'Pedidos API',
    company: null,
    address1: 'CRA 1 # 2-3',
    address2: null,
    city: 'Medellín',
    state: 'CO-ANT',
    postcode: '050001',
    country: 'CO',
    phone: '+573001234567',
  };
  const basePayload = {
    customerId: customer.id,
    currency: 'COP',
    paymentMethod: 'avalpay',
    shippingMethod: 'free_shipping',
    customShippingTotal: null,
    couponId: coupon.id,
    billing: { ...address, email: customer.email },
    shipping: address,
    items: [
      {
        productId: seratus.id,
        quantity: 2,
        unitPrice: '120000',
      },
    ],
  };

  async function createOrderCase(
    label: string,
    overrides: Record<string, unknown>,
  ): Promise<{
    id: number;
    subtotal: string;
    discountTotal: string;
    shippingTotal: string;
    total: string;
    paymentMethod: string;
    paymentMethodTitle: string;
  }> {
    const response = await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ ...basePayload, couponId: null, ...overrides }),
    });
    if (response.status !== 201) {
      // Sin el cuerpo, un 400 en un caso nuevo obliga a reproducirlo a mano para saber qué campo
      // rechazó la API.
      throw new Error(
        `${label}: se esperaba 201 y se recibió ${response.status}: ${await response.text()}`,
      );
    }
    const result = (await response.json()) as {
      id: number;
      subtotal: string;
      discountTotal: string;
      shippingTotal: string;
      total: string;
      paymentMethod: string;
      paymentMethodTitle: string;
    };
    operationIds.push(result.id);
    return result;
  }

  expectStatus(
    await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ ...basePayload, customerId: 2_147_483_647 }),
    }),
    404,
    'Cliente inexistente',
  );
  expectStatus(
    await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({
        ...basePayload,
        items: [{ productId: 2_147_483_647, quantity: 1 }],
      }),
    }),
    404,
    'Producto inexistente',
  );

  expectStatus(await api('/api/orders'), 401, 'Listado anónimo');
  expectStatus(await api('/api/orders', logisticsCookie), 200, 'Listado logística');
  expectStatus(
    await api('/api/orders', logisticsCookie, {
      method: 'POST',
      body: JSON.stringify(basePayload),
    }),
    403,
    'Creación logística',
  );

  const createResponse = await api('/api/orders', commercialCookie, {
    method: 'POST',
    body: JSON.stringify(basePayload),
  });
  expectStatus(createResponse, 201, 'Creación comercial');
  const created = (await createResponse.json()) as {
    id: number;
    operationCode: string;
    source: string;
    status: string;
    subtotal: string;
    discountTotal: string;
    shippingTotal: string;
    total: string;
    paymentMethod: string;
    paymentMethodTitle: string;
    shippingMethod: string;
    shippingMethodTitle: string;
    couponId: number | null;
    couponCode: string | null;
    couponType: string | null;
    couponAmount: string | null;
    orders: Array<{
      store: string;
      discountTotal: string;
      shippingTotal: string;
      items: Array<{ priceModified: boolean }>;
    }>;
  };
  operationIds.push(created.id);
  if (
    !/^OP\d{12}[A-Z2-9]{4}$/.test(created.operationCode) ||
    created.source !== 'CRM' ||
    created.status !== 'PENDING' ||
    created.subtotal !== '240000.00' ||
    created.discountTotal !== '0.00' ||
    created.shippingTotal !== '0.00' ||
    created.total !== '240000.00' ||
    created.paymentMethod !== 'avalpay' ||
    created.paymentMethodTitle !== 'AvalPay' ||
    created.shippingMethod !== 'free_shipping' ||
    created.shippingMethodTitle !== 'Envío Gratis' ||
    created.couponId !== coupon.id ||
    created.couponCode !== coupon.coupon ||
    created.couponType !== 'percent' ||
    created.couponAmount !== '20.00' ||
    created.orders[0]?.store !== 'SERATUS' ||
    created.orders[0].discountTotal !== '0.00' ||
    created.orders[0].shippingTotal !== '0.00' ||
    created.orders[0].items[0]?.priceModified !== true
  ) {
    throw new Error('La creación no calculó o agrupó correctamente la operación local.');
  }

  // Un pedido avisa una sola vez, al crearse, y con el nombre de quien lo creó. Completarlo,
  // sincronizarlo o cotizarlo no vuelve a sonar: eso queda en la actividad del pedido.
  const createdNotification = await prisma.notification.findFirst({
    where: { orderOperationId: created.id },
    orderBy: { id: 'desc' },
  });
  if (
    createdNotification?.type !== 'ORDER_OPERATION_CREATED' ||
    createdNotification.title !== 'Nuevo Pedido' ||
    !/ ha creado un nuevo pedido $/.test(
      createdNotification.message.replace(created.operationCode, ''),
    ) ||
    !createdNotification.message.endsWith(created.operationCode)
  ) {
    throw new Error(`Notificación de pedido inesperada: ${createdNotification?.message}`);
  }

  await prisma.coupon.update({ where: { id: coupon.id }, data: { amount: 15 } });
  const historicalResponse = await api(`/api/orders/${created.id}`, commercialCookie);
  expectStatus(historicalResponse, 200, 'Snapshot histórico del cupón');
  const historical = (await historicalResponse.json()) as {
    couponAmount: string | null;
    discountTotal: string;
  };
  if (historical.couponAmount !== '20.00' || historical.discountTotal !== '0.00') {
    throw new Error('El cambio del catálogo alteró el snapshot histórico del pedido.');
  }
  await prisma.coupon.update({ where: { id: coupon.id }, data: { amount: 20 } });

  // El listado de cupones cuenta las operaciones del CRM que aplicaron el cupón.
  const usageResponse = await api(`/api/coupons?search=${runId}&page=1&pageSize=20`, adminCookie);
  expectStatus(usageResponse, 200, 'Uso del cupón');
  const usageList = (await usageResponse.json()) as {
    data: Array<{ id: number; usageCount: number }>;
  };
  const usedCoupon = usageList.data.find((row) => row.id === coupon.id);
  if (!usedCoupon || usedCoupon.usageCount < 1) {
    throw new Error('El uso del cupón no contó las operaciones del CRM que lo aplicaron.');
  }

  // Un cupón ya no se desactiva: o existe o no existe. Un identificador desconocido se rechaza.
  expectStatus(
    await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ ...basePayload, couponId: coupon.id + 1_000_000 }),
    }),
    400,
    'Cupón inexistente',
  );

  const usdResponse = await api('/api/orders', commercialCookie, {
    method: 'POST',
    body: JSON.stringify({
      ...basePayload,
      currency: 'USD',
      shippingMethod: 'custom',
      customShippingTotal: 1.006,
      couponId: null,
      items: [
        { productId: seratus.id, quantity: 2 },
        { productId: pali.id, quantity: 3, unitPrice: 12.346 },
      ],
    }),
  });
  expectStatus(usdResponse, 201, 'Creación USD con redondeo');
  const usd = (await usdResponse.json()) as {
    id: number;
    currency: string;
    subtotal: string;
    discountTotal: string;
    shippingTotal: string;
    total: string;
    orders: Array<{
      store: string;
      items: Array<{
        originalPrice: string | null;
        unitPrice: string;
        discountTotal: string;
        priceModified: boolean;
      }>;
    }>;
  };
  operationIds.push(usd.id);
  const usdSeratusItem = usd.orders.find(({ store }) => store === 'SERATUS')?.items[0];
  const usdPaliItem = usd.orders.find(({ store }) => store === 'PALI')?.items[0];
  if (
    usd.currency !== 'USD' ||
    usd.subtotal !== '337.05' ||
    usd.discountTotal !== '0.00' ||
    usd.shippingTotal !== '1.01' ||
    usd.total !== '338.06' ||
    usdSeratusItem?.originalPrice !== '150.00' ||
    usdSeratusItem.unitPrice !== '150.00' ||
    usdSeratusItem.priceModified ||
    usdPaliItem?.originalPrice !== '30.00' ||
    usdPaliItem.unitPrice !== '12.35' ||
    usdPaliItem.discountTotal !== '0.00' ||
    !usdPaliItem.priceModified
  ) {
    throw new Error('La operación USD no respetó precios, precisión o redondeo monetario.');
  }

  const copFlat = await createOrderCase('COP 99999 con precio fijo', {
    paymentMethod: 'cod',
    shippingMethod: 'flat_rate',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '99999' }],
  });
  if (
    copFlat.subtotal !== '99999.00' ||
    copFlat.shippingTotal !== '16000.00' ||
    copFlat.total !== '115999.00' ||
    copFlat.paymentMethod !== 'cod' ||
    copFlat.paymentMethodTitle !== 'Pago con Asesor Comercial'
  ) {
    throw new Error('La regla COP por debajo del umbral o el snapshot de pago son incorrectos.');
  }

  const copFree = await createOrderCase('COP 100000 con envío gratis', {
    paymentMethod: 'binance',
    shippingMethod: 'free_shipping',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '100000' }],
  });
  if (
    copFree.subtotal !== '100000.00' ||
    copFree.shippingTotal !== '0.00' ||
    copFree.paymentMethodTitle !== 'Binance Pay'
  ) {
    throw new Error('El umbral exacto COP no activó el envío gratis.');
  }

  const usdFlat = await createOrderCase('USD 49.99 con precio fijo', {
    currency: 'USD',
    paymentMethod: 'addi',
    shippingMethod: 'flat_rate',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '49.99' }],
  });
  if (
    usdFlat.subtotal !== '49.99' ||
    usdFlat.shippingTotal !== '20.00' ||
    usdFlat.paymentMethodTitle !== 'Addi'
  ) {
    throw new Error('La regla USD por debajo del umbral es incorrecta.');
  }

  const usdFree = await createOrderCase('USD 50 con envío gratis', {
    currency: 'USD',
    paymentMethod: 'sistecredito',
    shippingMethod: 'free_shipping',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '50' }],
  });
  if (
    usdFree.subtotal !== '50.00' ||
    usdFree.shippingTotal !== '0.00' ||
    usdFree.paymentMethodTitle !== 'SisteCredito'
  ) {
    throw new Error('El umbral exacto USD no activó el envío gratis.');
  }

  const mxnFlat = await createOrderCase('MXN 599.99 con precio fijo', {
    currency: 'MXN',
    paymentMethod: 'cod',
    shippingMethod: 'flat_rate',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '599.99' }],
  });
  if (mxnFlat.subtotal !== '599.99' || mxnFlat.shippingTotal !== '200.00') {
    throw new Error('La regla MXN por debajo del umbral es incorrecta.');
  }

  const mxnFree = await createOrderCase('MXN 600 con envío gratis', {
    currency: 'MXN',
    paymentMethod: 'cod',
    shippingMethod: 'free_shipping',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '600' }],
  });
  if (mxnFree.subtotal !== '600.00' || mxnFree.shippingTotal !== '0.00') {
    throw new Error('El umbral exacto MXN no activó el envío gratis.');
  }

  const eurFlat = await createOrderCase('EUR 49.99 con precio fijo', {
    currency: 'EUR',
    paymentMethod: 'cod',
    shippingMethod: 'flat_rate',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '49.99' }],
  });
  if (eurFlat.subtotal !== '49.99' || eurFlat.shippingTotal !== '20.00') {
    throw new Error('La regla EUR por debajo del umbral es incorrecta.');
  }

  const eurFree = await createOrderCase('EUR 50 con envío gratis', {
    currency: 'EUR',
    paymentMethod: 'cod',
    shippingMethod: 'free_shipping',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '50' }],
  });
  if (eurFree.subtotal !== '50.00' || eurFree.shippingTotal !== '0.00') {
    throw new Error('El umbral exacto EUR no activó el envío gratis.');
  }

  // El producto de Pali no tiene precio en pesos mexicanos: venderlo en MXN inventaría un importe.
  const missingPriceResponse = await api('/api/orders', commercialCookie, {
    method: 'POST',
    body: JSON.stringify({
      ...basePayload,
      couponId: null,
      currency: 'MXN',
      shippingMethod: 'flat_rate',
      items: [{ productId: pali.id, quantity: 1 }],
    }),
  });
  expectStatus(missingPriceResponse, 400, 'Moneda sin precio en el producto');
  const missingPrice = (await missingPriceResponse.json()) as { error?: { code?: string } };
  if (missingPrice.error?.code !== 'ORDER_ITEM_PRICE_NOT_AVAILABLE') {
    throw new Error('El producto sin precio en la moneda no se rechazó con su código.');
  }

  expectStatus(await api(`/api/orders/${created.id}`, commercialCookie), 200, 'Detalle comercial');
  const searchResponse = await api(
    `/api/orders?search=${encodeURIComponent(seratus.sku)}&store=SERATUS&status=PENDING&page=1&pageSize=20`,
    commercialCookie,
  );
  expectStatus(searchResponse, 200, 'Búsqueda por SKU y tienda');
  const search = (await searchResponse.json()) as { pagination: { total: number } };
  if (search.pagination.total !== 10) {
    throw new Error('El listado no encontró la operación por SKU y tienda.');
  }

  const copCustom = await createOrderCase('COP con envío personalizado', {
    paymentMethod: 'cod',
    shippingMethod: 'custom',
    customShippingTotal: '22000',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '100001' }],
  });
  if (
    copCustom.subtotal !== '100001.00' ||
    copCustom.shippingTotal !== '22000.00' ||
    copCustom.total !== '122001.00'
  ) {
    throw new Error('El envío personalizado COP no conservó el valor indicado.');
  }

  // La nota del pedido se guarda tal como se escribió y viaja en el detalle.
  const notedOrder = await createOrderCase('Pedido con nota del cliente', {
    paymentMethod: 'cod',
    shippingMethod: 'free_shipping',
    customerNote: '  Entregar en portería, llamar antes.\nSegundo piso.  ',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '100000' }],
  });
  const notedResponse = await api(`/api/orders/${notedOrder.id}`, commercialCookie);
  expectStatus(notedResponse, 200, 'Detalle del pedido con nota');
  const notedDetail = (await notedResponse.json()) as {
    customerNote: string | null;
    updatedBy: { name: string } | null;
    updatedByAt: string | null;
  };
  if (notedDetail.customerNote !== 'Entregar en portería, llamar antes.\nSegundo piso.') {
    throw new Error('La nota del pedido no se guardó recortando solo los extremos.');
  }
  // Recién creado, nadie la ha modificado: el detalle no debe inventar un autor.
  if (notedDetail.updatedBy !== null || notedDetail.updatedByAt !== null) {
    throw new Error('Un pedido recién creado no debe tener autor de última modificación.');
  }

  // Editar deja firmada la modificación con el usuario y la fecha del cambio.
  const noteEditResponse = await api(`/api/orders/${notedOrder.id}`, commercialCookie, {
    method: 'PATCH',
    body: JSON.stringify({
      ...basePayload,
      couponId: null,
      paymentMethod: 'cod',
      shippingMethod: 'free_shipping',
      customerNote: 'Entregar en portería, llamar antes.\nSegundo piso.',
      items: [{ productId: seratus.id, quantity: 1, unitPrice: '100000' }],
    }),
  });
  expectStatus(noteEditResponse, 200, 'Edición del pedido con nota');
  const editedDetail = (await noteEditResponse.json()) as {
    updatedBy: { name: string } | null;
    updatedByAt: string | null;
  };
  if (!editedDetail.updatedBy?.name || !editedDetail.updatedByAt) {
    throw new Error('La edición no dejó firmada la última modificación con usuario y fecha.');
  }

  // Sin nota el detalle devuelve null, no cadena vacía: el panel decide con eso si dibuja el bloque.
  const withoutNoteResponse = await api(`/api/orders/${copFlat.id}`, commercialCookie);
  const withoutNote = (await withoutNoteResponse.json()) as { customerNote: string | null };
  if (withoutNote.customerNote !== null) {
    throw new Error('Un pedido sin nota debe devolver null en el detalle.');
  }

  // Una sola tienda asume el envío completo de la operación.
  const flatDetailResponse = await api(`/api/orders/${copFlat.id}`, commercialCookie);
  expectStatus(flatDetailResponse, 200, 'Detalle del envío con una sola tienda');
  const flatDetail = (await flatDetailResponse.json()) as {
    orders: Array<{ store: string; shippingTotal: string; total: string }>;
  };
  if (
    flatDetail.orders.length !== 1 ||
    flatDetail.orders[0]?.shippingTotal !== '16000.00' ||
    flatDetail.orders[0]?.total !== '115999.00'
  ) {
    throw new Error('Una sola tienda debe asumir el envío completo de la operación.');
  }

  // El envío es de la operación y se comparte entre las tiendas con productos: 16.000 entre dos
  // tiendas son 8.000 para cada una, y cada Order suma su parte a su propio total.
  const sharedShipping = await createOrderCase('Envío compartido entre las dos tiendas', {
    paymentMethod: 'cod',
    shippingMethod: 'flat_rate',
    items: [
      { productId: seratus.id, quantity: 1, unitPrice: '30000' },
      { productId: pali.id, quantity: 1, unitPrice: '20000' },
    ],
  });
  const sharedShippingResponse = await api(`/api/orders/${sharedShipping.id}`, commercialCookie);
  expectStatus(sharedShippingResponse, 200, 'Detalle del envío compartido');
  const sharedShippingDetail = (await sharedShippingResponse.json()) as {
    subtotal: string;
    shippingTotal: string;
    total: string;
    orders: Array<{ store: string; subtotal: string; shippingTotal: string; total: string }>;
  };
  const sharedSeratus = sharedShippingDetail.orders.find(({ store }) => store === 'SERATUS');
  const sharedPali = sharedShippingDetail.orders.find(({ store }) => store === 'PALI');
  if (
    sharedShipping.subtotal !== '50000.00' ||
    sharedShipping.shippingTotal !== '16000.00' ||
    sharedShipping.total !== '66000.00' ||
    sharedSeratus?.shippingTotal !== '8000.00' ||
    sharedSeratus?.total !== '38000.00' ||
    sharedPali?.shippingTotal !== '8000.00' ||
    sharedPali?.total !== '28000.00'
  ) {
    throw new Error('El envío de la operación no se repartió entre las dos tiendas.');
  }

  // Los nombres del pedido se guardan con inicial mayúscula, igual que en Clientes: el pedido los
  // copia del cliente y los envía a la tienda tal cual, así que escribirlos en mayúsculas no puede
  // quedar así. Se comprueba en el mismo alta, sin tocar el resto del caso.
  const upperCaseNames = await createOrderCase('Nombres en mayúsculas', {
    billing: {
      ...address,
      firstName: 'CLIENTE',
      lastName: 'PEDIDOS API',
      email: customer.email,
    },
    shipping: { ...address, firstName: 'CLIENTE', lastName: 'PEDIDOS API' },
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '120000' }],
  });
  const namesResponse = await api(`/api/orders/${upperCaseNames.id}`, commercialCookie);
  expectStatus(namesResponse, 200, 'Detalle con nombres normalizados');
  const namesDetail = (await namesResponse.json()) as {
    billingFirstName: string | null;
    billingLastName: string | null;
    shippingFirstName: string | null;
    shippingLastName: string | null;
  };
  if (
    namesDetail.billingFirstName !== 'Cliente' ||
    namesDetail.billingLastName !== 'Pedidos Api' ||
    namesDetail.shippingFirstName !== 'Cliente' ||
    namesDetail.shippingLastName !== 'Pedidos Api'
  ) {
    throw new Error(
      `Los nombres del pedido no se normalizaron: facturación=${namesDetail.billingFirstName} ${namesDetail.billingLastName}, envío=${namesDetail.shippingFirstName} ${namesDetail.shippingLastName}.`,
    );
  }

  // Un pedido creado antes de normalizar en el alta conserva las mayúsculas en la fila guardada. La
  // lectura las corrige, así que la ficha, el recibo y el historial del cliente no muestran una
  // forma distinta a la de un pedido nuevo. Se escribe en la base a propósito para simular esa fila.
  await prisma.orderOperation.update({
    where: { id: upperCaseNames.id },
    data: {
      billingFirstName: 'JOHN MARIO',
      billingLastName: 'VEGA HERNANDEZ',
      shippingFirstName: 'JOHN MARIO',
      shippingLastName: 'VEGA HERNANDEZ',
    },
  });
  // El cliente también se guardó en mayúsculas en su momento: el nombre visible de la lista se
  // normaliza al leer, igual que en el panel de Clientes.
  await prisma.customer.update({
    where: { id: customer.id },
    data: { displayName: 'JOHN MARIO VEGA HERNANDEZ' },
  });
  const legacyResponse = await api(`/api/orders/${upperCaseNames.id}`, commercialCookie);
  expectStatus(legacyResponse, 200, 'Detalle de un pedido guardado en mayúsculas');
  const legacyDetail = (await legacyResponse.json()) as {
    billingFirstName: string | null;
    billingLastName: string | null;
    shippingFirstName: string | null;
    shippingLastName: string | null;
  };
  const legacyListResponse = await api('/api/orders?pageSize=100', commercialCookie);
  expectStatus(legacyListResponse, 200, 'Listado con un pedido guardado en mayúsculas');
  const legacyList = (await legacyListResponse.json()) as {
    data: Array<{ operationId: number; customer: { displayName: string } }>;
  };
  const legacyRow = legacyList.data.find(({ operationId }) => operationId === upperCaseNames.id);
  if (
    legacyDetail.billingFirstName !== 'John Mario' ||
    legacyDetail.billingLastName !== 'Vega Hernandez' ||
    legacyDetail.shippingFirstName !== 'John Mario' ||
    legacyDetail.shippingLastName !== 'Vega Hernandez' ||
    legacyRow?.customer.displayName !== 'John Mario Vega Hernandez'
  ) {
    throw new Error(
      `Un pedido guardado en mayúsculas no se normalizó al leer: facturación=${legacyDetail.billingFirstName} ${legacyDetail.billingLastName}, envío=${legacyDetail.shippingFirstName} ${legacyDetail.shippingLastName}, cliente=${legacyRow?.customer.displayName}.`,
    );
  }

  const usdAboveThreshold = await createOrderCase('USD por encima del umbral', {
    currency: 'USD',
    paymentMethod: 'cod',
    shippingMethod: 'free_shipping',
    items: [{ productId: seratus.id, quantity: 1, unitPrice: '50.01' }],
  });
  if (
    usdAboveThreshold.subtotal !== '50.01' ||
    usdAboveThreshold.shippingTotal !== '0.00' ||
    usdAboveThreshold.total !== '50.01'
  ) {
    throw new Error('La regla USD por encima del umbral es incorrecta.');
  }

  // El cambio de moneda deja de estar permitido en una operación existente: los importes ya
  // enviados a las tiendas y a Siigo no se pueden reinterpretar. La regla USD de precio fijo se
  // verifica más arriba, al crear la operación en su moneda definitiva.

  const mixedPayload = {
    ...basePayload,
    items: [
      { productId: seratus.id, quantity: 2 },
      { productId: pali.id, quantity: 2, unitPrice: '75000' },
    ],
  };
  const mixedResponse = await api(`/api/orders/${created.id}`, commercialCookie, {
    method: 'PATCH',
    body: JSON.stringify(mixedPayload),
  });
  expectStatus(mixedResponse, 200, 'Agregar segunda tienda');
  const mixed = (await mixedResponse.json()) as {
    operationCode: string;
    subtotal: string;
    discountTotal: string;
    shippingTotal: string;
    total: string;
    orders: Array<{
      id: number;
      store: string;
      discountTotal: string;
      shippingTotal: string;
      total: string;
    }>;
  };
  if (
    mixed.subtotal !== '404000.00' ||
    mixed.discountTotal !== '50800.00' ||
    mixed.shippingTotal !== '0.00' ||
    mixed.total !== '353200.00' ||
    mixed.orders.some(({ shippingTotal }) => shippingTotal !== '0.00') ||
    mixed.orders.find(({ store }) => store === 'SERATUS')?.discountTotal !== '50800.00' ||
    mixed.orders.find(({ store }) => store === 'PALI')?.discountTotal !== '0.00' ||
    mixed.orders
      .map(({ store }) => store)
      .sort()
      .join(',') !== 'PALI,SERATUS'
  ) {
    throw new Error('La edición no creó el Order correspondiente a la segunda tienda.');
  }
  const rowListResponse = await api(
    `/api/orders?search=${encodeURIComponent(created.operationCode)}&page=1&pageSize=20`,
    commercialCookie,
  );
  expectStatus(rowListResponse, 200, 'Listado por filas de tienda');
  const rowList = (await rowListResponse.json()) as {
    data: Array<{
      id: number;
      operationId: number;
      operationCode: string;
      store: string;
      wooCreatedAt: string | null;
      total: string;
    }>;
    pagination: { total: number };
  };
  if (
    rowList.pagination.total !== 2 ||
    rowList.data.some(
      (row) =>
        row.operationId !== created.id ||
        row.operationCode !== created.operationCode ||
        row.total !== mixed.orders.find(({ store }) => store === row.store)?.total,
    ) ||
    rowList.data
      .map(({ store }) => store)
      .sort()
      .join(',') !== 'PALI,SERATUS'
  ) {
    throw new Error('El listado no devolvió una fila independiente por Order y tienda.');
  }

  // El panel ordena por la fecha de creación del pedido, no por la de la operación: es la fecha que
  // muestra su columna Fecha, y así los pedidos migrados de WooCommerce conservan su lugar real.
  if (!orderedByCreation(rowList.data)) {
    throw new Error('El listado de pedidos no viene ordenado por la fecha de creación del pedido.');
  }

  if (customerId === null) {
    throw new Error('El cliente de prueba no se creó.');
  }
  const historyResponse = await api(
    `/api/orders/customer/${customerId}?page=1&pageSize=20`,
    commercialCookie,
  );
  expectStatus(historyResponse, 200, 'Historial de pedidos del cliente');
  const history = (await historyResponse.json()) as {
    data: Array<{
      id: number;
      operationId: number;
      operationCode: string;
      store: string;
      wooOrderId: string | null;
      wooCreatedAt: string | null;
      total: string;
      items: Array<{ id: number }>;
      shipping: { city: string | null };
    }>;
    pagination: { total: number };
    summary: { totalOrders: number; completedTotals: Array<{ currency: string; total: string }> };
  };
  const historyRows = history.data.filter((row) => row.operationId === created.id);
  if (
    historyRows.length !== 2 ||
    historyRows.some(
      (row) =>
        row.operationCode !== created.operationCode ||
        row.wooOrderId !== null ||
        // Mientras el pedido no exista en WooCommerce, su fecha de creación es la del CRM: el
        // endpoint la expone para que el historial no muestre la fecha de la operación.
        !isDateText(row.wooCreatedAt) ||
        row.items.length === 0 ||
        row.total !== mixed.orders.find(({ store }) => store === row.store)?.total,
    ) ||
    historyRows
      .map(({ store }) => store)
      .sort()
      .join(',') !== 'PALI,SERATUS'
  ) {
    throw new Error('El historial del cliente no devolvió una fila por pedido de tienda.');
  }

  if (!orderedByCreation(history.data)) {
    throw new Error(
      'El historial del cliente no viene ordenado por la fecha de creación del pedido.',
    );
  }

  const expectedTotalOrders = await prisma.order.count({
    where: { operation: { customerId, deletedAt: null } },
  });
  const completedOperations = await prisma.orderOperation.findMany({
    where: { customerId, status: 'COMPLETED', deletedAt: null },
    select: { currency: true, total: true },
  });
  const expectedCompleted = new Map<string, number>();
  for (const operation of completedOperations) {
    expectedCompleted.set(
      operation.currency,
      (expectedCompleted.get(operation.currency) ?? 0) + Number(operation.total),
    );
  }
  const actualCompleted = new Map(
    history.summary.completedTotals.map(({ currency, total }) => [currency, Number(total)]),
  );
  if (
    history.summary.totalOrders !== expectedTotalOrders ||
    history.summary.totalOrders !== history.pagination.total ||
    actualCompleted.size !== expectedCompleted.size ||
    [...expectedCompleted].some(([currency, total]) => actualCompleted.get(currency) !== total)
  ) {
    throw new Error('El resumen del historial no coincide con los pedidos del cliente.');
  }

  expectStatus(
    await api('/api/orders/customer/2147483000', commercialCookie),
    404,
    'Historial de un cliente inexistente',
  );
  expectStatus(
    await api(`/api/orders/customer/${customerId}?pageSize=500`, commercialCookie),
    400,
    'Historial con pageSize fuera de rango',
  );

  const paliOnlyPayload = {
    ...basePayload,
    items: [{ productId: pali.id, quantity: 2 }],
  };
  const paliOnlyResponse = await api(`/api/orders/${created.id}`, commercialCookie, {
    method: 'PATCH',
    body: JSON.stringify(paliOnlyPayload),
  });
  expectStatus(paliOnlyResponse, 200, 'Eliminar tienda sin productos');
  const paliOnly = (await paliOnlyResponse.json()) as {
    total: string;
    orders: Array<{ store: string }>;
  };
  if (paliOnly.orders.length !== 1 || paliOnly.orders[0]?.store !== 'PALI') {
    throw new Error('La reconciliación no eliminó el Order local que quedó sin productos.');
  }
  if (paliOnly.total !== '128000.00') {
    throw new Error('La edición no recalculó el total consolidado de la operación.');
  }

  const withoutCouponResponse = await api(`/api/orders/${created.id}`, commercialCookie, {
    method: 'PATCH',
    body: JSON.stringify({ ...paliOnlyPayload, couponId: null }),
  });
  expectStatus(withoutCouponResponse, 200, 'Quitar cupón en operación pendiente');
  const withoutCoupon = (await withoutCouponResponse.json()) as {
    couponId: number | null;
    couponCode: string | null;
    discountTotal: string;
    total: string;
  };
  if (
    withoutCoupon.couponId !== null ||
    withoutCoupon.couponCode !== null ||
    withoutCoupon.discountTotal !== '0.00' ||
    withoutCoupon.total !== '160000.00'
  ) {
    throw new Error('Quitar el cupón no limpió el snapshot o recalculó los totales.');
  }

  const invalidShippingPayload = {
    ...basePayload,
    shippingMethod: 'free_shipping',
    couponId: null,
    items: [{ productId: pali.id, quantity: 1 }],
  };
  expectStatus(
    await api(`/api/orders/${created.id}`, commercialCookie, {
      method: 'PATCH',
      body: JSON.stringify(invalidShippingPayload),
    }),
    400,
    'Envío gratis por debajo del umbral',
  );
  expectStatus(
    await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ ...basePayload, paymentMethod: 'browser_invented_method' }),
    }),
    400,
    'Método de pago fuera del catálogo',
  );
  expectStatus(
    await api('/api/orders', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({
        ...basePayload,
        paymentMethodTitle: 'Título manipulado',
        couponAmount: 99,
      }),
    }),
    400,
    'Campos comerciales manipulados por el navegador',
  );

  // El precio manual solo puede bajar: puede volver a subir hasta igualar el valor
  // original, pero nunca superarlo. Un ítem con precio modificado a la baja queda
  // fuera de la base del cupón; uno sin modificar sí lo recibe.
  const restoredPriceResponse = await api('/api/orders', commercialCookie, {
    method: 'POST',
    body: JSON.stringify({
      ...basePayload,
      items: [{ productId: seratus.id, quantity: 1, unitPrice: '127000' }],
    }),
  });
  expectStatus(restoredPriceResponse, 201, 'Precio manual igual al valor original');
  const restoredPrice = (await restoredPriceResponse.json()) as {
    id: number;
    subtotal: string;
    discountTotal: string;
    orders: Array<{ items: Array<{ priceModified: boolean }> }>;
  };
  operationIds.push(restoredPrice.id);
  if (
    restoredPrice.subtotal !== '127000.00' ||
    restoredPrice.discountTotal !== '25400.00' ||
    restoredPrice.orders[0]?.items[0]?.priceModified !== false
  ) {
    throw new Error(
      'El precio igual al valor original debe conservar el producto dentro de la base del cupón.',
    );
  }

  const aboveOriginalResponse = await api('/api/orders', commercialCookie, {
    method: 'POST',
    body: JSON.stringify({
      ...basePayload,
      items: [{ productId: seratus.id, quantity: 1, unitPrice: '127001' }],
    }),
  });
  expectStatus(aboveOriginalResponse, 400, 'Precio por encima del valor original');
  const aboveOriginalError = (await aboveOriginalResponse.json()) as {
    error?: { code?: string };
  };
  if (aboveOriginalError.error?.code !== 'ORDER_ITEM_PRICE_EXCEEDS_ORIGINAL') {
    throw new Error(
      'El rechazo por precio superior al original no devolvió el código ORDER_ITEM_PRICE_EXCEEDS_ORIGINAL.',
    );
  }

  // La moneda se fija al crear la operación: los importes ya enviados a las tiendas y a Siigo no se
  // pueden reinterpretar cambiándola al editar. Sin `unitPrice`, los importes se preparan al precio
  // de referencia en USD y la petición llega hasta la validación de moneda.
  const currencyLockResponse = await api(`/api/orders/${created.id}`, commercialCookie, {
    method: 'PATCH',
    body: JSON.stringify({
      ...basePayload,
      currency: 'USD',
      couponId: null,
      items: [{ productId: seratus.id, quantity: 2 }],
    }),
  });
  expectStatus(currencyLockResponse, 409, 'Cambio de moneda en operación existente');
  const currencyLockError = (await currencyLockResponse.json()) as {
    error?: { code?: string };
  };
  if (currencyLockError.error?.code !== 'ORDER_CURRENCY_LOCKED') {
    throw new Error('El rechazo por cambio de moneda no devolvió el código ORDER_CURRENCY_LOCKED.');
  }
  const afterCurrencyChange = (await (
    await api(`/api/orders/${created.id}`, commercialCookie)
  ).json()) as { currency: string };
  if (afterCurrencyChange.currency !== 'COP') {
    throw new Error('El intento de cambio de moneda modificó la operación.');
  }

  expectStatus(
    await api(`/api/orders/${created.id}`, commercialCookie, { method: 'DELETE' }),
    403,
    'Eliminación comercial',
  );
  expectStatus(
    await api(`/api/orders/${created.id}`, adminCookie, { method: 'DELETE' }),
    200,
    'Eliminación física administrativa',
  );
  expectStatus(
    await api(`/api/orders/${created.id}`, adminCookie),
    404,
    'Detalle después de eliminar',
  );
  const deletedRow = await prisma.orderOperation.findUnique({ where: { id: created.id } });
  const deletedListResponse = await api(
    `/api/orders?search=${encodeURIComponent(created.operationCode)}&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(deletedListResponse, 200, 'Listado después de eliminar');
  const deletedList = (await deletedListResponse.json()) as { pagination: { total: number } };
  const deletedOrders = await prisma.order.count({ where: { operationId: created.id } });
  if (deletedRow !== null || deletedOrders !== 0 || deletedList.pagination.total !== 0) {
    throw new Error('La eliminación no borró físicamente la operación y sus pedidos asociados.');
  }

  const completedResponse = await api('/api/orders', adminCookie, {
    method: 'POST',
    body: JSON.stringify(basePayload),
  });
  expectStatus(completedResponse, 201, 'Creación para bloqueo de estado');
  const completed = (await completedResponse.json()) as {
    id: number;
    operationCode: string;
  };
  operationIds.push(completed.id);
  await prisma.orderOperation.update({
    where: { id: completed.id },
    data: { status: 'COMPLETED' },
  });
  expectStatus(
    await api(`/api/orders/${completed.id}`, commercialCookie, {
      method: 'PATCH',
      body: JSON.stringify(basePayload),
    }),
    409,
    'Edición de operación completada',
  );

  // Reabrir para corregir: el comercial no puede, el administrador sí, y la operación vuelve a
  // pendiente sin tocar la sincronización de los pedidos existentes.
  expectStatus(
    await api(`/api/orders/${completed.id}/reopen-completed`, commercialCookie, {
      method: 'POST',
    }),
    403,
    'Reapertura para corregir por un comercial',
  );
  const beforeReopenCompleted = await prisma.order.findMany({
    where: { operationId: completed.id },
    orderBy: { id: 'asc' },
    select: { id: true, syncStatus: true },
  });
  const reopenCompletedResponse = await api(
    `/api/orders/${completed.id}/reopen-completed`,
    adminCookie,
    { method: 'POST' },
  );
  expectStatus(reopenCompletedResponse, 201, 'Reapertura administrativa');
  const reopenCompletedBody = (await reopenCompletedResponse.json()) as { status?: string };
  if (reopenCompletedBody.status !== 'PENDING') {
    throw new Error(
      `Reabrir para corregir debía dejar PENDING, quedó ${String(reopenCompletedBody.status)}.`,
    );
  }
  const reopenedAsync = await prisma.orderOperation.findUniqueOrThrow({
    where: { id: completed.id },
    select: { status: true, orders: { orderBy: { id: 'asc' }, select: { syncStatus: true } } },
  });
  const changedSyncAfterReopen = reopenedAsync.orders
    .map((order, index) => ({
      before: beforeReopenCompleted[index]?.syncStatus,
      after: order.syncStatus,
    }))
    .filter(({ before, after }) => before !== after);
  if (changedSyncAfterReopen.length > 0) {
    throw new Error(
      `Reabrir para corregir no debe reiniciar la sincronización: ${JSON.stringify(changedSyncAfterReopen)}.`,
    );
  }
  expectStatus(
    await api(`/api/orders/${completed.id}/reopen-completed`, adminCookie, { method: 'POST' }),
    409,
    'Reapertura para corregir de una operación pendiente',
  );
  // Se deja completada otra vez para que el resto del smoke siga probando una operación cerrada.
  await prisma.orderOperation.update({
    where: { id: completed.id },
    data: { status: 'COMPLETED' },
  });
  expectStatus(
    await api(`/api/orders/${completed.id}/siigo-quotation`, logisticsCookie, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
    403,
    'Cotización Siigo sin permiso de logística',
  );
  const quotationFingerprint = `smoke-${runId}`;
  const initialQuotationClaim = await ordersRepository.claimSiigoQuotation(
    completed.id,
    quotationFingerprint,
  );
  if (initialQuotationClaim.outcome !== 'CLAIMED' || initialQuotationClaim.update) {
    throw new Error('No se reservó la primera cotización Siigo.');
  }
  await ordersRepository.markSiigoQuotationError(
    initialQuotationClaim.quotationId,
    'SIIGO_QUOTATION_CREATE_FAILED',
    'Fallo controlado para probar el reintento.',
  );
  const retryQuotationClaim = await ordersRepository.claimSiigoQuotation(
    completed.id,
    quotationFingerprint,
  );
  if (retryQuotationClaim.outcome !== 'CLAIMED') {
    throw new Error('La cotización con error no quedó disponible para reintento.');
  }
  await ordersRepository.markSiigoQuotationSynced(
    retryQuotationClaim.quotationId,
    {
      id: randomUUID(),
      number: '999',
      name: 'C-1-999',
      publicUrl: 'https://publicview.siigo.com/document?data=smoke',
      sellerId: '629',
      exchangeRate: null,
    },
    quotationFingerprint,
  );
  const duplicateQuotationClaim = await ordersRepository.claimSiigoQuotation(
    completed.id,
    quotationFingerprint,
  );
  if (duplicateQuotationClaim.outcome !== 'ALREADY_SYNCED') {
    throw new Error('La operación permitió duplicar una cotización ya sincronizada.');
  }
  // El pedido cambió después de cotizar: se vuelve a reclamar para actualizar la cotización que ya
  // existe en Siigo, no para crear otra.
  const staleQuotationClaim = await ordersRepository.claimSiigoQuotation(
    completed.id,
    `${quotationFingerprint}-editado`,
  );
  if (staleQuotationClaim.outcome !== 'CLAIMED' || !staleQuotationClaim.update) {
    throw new Error('Un pedido modificado no volvió a quedar pendiente de sincronizar.');
  }
  await ordersRepository.markSiigoQuotationError(
    staleQuotationClaim.quotationId,
    'SIIGO_QUOTATION_CREATE_FAILED',
    'Fallo controlado tras la edición del pedido.',
  );
  // Un intento de actualización fallido deja la cotización existente pendiente de reenviar: el
  // listado ofrece «Actualizar Cotización» y el reintento con el mismo contenido no se bloquea.
  const listAfterQuotationError = await api(
    `/api/orders?search=${encodeURIComponent(completed.operationCode)}&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(listAfterQuotationError, 200, 'Listado tras error de cotización');
  const rowsAfterQuotationError = (await listAfterQuotationError.json()) as {
    data: Array<{ operationId: number; quotationAction?: string }>;
  };
  if (
    rowsAfterQuotationError.data.find(({ operationId }) => operationId === completed.id)
      ?.quotationAction !== 'UPDATE'
  ) {
    throw new Error('Una cotización con error de actualización debía ofrecer actualizar.');
  }
  const retryUpdateClaim = await ordersRepository.claimSiigoQuotation(
    completed.id,
    `${quotationFingerprint}-editado`,
  );
  if (retryUpdateClaim.outcome !== 'CLAIMED' || !retryUpdateClaim.update) {
    throw new Error('La cotización con error de actualización no quedó disponible para reintento.');
  }
  // Despachado exige transportadora y guía para las transportadoras reales.
  expectStatus(
    await api(`/api/orders/${completed.id}/shipment`, logisticsCookie, {
      method: 'PUT',
      body: JSON.stringify({ status: 'DISPATCHED' }),
    }),
    400,
    'Despacho sin transportadora ni guía',
  );

  // El envío nace en Preparando: sin transportadora, sin guía, sin correo y sin sincronización.
  const preparingResponse = await api(`/api/orders/${completed.id}/shipment`, logisticsCookie, {
    method: 'PUT',
    body: JSON.stringify({
      status: 'PREPARING',
      note: 'Pedido separado por logística.',
    }),
  });
  expectStatus(preparingResponse, 200, 'Envío en preparación');
  const preparing = (await preparingResponse.json()) as {
    shipment: {
      carrier: string | null;
      trackingNumber: string | null;
      status: string | null;
      events: Array<{ status: string; createdBy: { id: string } | null }>;
      storeSyncs: unknown[];
    };
  };
  if (
    preparing.shipment.carrier !== null ||
    preparing.shipment.trackingNumber !== null ||
    preparing.shipment.status !== 'PREPARING' ||
    preparing.shipment.events.length !== 1 ||
    !preparing.shipment.events[0]?.createdBy?.id ||
    preparing.shipment.storeSyncs.length !== 0
  ) {
    throw new Error('El envío en preparación guardó datos de despacho o sincronizaciones.');
  }
  const preparingCommentsResponse = await api(`/api/orders/${completed.id}/comments`, adminCookie);
  expectStatus(preparingCommentsResponse, 200, 'Comentarios tras preparar el envío');
  const preparingComments = (await preparingCommentsResponse.json()) as {
    data: Array<{ comment: string; author: { name: string } | null }>;
  };
  const preparingComment = preparingComments.data.find(({ comment }) =>
    comment.includes('Pedido separado por logística.'),
  );
  if (
    preparingComments.data.some(({ comment }) =>
      comment.includes('Se está preparando el pedido.'),
    ) ||
    !preparingComment ||
    preparingComment.author?.name !== 'Orders Smoke LOGISTICS' ||
    preparingComment.comment.includes('Número de Guía') ||
    preparingComments.data.some(({ comment }) =>
      comment.includes('Se han enviado los detalles del envío'),
    )
  ) {
    throw new Error(
      'La preparación del envío dejó una frase automática, mencionó la guía o envió correo al cliente.',
    );
  }

  // Repetir el mismo guardado no deja otro evento ni otro comentario: logística puede pulsar
  // «Actualizar envío» varias veces sin cambiar nada.
  const repeatedPreparingResponse = await api(
    `/api/orders/${completed.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({ status: 'PREPARING' }),
    },
  );
  expectStatus(repeatedPreparingResponse, 200, 'Guardado repetido de preparación');
  const repeatedPreparing = (await repeatedPreparingResponse.json()) as {
    shipment: { events: unknown[] };
  };
  const repeatedCommentsResponse = await api(`/api/orders/${completed.id}/comments`, adminCookie);
  expectStatus(repeatedCommentsResponse, 200, 'Comentarios tras repetir la preparación');
  const repeatedComments = (await repeatedCommentsResponse.json()) as {
    data: Array<{ comment: string }>;
  };
  if (
    repeatedPreparing.shipment.events.length !== 1 ||
    repeatedComments.data.filter(({ comment }) =>
      comment.includes('Pedido separado por logística.'),
    ).length !== 1
  ) {
    throw new Error('Un guardado idéntico duplicó el evento o el comentario del envío.');
  }

  // Notificar antes de tener transportadora y guía no está permitido.
  const earlyNotifyResponse = await api(
    `/api/orders/${completed.id}/shipment/notify`,
    logisticsCookie,
    { method: 'POST' },
  );
  expectStatus(earlyNotifyResponse, 400, 'Notificar sin transportadora ni guía');

  // Al pasar a Despachado se piden transportadora y guía; el correo ya no sale solo.
  const dispatchResponse = await api(`/api/orders/${completed.id}/shipment`, logisticsCookie, {
    method: 'PUT',
    body: JSON.stringify({
      carrier: 'Coordinadora',
      trackingNumber: `TRACK-${runId}`,
      status: 'DISPATCHED',
      note: 'Guía asignada por logística.',
    }),
  });
  expectStatus(dispatchResponse, 200, 'Despacho del envío por logística');
  const dispatched = (await dispatchResponse.json()) as {
    shipment: {
      trackingNumber: string;
      status: string;
      events: Array<{ status: string; createdBy: { id: string } | null }>;
      storeSyncs: Array<{ syncStatus: string; lastSyncErrorCode: string | null }>;
    };
  };
  if (
    dispatched.shipment.status !== 'DISPATCHED' ||
    dispatched.shipment.trackingNumber !== `TRACK-${runId}` ||
    dispatched.shipment.events.length !== 2 ||
    !dispatched.shipment.events[1]?.createdBy?.id ||
    dispatched.shipment.storeSyncs[0]?.syncStatus !== 'ERROR' ||
    dispatched.shipment.storeSyncs[0]?.lastSyncErrorCode !== 'WOO_ORDER_NOT_CREATED'
  ) {
    throw new Error('El despacho no guardó guía, autor, historial o estado por tienda.');
  }
  // El aviso al cliente es manual: logística lo dispara desde «Notificar».
  const notifyResponse = await api(`/api/orders/${completed.id}/shipment/notify`, logisticsCookie, {
    method: 'POST',
  });
  expectStatus(notifyResponse, 201, 'Notificación manual del envío');
  const notified = (await notifyResponse.json()) as { success: boolean; notifiedAt: string };
  if (!notified.success || !notified.notifiedAt) {
    throw new Error('La notificación manual no marcó el envío como notificado.');
  }
  const shipmentCommentsResponse = await api(`/api/orders/${completed.id}/comments`, adminCookie);
  expectStatus(shipmentCommentsResponse, 200, 'Comentarios tras despachar el envío');
  const shipmentComments = (await shipmentCommentsResponse.json()) as {
    data: Array<{ comment: string; author: { name: string } | null }>;
  };
  const shipmentComment = shipmentComments.data.find(({ comment }) =>
    comment.includes(`TRACK-${runId}`),
  );
  if (
    !shipmentComment ||
    shipmentComment.author?.name !== 'Orders Smoke LOGISTICS' ||
    shipmentComment.comment !==
      `Se ha despachado el pedido por Coordinadora con el Número de Guía TRACK-${runId}.\n**Nota**\nGuía asignada por logística.`
  ) {
    throw new Error('El despacho no dejó el comentario esperado con su autor.');
  }
  // La notificación manual deja constancia en la conversación.
  const emailComment = shipmentComments.data.find(({ comment }) =>
    comment.includes('Se han enviado los detalles del envío al correo registrado del cliente.'),
  );
  if (!emailComment || emailComment.author?.name !== 'Orders Smoke LOGISTICS') {
    throw new Error('La notificación no dejó el aviso de correo al cliente.');
  }
  const repeatedNotifyResponse = await api(
    `/api/orders/${completed.id}/shipment/notify`,
    logisticsCookie,
    { method: 'POST' },
  );
  expectStatus(repeatedNotifyResponse, 409, 'Notificación repetida');
  const repeatedNotify = (await repeatedNotifyResponse.json()) as {
    error?: { code?: string };
  };
  if (repeatedNotify.error?.code !== 'SHIPMENT_ALREADY_NOTIFIED') {
    throw new Error('Un envío ya notificado permitió reenviar el correo al cliente.');
  }
  const notifiedBoardResponse = await api(
    `/api/shipments?search=${encodeURIComponent(completed.operationCode)}&guide=all&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(notifiedBoardResponse, 200, 'Panel de envíos notificado');
  const notifiedBoard = (await notifiedBoardResponse.json()) as {
    data: Array<{ shipment: { notifiedAt: string | null } | null }>;
  };
  if (!notifiedBoard.data[0]?.shipment?.notifiedAt) {
    throw new Error('El panel de Envíos no reflejó la notificación al cliente.');
  }
  const shipmentUpdateResponse = await api(
    `/api/orders/${completed.id}/shipment`,
    commercialCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Coordinadora',
        trackingNumber: `TRACK-${runId}`,
        status: 'IN_TRANSIT',
        note: 'Paquete entregado a la transportadora.',
      }),
    },
  );
  expectStatus(shipmentUpdateResponse, 200, 'Actualización de envío comercial');
  const shipmentUpdated = (await shipmentUpdateResponse.json()) as {
    shipment: { status: string; events: Array<{ status: string }> };
  };
  if (
    shipmentUpdated.shipment.status !== 'IN_TRANSIT' ||
    shipmentUpdated.shipment.events.length !== 3
  ) {
    throw new Error('La actualización logística no conservó el historial del envío.');
  }
  const transitCommentsResponse = await api(`/api/orders/${completed.id}/comments`, adminCookie);
  expectStatus(transitCommentsResponse, 200, 'Comentarios tras actualizar el envío');
  const transitComments = (await transitCommentsResponse.json()) as {
    data: Array<{ comment: string }>;
  };
  const transitComment = transitComments.data.find(({ comment }) =>
    comment.includes('Paquete entregado a la transportadora.'),
  );
  if (
    transitComments.data.some(({ comment }) => comment.includes('El pedido está en tránsito.')) ||
    !transitComment ||
    transitComment.comment.includes('Coordinadora') ||
    transitComment.comment.includes('Número de Guía') ||
    transitComment.comment.includes('Nota:') ||
    transitComment.comment !== 'Paquete entregado a la transportadora.'
  ) {
    throw new Error(
      'La novedad de tránsito dejó una frase automática, repitió la guía o la transportadora, o perdió la nota.',
    );
  }
  // El aviso al cliente es manual: los cambios de estado posteriores no lo repiten.
  if (
    transitComments.data.filter(({ comment }) =>
      comment.includes('Se han enviado los detalles del envío al correo registrado del cliente.'),
    ).length !== 1
  ) {
    throw new Error('La actualización del envío reenvió el correo de despacho al cliente.');
  }
  const lockedShipmentResponse = await api(
    `/api/orders/${completed.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Otra transportadora',
        trackingNumber: `OTRO-${runId}`,
        status: 'DELIVERED',
        note: null,
      }),
    },
  );
  expectStatus(lockedShipmentResponse, 409, 'Bloqueo de transportadora y guía');
  const lockedShipment = (await lockedShipmentResponse.json()) as {
    error?: { code?: string };
  };
  if (lockedShipment.error?.code !== 'SHIPMENT_LOCKED') {
    throw new Error('El envío permitió cambiar la transportadora o la guía ya asignadas.');
  }
  const regressionResponse = await api(`/api/orders/${completed.id}/shipment`, logisticsCookie, {
    method: 'PUT',
    body: JSON.stringify({
      carrier: 'Coordinadora',
      trackingNumber: `TRACK-${runId}`,
      status: 'PREPARING',
      note: null,
    }),
  });
  expectStatus(regressionResponse, 409, 'Bloqueo de retroceso de estado');
  const regression = (await regressionResponse.json()) as {
    error?: { code?: string };
  };
  if (regression.error?.code !== 'SHIPMENT_STATUS_REGRESSION') {
    throw new Error('El envío permitió retroceder a un estado anterior.');
  }
  const logisticsUser = await prisma.user.findUniqueOrThrow({
    where: { email: `orders-logistics-${runId}@example.invalid` },
    select: { id: true },
  });
  const mentionCommentResponse = await api(`/api/orders/${completed.id}/comments`, adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      comment: 'Hola @Orders Smoke LOGISTICS, revisa la novedad.',
      mentionUserIds: [logisticsUser.id],
    }),
  });
  expectStatus(mentionCommentResponse, 201, 'Comentario con mención');
  const logisticsNotificationsResponse = await api(
    '/api/notifications?status=all&page=1&pageSize=50',
    logisticsCookie,
  );
  expectStatus(logisticsNotificationsResponse, 200, 'Notificaciones de la mención');
  const logisticsNotifications = (await logisticsNotificationsResponse.json()) as {
    data: Array<{
      type: string;
      message: string;
      orderOperationId: number | null;
      actor: { name: string } | null;
    }>;
  };
  const mentionNotification = logisticsNotifications.data.find(
    (notification) =>
      notification.type === 'ORDER_COMMENT_MENTION' &&
      notification.orderOperationId === completed.id,
  );
  if (
    !mentionNotification ||
    !mentionNotification.message.includes('Orders Smoke ADMIN') ||
    !mentionNotification.message.includes('Cotización C-1-999') ||
    mentionNotification.actor?.name !== 'Orders Smoke ADMIN'
  ) {
    throw new Error('La mención no dejó el aviso esperado para la persona mencionada.');
  }
  const commercialNotificationsResponse = await api(
    '/api/notifications?status=all&page=1&pageSize=50',
    commercialCookie,
  );
  expectStatus(commercialNotificationsResponse, 200, 'Notificaciones del comercial');
  const commercialNotifications = (await commercialNotificationsResponse.json()) as {
    data: Array<{ type: string; orderOperationId: number | null }>;
  };
  if (
    commercialNotifications.data.some(
      (notification) =>
        notification.type === 'ORDER_COMMENT_MENTION' &&
        notification.orderOperationId === completed.id,
    )
  ) {
    throw new Error('La mención se filtró a una persona que no fue mencionada.');
  }

  // Despacho interno: sin guía, con estado, sin correo al cliente y sin sincronización a Woo.
  const internalResponse = await api('/api/orders', adminCookie, {
    method: 'POST',
    body: JSON.stringify(basePayload),
  });
  expectStatus(internalResponse, 201, 'Creación para despacho interno');
  const internalOperation = (await internalResponse.json()) as {
    id: number;
    operationCode: string;
  };
  operationIds.push(internalOperation.id);
  const internalFingerprint = `smoke-internal-${runId}`;
  const internalQuotationClaim = await ordersRepository.claimSiigoQuotation(
    internalOperation.id,
    internalFingerprint,
  );
  if (internalQuotationClaim.outcome !== 'CLAIMED') {
    throw new Error('No se reservó la cotización del despacho interno.');
  }
  await ordersRepository.markSiigoQuotationSynced(
    internalQuotationClaim.quotationId,
    {
      id: randomUUID(),
      number: '998',
      name: 'C-1-998',
      publicUrl: 'https://publicview.siigo.com/document?data=smoke',
      sellerId: '629',
      exchangeRate: null,
    },
    internalFingerprint,
  );

  const internalShipmentResponse = await api(
    `/api/orders/${internalOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Despacho interno',
        status: 'PREPARING',
        note: 'Entrega interna a un familiar.',
      }),
    },
  );
  expectStatus(internalShipmentResponse, 200, 'Creación de despacho interno');
  const internalShipment = (await internalShipmentResponse.json()) as {
    shipment: {
      carrier: string;
      trackingNumber: string | null;
      status: string | null;
      events: Array<{ status: string | null }>;
      storeSyncs: unknown[];
    };
  };
  if (
    internalShipment.shipment.carrier !== 'Despacho interno' ||
    internalShipment.shipment.trackingNumber !== null ||
    internalShipment.shipment.status !== 'PREPARING' ||
    internalShipment.shipment.events.length !== 1 ||
    internalShipment.shipment.events[0]?.status !== 'PREPARING' ||
    internalShipment.shipment.storeSyncs.length !== 0
  ) {
    throw new Error(
      'El despacho interno guardó guía o sincronizaciones que no le corresponden, o perdió su estado.',
    );
  }
  const internalCommentsResponse = await api(
    `/api/orders/${internalOperation.id}/comments`,
    adminCookie,
  );
  expectStatus(internalCommentsResponse, 200, 'Comentarios del despacho interno');
  const internalComments = (await internalCommentsResponse.json()) as {
    data: Array<{ comment: string }>;
  };
  const internalComment = internalComments.data.find(({ comment }) =>
    comment.includes('Entrega interna a un familiar.'),
  );
  if (
    internalComments.data.some(({ comment }) =>
      comment.includes('Se ha registrado un despacho interno.'),
    ) ||
    !internalComment ||
    internalComment.comment !== 'Entrega interna a un familiar.' ||
    internalComments.data.some(({ comment }) =>
      comment.includes('Se han enviado los detalles del envío'),
    )
  ) {
    throw new Error(
      'El despacho interno dejó una frase automática, perdió su nota o envió correo al cliente.',
    );
  }

  const internalUpdateResponse = await api(
    `/api/orders/${internalOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Despacho interno',
        status: 'DISPATCHED',
        note: 'Entregado en mano.',
      }),
    },
  );
  expectStatus(internalUpdateResponse, 200, 'Actualización de despacho interno');
  const internalUpdated = (await internalUpdateResponse.json()) as {
    shipment: { events: Array<{ status: string | null; note: string | null }> };
  };
  const internalCommentsAfter = (await (
    await api(`/api/orders/${internalOperation.id}/comments`, adminCookie)
  ).json()) as { data: Array<{ comment: string }> };
  const internalUpdateComment = internalCommentsAfter.data.find(({ comment }) =>
    comment.includes('Entregado en mano.'),
  );
  if (
    internalUpdated.shipment.events.length !== 2 ||
    !internalUpdated.shipment.events.some(({ status }) => status === 'DISPATCHED') ||
    internalUpdateComment === undefined ||
    internalUpdateComment.comment !== 'Entregado en mano.' ||
    internalCommentsAfter.data.some(({ comment }) =>
      comment.includes('Se ha actualizado el despacho interno.'),
    )
  ) {
    throw new Error('La nota del despacho interno no quedó en el historial y la conversación.');
  }

  const internalGuideResponse = await api(
    `/api/orders/${internalOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Despacho interno',
        trackingNumber: 'NO-DEBE',
        status: 'PREPARING',
        note: null,
      }),
    },
  );
  expectStatus(internalGuideResponse, 400, 'Guía en despacho interno');
  const internalCarrierChangeResponse = await api(
    `/api/orders/${internalOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Coordinadora',
        trackingNumber: 'GUIA-CAMBIO',
        status: 'PREPARING',
        note: null,
      }),
    },
  );
  expectStatus(internalCarrierChangeResponse, 409, 'Cambio de transportadora en despacho interno');

  // El despacho interno no puede quedarse para siempre en la cola de «sin guía».
  const internalPendingBoardResponse = await api(
    `/api/shipments?search=${encodeURIComponent(internalOperation.operationCode)}&guide=pending&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(internalPendingBoardResponse, 200, 'Panel de envíos sin guía');
  const internalPendingBoard = (await internalPendingBoardResponse.json()) as {
    data: unknown[];
    pending: number;
  };
  const internalBoardResponse = await api(
    `/api/shipments?search=${encodeURIComponent(internalOperation.operationCode)}&guide=all&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(internalBoardResponse, 200, 'Panel de envíos del despacho interno');
  const internalBoard = (await internalBoardResponse.json()) as {
    data: Array<{ shipment: { carrier: string | null; trackingNumber: string | null } | null }>;
  };
  if (
    internalPendingBoard.data.length !== 0 ||
    internalBoard.data.length !== 1 ||
    internalBoard.data[0]?.shipment?.carrier !== 'Despacho interno' ||
    internalBoard.data[0]?.shipment?.trackingNumber !== null
  ) {
    throw new Error('El despacho interno quedó en la cola de envíos sin guía.');
  }

  // Despacho local: igual que el interno —sin guía, con estado, sin sincronización—, pero sí
  // permite notificar al cliente por correo, sin número de guía ni botón de rastreo.
  const localResponse = await api('/api/orders', adminCookie, {
    method: 'POST',
    body: JSON.stringify(basePayload),
  });
  expectStatus(localResponse, 201, 'Creación para despacho local');
  const localOperation = (await localResponse.json()) as {
    id: number;
    operationCode: string;
  };
  operationIds.push(localOperation.id);
  const localFingerprint = `smoke-local-${runId}`;
  const localQuotationClaim = await ordersRepository.claimSiigoQuotation(
    localOperation.id,
    localFingerprint,
  );
  if (localQuotationClaim.outcome !== 'CLAIMED') {
    throw new Error('No se reservó la cotización del despacho local.');
  }
  await ordersRepository.markSiigoQuotationSynced(
    localQuotationClaim.quotationId,
    {
      id: randomUUID(),
      number: '997',
      name: 'C-1-997',
      publicUrl: 'https://publicview.siigo.com/document?data=smoke',
      sellerId: '629',
      exchangeRate: null,
    },
    localFingerprint,
  );

  const localShipmentResponse = await api(
    `/api/orders/${localOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Despacho local',
        status: 'PREPARING',
        note: 'Entrega con un distribuidor local.',
      }),
    },
  );
  expectStatus(localShipmentResponse, 200, 'Creación de despacho local');
  const localShipment = (await localShipmentResponse.json()) as {
    shipment: {
      carrier: string;
      trackingNumber: string | null;
      status: string | null;
      events: Array<{ status: string | null }>;
      storeSyncs: unknown[];
    };
  };
  if (
    localShipment.shipment.carrier !== 'Despacho local' ||
    localShipment.shipment.trackingNumber !== null ||
    localShipment.shipment.status !== 'PREPARING' ||
    localShipment.shipment.events.length !== 1 ||
    localShipment.shipment.events[0]?.status !== 'PREPARING' ||
    localShipment.shipment.storeSyncs.length !== 0
  ) {
    throw new Error(
      'El despacho local guardó guía o sincronizaciones que no le corresponden, o perdió su estado.',
    );
  }
  const localCommentsResponse = await api(`/api/orders/${localOperation.id}/comments`, adminCookie);
  expectStatus(localCommentsResponse, 200, 'Comentarios del despacho local');
  const localComments = (await localCommentsResponse.json()) as {
    data: Array<{ comment: string }>;
  };
  const localComment = localComments.data.find(({ comment }) =>
    comment.includes('Entrega con un distribuidor local.'),
  );
  if (
    localComments.data.some(({ comment }) =>
      comment.includes('Se ha registrado un despacho local.'),
    ) ||
    !localComment ||
    localComment.comment !== 'Entrega con un distribuidor local.'
  ) {
    throw new Error('El despacho local dejó una frase automática o perdió su nota.');
  }

  const localGuideResponse = await api(
    `/api/orders/${localOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Despacho local',
        trackingNumber: 'NO-DEBE',
        status: 'PREPARING',
        note: null,
      }),
    },
  );
  expectStatus(localGuideResponse, 400, 'Guía en despacho local');
  const localCarrierChangeResponse = await api(
    `/api/orders/${localOperation.id}/shipment`,
    logisticsCookie,
    {
      method: 'PUT',
      body: JSON.stringify({
        carrier: 'Coordinadora',
        trackingNumber: 'GUIA-CAMBIO',
        status: 'PREPARING',
        note: null,
      }),
    },
  );
  expectStatus(localCarrierChangeResponse, 409, 'Cambio de transportadora en despacho local');

  // El despacho local tampoco puede quedarse para siempre en la cola de «sin guía».
  const localPendingBoardResponse = await api(
    `/api/shipments?search=${encodeURIComponent(localOperation.operationCode)}&guide=pending&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(localPendingBoardResponse, 200, 'Panel de envíos sin guía del despacho local');
  const localPendingBoard = (await localPendingBoardResponse.json()) as { data: unknown[] };
  if (localPendingBoard.data.length !== 0) {
    throw new Error('El despacho local quedó en la cola de envíos sin guía.');
  }

  // Se puede notificar sin guía: el correo avisa del distribuidor local y no muestra rastreo.
  const localNotifyResponse = await api(
    `/api/orders/${localOperation.id}/shipment/notify`,
    logisticsCookie,
    { method: 'POST' },
  );
  expectStatus(localNotifyResponse, 201, 'Notificación del despacho local');
  const localNotified = (await localNotifyResponse.json()) as {
    success: boolean;
    notifiedAt: string;
  };
  if (!localNotified.success || !localNotified.notifiedAt) {
    throw new Error('La notificación del despacho local no marcó el envío como notificado.');
  }
  // El correo de envío incluye el banner del encabezado cuando se le pasa la imagen incrustada.
  const shipmentEmail = buildShipmentEmail(
    {
      customerName: 'Cliente Prueba',
      carrier: 'Coordinadora',
      trackingNumber: 'GUIA-PRUEBA',
      statusLabel: 'En tránsito',
      trackingUrl: 'https://example.com/rastreo',
    },
    'cid:shipment-email-header',
  );
  if (!shipmentEmail.html.includes('<img src="cid:shipment-email-header"')) {
    throw new Error('El correo de envío no incluyó la imagen del encabezado.');
  }
  // El correo del despacho local no lleva guía, estado ni botón de rastreo: solo el aviso.
  const localEmail = buildLocalDispatchEmail({ customerName: 'Cliente Prueba' }, null);
  if (
    !localEmail.text.includes('distribuidores locales') ||
    localEmail.text.includes('Número de Guía') ||
    localEmail.html.includes('Rastrear Mi Pedido')
  ) {
    throw new Error('El correo del despacho local incluyó guía o rastreo.');
  }
  const repeatedLocalNotifyResponse = await api(
    `/api/orders/${localOperation.id}/shipment/notify`,
    logisticsCookie,
    { method: 'POST' },
  );
  expectStatus(repeatedLocalNotifyResponse, 409, 'Notificación repetida del despacho local');
  const localBoardResponse = await api(
    `/api/shipments?search=${encodeURIComponent(localOperation.operationCode)}&guide=all&page=1&pageSize=20`,
    adminCookie,
  );
  expectStatus(localBoardResponse, 200, 'Panel de envíos del despacho local');
  const localBoard = (await localBoardResponse.json()) as {
    data: Array<{ shipment: { carrier: string | null; notifiedAt: string | null } | null }>;
  };
  if (
    localBoard.data.length !== 1 ||
    localBoard.data[0]?.shipment?.carrier !== 'Despacho local' ||
    !localBoard.data[0]?.shipment?.notifiedAt
  ) {
    throw new Error('El panel de Envíos no reflejó el despacho local notificado.');
  }
  expectStatus(
    await api(`/api/customers/${customer.id}`, adminCookie, { method: 'DELETE' }),
    409,
    'Eliminación de cliente con operaciones',
  );
  expectStatus(
    await api(`/api/orders/${completed.id}`, commercialCookie, { method: 'DELETE' }),
    403,
    'Eliminación comercial de operación completada',
  );
  expectStatus(
    await api(`/api/orders/${completed.id}`, adminCookie, { method: 'DELETE' }),
    200,
    'Eliminación administrativa de operación completada',
  );
  expectStatus(
    await api(`/api/orders/${completed.id}`, adminCookie),
    404,
    'Detalle de operación completada eliminada',
  );
  const deletedCompleted = await prisma.orderOperation.findUnique({
    where: { id: completed.id },
  });
  const [remainingShipment, remainingQuotation] = await Promise.all([
    prisma.shipment.count({ where: { operationId: completed.id } }),
    prisma.siigoQuotation.count({ where: { operationId: completed.id } }),
  ]);
  if (deletedCompleted !== null || remainingShipment !== 0 || remainingQuotation !== 0) {
    throw new Error('La eliminación administrativa no limpió la operación completada.');
  }

  process.stdout.write(
    'Orders smoke: payment catalogs, COP/USD/MXN/EUR shipping thresholds, custom shipping, coupon snapshots, missing coupon rejection, consolidated and per-store discounts, manual price capped at the original value, missing price per currency, locked currency on edit, name normalization on write and on read, authentication, RBAC, list, create, shipment assignment and notification, internal and local dispatch, pending edit and store reconciliation checks passed.\n',
  );
} finally {
  if (operationIds.length > 0) {
    await prisma.notification.deleteMany({ where: { orderOperationId: { in: operationIds } } });
    await prisma.orderOperation.deleteMany({ where: { id: { in: operationIds } } });
  }
  if (couponId !== null) await prisma.coupon.deleteMany({ where: { id: couponId } });
  if (productIds.length > 0) await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  if (customerId !== null) await prisma.customer.deleteMany({ where: { id: customerId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
}
