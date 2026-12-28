import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NotFoundException } from '@nestjs/common';
import { AppModule } from '../apps/api/src/app.module.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { OrderSource } from '../apps/api/src/generated/prisma/client.js';
import { CoordinadoraService } from '../apps/api/src/integrations/coordinadora/coordinadora.service.js';
import { ShipmentsService } from '../apps/api/src/shipments/shipments.service.js';

const provider = `COORDINADORA_TRACKING_SMOKE_${randomUUID()}`;
const customerKey = 'coord-track-key';
const customerSecret = 'coord-track-secret';
const expectedAuthorization = `Basic ${Buffer.from(`${customerKey}:${customerSecret}`).toString('base64')}`;
const sampleGuide = '54815000616';
let authenticationRequests = 0;
const authenticationCount = () => authenticationRequests;
const trackingTokens: string[] = [];
const trackingGuides: string[] = [];

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

let sampleStatus = 'Entregada';
let sampleExtraNovelty = false;
let failTracking = false;

function trackingPayload(guide: string) {
  const novelty = [
    {
      id_novedad: '733',
      descripcion_novedad:
        'Afectación del tiempo de entrega, guía continuará en el proceso de distribución',
      fecha_hora_registro: '2026-12-19 15:17:53',
      fecha_hora_solucion: '2026-12-19 15:17:50',
    },
  ];
  if (sampleExtraNovelty) {
    novelty.push({
      id_novedad: '734',
      descripcion_novedad: 'Novedad adicional de prueba',
      fecha_hora_registro: '2026-12-20 10:00:00',
      fecha_hora_solucion: '2026-12-20 10:00:00',
    });
  }
  return {
    data: {
      guias_consultadas: [
        {
          guia: guide,
          estado_actual: sampleStatus,
          id_estado_actual: sampleStatus === 'Entregada' ? 8 : 6,
          estado: [
            {
              id_estado: sampleStatus === 'Entregada' ? 8 : 6,
              nombre_estado: sampleStatus,
              fecha_estado: '21/12/2026',
              hora_estado: '11:32',
              internacional: false,
            },
            {
              id_estado: 6,
              nombre_estado: 'En Distribución',
              fecha_estado: '21/12/2026',
              hora_estado: '07:24',
              internacional: false,
            },
            {
              id_estado: 5,
              nombre_estado: 'En Terminal destino',
              fecha_estado: '19/12/2026',
              hora_estado: '15:30',
              internacional: false,
            },
            {
              id_estado: 1,
              nombre_estado: 'Recogida',
              fecha_estado: '18/12/2026',
              hora_estado: '16:04',
              internacional: false,
            },
          ],
          novedad: novelty,
          origen: 'ENVIGADO(ANT)',
          destino: 'MEDELLIN(ANT)',
        },
      ],
      guias_incorrectas: [],
    },
    message: 'Consulta completada con éxito',
  };
}

async function handleUpstream(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  let status = 200;
  let payload: unknown;

  if (url.pathname === '/oauth/token' && request.method === 'POST') {
    const body = new URLSearchParams(await readBody(request));
    if (
      request.headers.authorization !== expectedAuthorization ||
      body.get('grant_type') !== 'client_credentials'
    ) {
      status = 401;
      payload = { message: 'invalid_client' };
    } else {
      authenticationRequests += 1;
      payload = {
        access_token: `coord-renewed-${authenticationRequests}`,
        expires_in: '3599',
        token_type: 'Bearer',
      };
    }
  } else if (url.pathname === '/clientes-tracking/mio' && request.method === 'POST') {
    const body = JSON.parse(await readBody(request)) as { guias?: unknown };
    const guide = Array.isArray(body.guias) ? String(body.guias[0] ?? '') : '';
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
    trackingTokens.push(token);
    trackingGuides.push(guide);
    if (!Array.isArray(body.guias) || body.guias.length !== 1) {
      status = 400;
      payload = { message: 'Solicitud inválida' };
    } else if (
      (guide === 'RETRY-401-GUIDE' && token === 'rejected-token') ||
      (token !== 'tracking-valid-token' && !token.startsWith('coord-renewed-'))
    ) {
      status = 401;
      payload = { message: 'token rechazado' };
    } else if (guide === 'NO-EXISTE') {
      // Así responde Coordinadora una guía que no existe o no pertenece al NIT de la cuenta.
      status = 403;
      payload = {
        isError: true,
        message: 'La guía envíada no es válida para el nit 901647454',
        code: 'BAD_MESSAGE',
        statusCode: 403,
      };
    } else if (guide === 'SIN-RESULTADO') {
      payload = {
        data: { guias_consultadas: [], guias_incorrectas: [] },
        message: 'Consulta completada con éxito',
      };
    } else if (failTracking && guide === sampleGuide) {
      status = 500;
      payload = { message: 'fallo simulado de Coordinadora' };
    } else {
      payload = trackingPayload(guide);
    }
  } else {
    status = 404;
    payload = { message: 'not found' };
  }

  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
}

const upstream = createServer((request, response) => {
  void handleUpstream(request, response).catch(() => {
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ message: 'mock failure' }));
  });
});
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const address = upstream.address();
if (!address || typeof address === 'string') throw new Error('No se inició el servidor simulado.');

process.env.COORDINADORA_API_URL = `http://127.0.0.1:${address.port}`;
process.env.COORDINADORA_CUSTOMER_KEY = customerKey;
process.env.COORDINADORA_CUSTOMER_SECRET = customerSecret;
process.env.COORDINADORA_TOKEN_PROVIDER = provider;

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
  logger: false,
});
await app.init();
const prisma = app.get(PrismaService);
const coordinadora = app.get(CoordinadoraService);
const shipments = app.get(ShipmentsService);

let customerId: number | null = null;
let operationId: number | null = null;

try {
  await prisma.integrationToken.create({
    data: {
      provider,
      accessToken: 'tracking-valid-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  const tracked = await coordinadora.trackGuide(sampleGuide);
  if (
    !tracked ||
    tracked.currentStatus !== 'Entregada' ||
    tracked.currentStatusId !== 8 ||
    tracked.origin !== 'ENVIGADO(ANT)' ||
    tracked.destination !== 'MEDELLIN(ANT)' ||
    tracked.events.length !== 5 ||
    authenticationCount() !== 0 ||
    trackingTokens.at(-1) !== 'tracking-valid-token' ||
    trackingGuides.at(-1) !== sampleGuide
  ) {
    throw new Error('El rastreo de Coordinadora no se normalizó como se esperaba.');
  }
  const [newest, second, third, novelty, oldest] = tracked.events;
  if (
    newest?.kind !== 'STATUS' ||
    newest.description !== 'Entregada' ||
    newest.occurredAt !== '2026-12-21T16:32:00.000Z' ||
    second?.description !== 'En Distribución' ||
    second.occurredAt !== '2026-12-21T12:24:00.000Z' ||
    third?.description !== 'En Terminal destino' ||
    third.occurredAt !== '2026-12-19T20:30:00.000Z' ||
    novelty?.kind !== 'NOVEDAD' ||
    novelty.description !==
      'Afectación del tiempo de entrega, guía continuará en el proceso de distribución' ||
    novelty.occurredAt !== '2026-12-19T20:17:53.000Z' ||
    oldest?.description !== 'Recogida' ||
    oldest.occurredAt !== '2026-12-18T21:04:00.000Z'
  ) {
    throw new Error('Los eventos de Coordinadora no quedaron ordenados o fechados correctamente.');
  }

  const missing = await coordinadora.trackGuide('NO-EXISTE');
  const empty = await coordinadora.trackGuide('SIN-RESULTADO');
  if (missing !== null || empty !== null || authenticationCount() !== 0) {
    throw new Error('Una guía inexistente debería devolver null sin renovar el token.');
  }

  // Un 401 de la API de rastreo renueva el token una sola vez y repite la consulta.
  await prisma.integrationToken.update({
    where: { provider },
    data: { accessToken: 'rejected-token', expiresAt: new Date(Date.now() + 3_600_000) },
  });
  const tokensBeforeRetry = trackingTokens.length;
  const retried = await coordinadora.trackGuide('RETRY-401-GUIDE');
  if (
    !retried ||
    authenticationCount() !== 1 ||
    trackingTokens.slice(tokensBeforeRetry).join(',') !== 'rejected-token,coord-renewed-1'
  ) {
    throw new Error('La consulta rechazada no se repitió una sola vez con un token nuevo.');
  }

  const customer = await prisma.customer.create({
    data: {
      personType: 'PERSON',
      displayName: `Cliente rastreo ${provider}`,
      documentType: '13',
      documentNumber: String(Date.now()).slice(-10),
      fiscalResponsibilities: {},
    },
  });
  customerId = customer.id;
  const operation = await prisma.orderOperation.create({
    data: {
      operationCode: `TRK-${randomUUID().slice(0, 8)}`,
      source: OrderSource.CRM,
      customerId: customer.id,
      currency: 'COP',
    },
  });
  operationId = operation.id;
  const shipment = await prisma.shipment.create({
    data: {
      operationId: operation.id,
      carrier: 'Coordinadora',
      trackingNumber: sampleGuide,
      status: 'DISPATCHED',
    },
  });

  const tokensBeforeSnapshot = trackingTokens.length;
  const shipmentTracking = await shipments.tracking(operation.id);
  if (
    !shipmentTracking.available ||
    shipmentTracking.carrier !== 'Coordinadora' ||
    shipmentTracking.trackingNumber !== sampleGuide ||
    shipmentTracking.currentStatus !== 'Entregada' ||
    shipmentTracking.events.length !== 5 ||
    shipmentTracking.cached ||
    shipmentTracking.warning !== null ||
    shipmentTracking.changedAt !== shipmentTracking.checkedAt ||
    trackingTokens.length !== tokensBeforeSnapshot + 1
  ) {
    throw new Error('El envío de Coordinadora no devolvió el rastreo de su guía.');
  }
  const storedSnapshot = await prisma.shipmentTracking.findUnique({
    where: { shipmentId: shipment.id },
  });
  if (
    !storedSnapshot ||
    storedSnapshot.guide !== sampleGuide ||
    storedSnapshot.currentStatus !== 'Entregada'
  ) {
    throw new Error('El primer rastreo no guardó el snapshot en shipment_tracking.');
  }

  // Un segundo acceso inmediato sale del snapshot sin volver a llamar a Coordinadora.
  const cachedTracking = await shipments.tracking(operation.id);
  if (
    !cachedTracking.available ||
    !cachedTracking.cached ||
    trackingTokens.length !== tokensBeforeSnapshot + 1
  ) {
    throw new Error('Un snapshot vigente no se reutilizó sin consultar la transportadora.');
  }

  // «Entregada» es estado final: aunque el snapshot esté viejo, no se consulta de nuevo.
  const staleMoment = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await prisma.shipmentTracking.update({
    where: { shipmentId: shipment.id },
    data: { checkedAt: staleMoment, changedAt: staleMoment },
  });
  const terminalTracking = await shipments.tracking(operation.id);
  if (
    !terminalTracking.available ||
    !terminalTracking.cached ||
    trackingTokens.length !== tokensBeforeSnapshot + 1
  ) {
    throw new Error('Un envío entregado volvió a consultar la transportadora.');
  }

  // «Actualizar» fuerza la consulta aunque esté entregado; sin cambios no mueve changedAt.
  const refreshedUnchanged = await shipments.tracking(operation.id, true);
  const afterUnchanged = await prisma.shipmentTracking.findUniqueOrThrow({
    where: { shipmentId: shipment.id },
  });
  if (
    !refreshedUnchanged.available ||
    refreshedUnchanged.cached ||
    trackingTokens.length !== tokensBeforeSnapshot + 2 ||
    afterUnchanged.changedAt.getTime() !== staleMoment.getTime() ||
    afterUnchanged.checkedAt.getTime() <= staleMoment.getTime()
  ) {
    throw new Error('Actualizar sin cambios no conservó changedAt o no renovó checkedAt.');
  }

  // Un cambio real en la API actualiza el snapshot y mueve changedAt.
  sampleStatus = 'En Distribución';
  sampleExtraNovelty = true;
  const refreshedChanged = await shipments.tracking(operation.id, true);
  const afterChanged = await prisma.shipmentTracking.findUniqueOrThrow({
    where: { shipmentId: shipment.id },
  });
  if (
    !refreshedChanged.available ||
    refreshedChanged.cached ||
    refreshedChanged.currentStatus !== 'En Distribución' ||
    refreshedChanged.events.length !== 6 ||
    afterChanged.currentStatus !== 'En Distribución' ||
    afterChanged.changedAt.getTime() <= staleMoment.getTime() ||
    afterChanged.changedAt.getTime() !== afterChanged.checkedAt.getTime()
  ) {
    throw new Error('Un cambio real de rastreo no actualizó el snapshot.');
  }

  // En tránsito el snapshot vence: fresco no consulta; vencido sí.
  const tokensAfterChange = trackingTokens.length;
  const freshTransit = await shipments.tracking(operation.id);
  if (
    !freshTransit.available ||
    !freshTransit.cached ||
    trackingTokens.length !== tokensAfterChange
  ) {
    throw new Error('Un rastreo en tránsito recién consultado se volvió a pedir antes del TTL.');
  }
  await prisma.shipmentTracking.update({
    where: { shipmentId: shipment.id },
    data: { checkedAt: new Date(Date.now() - 6 * 60 * 1000) },
  });
  const reconsulted = await shipments.tracking(operation.id);
  if (
    !reconsulted.available ||
    reconsulted.cached ||
    trackingTokens.length !== tokensAfterChange + 1
  ) {
    throw new Error('Un snapshot en tránsito vencido no volvió a consultar la transportadora.');
  }

  // Si la API falla pero hay snapshot, se devuelve el último guardado con un aviso.
  failTracking = true;
  const fallbackTracking = await shipments.tracking(operation.id, true);
  failTracking = false;
  if (
    !fallbackTracking.available ||
    !fallbackTracking.cached ||
    !fallbackTracking.warning?.includes('No pudimos actualizar')
  ) {
    throw new Error('Un fallo de Coordinadora no devolvió el último snapshot con aviso.');
  }

  await prisma.shipment.update({
    where: { id: shipment.id },
    data: { carrier: 'Interrapidísimo', trackingNumber: '123456789012' },
  });
  const unsupported = await shipments.tracking(operation.id);
  if (
    unsupported.available ||
    unsupported.reason !== 'UNSUPPORTED_CARRIER' ||
    !unsupported.message.includes('Interrapidísimo')
  ) {
    throw new Error('Una transportadora sin integración debería informar que no tiene rastreo.');
  }

  await prisma.shipment.update({
    where: { id: shipment.id },
    data: { carrier: 'Despacho interno', trackingNumber: null },
  });
  const untracked = await shipments.tracking(operation.id);
  if (untracked.available || untracked.reason !== 'UNSUPPORTED_CARRIER') {
    throw new Error('Un despacho interno no debería consultar rastreo de transportadora.');
  }

  await prisma.shipment.update({
    where: { id: shipment.id },
    data: { carrier: 'Coordinadora', trackingNumber: null },
  });
  const noGuide = await shipments.tracking(operation.id);
  if (noGuide.available || noGuide.reason !== 'NO_GUIDE') {
    throw new Error('Un envío sin guía debería informar que no tiene número de guía.');
  }

  await prisma.shipment.delete({ where: { id: shipment.id } });
  const noShipment = await shipments.tracking(operation.id);
  if (noShipment.available || noShipment.reason !== 'NO_SHIPMENT') {
    throw new Error('Una operación sin envío debería informar que no tiene transportadora.');
  }

  const missingOperation = await shipments.tracking(2_147_483_000).catch((error: unknown) => error);
  if (!(missingOperation instanceof NotFoundException)) {
    throw new Error('Una operación inexistente debería responder 404.');
  }

  process.stdout.write(
    'Coordinadora tracking smoke: state, events order, novedad, missing guide, 401 retry, snapshot TTL/terminal/refresh and shipment carrier routing checks passed.\n',
  );
} finally {
  if (operationId !== null) {
    await prisma.orderOperation.deleteMany({ where: { id: operationId } });
  }
  if (customerId !== null) {
    await prisma.customer.deleteMany({ where: { id: customerId } });
  }
  await prisma.integrationToken.deleteMany({ where: { provider } });
  await app.close();
  await new Promise<void>((resolve, reject) =>
    upstream.close((error) => (error ? reject(error) : resolve())),
  );
}
