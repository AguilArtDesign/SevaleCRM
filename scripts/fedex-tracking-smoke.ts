import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NotFoundException } from '@nestjs/common';
import { AppModule } from '../apps/api/src/app.module.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { OrderSource } from '../apps/api/src/generated/prisma/client.js';
import { FedexService } from '../apps/api/src/integrations/fedex/fedex.service.js';
import { ShipmentsService } from '../apps/api/src/shipments/shipments.service.js';

const provider = `FEDEX_TRACKING_SMOKE_${randomUUID()}`;
const clientId = 'fedex-track-client-id';
const clientSecret = 'fedex-track-secret';
const sampleGuide = '777777777777';
let authenticationRequests = 0;
const authenticationCount = () => authenticationRequests;
const trackingTokens: string[] = [];
const trackingGuides: string[] = [];
let localeRequests = 0;

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

let sampleStatus = 'Entregado';
let sampleExtraEvent = false;
let failTracking = false;

function scanEvents() {
  const events = [
    {
      date: '2026-12-21T11:32:00-05:00',
      eventType: sampleStatus === 'Entregado' ? 'DL' : 'IT',
      eventDescription: sampleStatus,
      derivedStatusCode: sampleStatus === 'Entregado' ? 'DL' : 'IT',
    },
    {
      date: '2026-12-21T07:24:00-05:00',
      eventType: 'OD',
      eventDescription: 'En reparto para entrega',
      derivedStatusCode: 'OD',
    },
    {
      date: '2026-12-20T10:00:00-05:00',
      eventType: 'DE',
      eventDescription: 'Excepción de entrega: destinatario ausente',
      derivedStatusCode: 'DE',
    },
    {
      date: '2026-12-19T15:30:00-05:00',
      eventType: 'IT',
      eventDescription: 'En tránsito',
      derivedStatusCode: 'IT',
    },
    {
      date: '2026-12-18T16:04:00-05:00',
      eventType: 'PU',
      eventDescription: 'Recogido',
      derivedStatusCode: 'PU',
    },
  ];
  if (sampleExtraEvent) {
    events.splice(2, 0, {
      date: '2026-12-20T18:00:00-05:00',
      eventType: 'AR',
      eventDescription: 'Llegó a la instalación de FedEx',
      derivedStatusCode: 'IT',
    });
  }
  return events;
}

function trackingPayload(guide: string) {
  return {
    transactionId: randomUUID(),
    output: {
      completeTrackResults: [
        {
          trackingNumber: guide,
          trackResults: [
            {
              trackingNumberInfo: {
                trackingNumber: guide,
                trackingNumberUniqueId: 'TEST~1234',
                carrierCode: 'FDXE',
              },
              shipperInformation: {
                address: { city: 'ENVIGADO', stateOrProvinceCode: 'ANT', countryCode: 'CO' },
              },
              recipientInformation: {
                address: { city: 'MEDELLIN', stateOrProvinceCode: 'ANT', countryCode: 'CO' },
              },
              latestStatusDetail:
                sampleStatus === 'Entregado'
                  ? {
                      // FedEx puede devolver una frase localizada distinta a «Entregado»; el código
                      // `DL` es el que garantiza que el CRM lo reconozca como estado final.
                      code: 'DL',
                      derivedCode: 'DL',
                      statusByLocale: 'Paquete entregado',
                      description: 'Entregado',
                    }
                  : {
                      code: 'IT',
                      derivedCode: 'IT',
                      statusByLocale: sampleStatus,
                      description: sampleStatus,
                    },
              scanEvents: scanEvents(),
              error: null,
            },
          ],
        },
      ],
      alerts: [],
    },
  };
}

async function handleUpstream(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  let status = 200;
  let payload: unknown;

  if (url.pathname === '/oauth/token' && request.method === 'POST') {
    const body = new URLSearchParams(await readBody(request));
    if (
      body.get('grant_type') !== 'client_credentials' ||
      body.get('client_id') !== clientId ||
      body.get('client_secret') !== clientSecret
    ) {
      status = 401;
      payload = {
        transactionId: randomUUID(),
        errors: [{ code: 'NOT.AUTHORIZED.ERROR', message: 'invalid credentials' }],
      };
    } else {
      authenticationRequests += 1;
      payload = {
        access_token: `fedex-renewed-${authenticationRequests}`,
        token_type: 'bearer',
        expires_in: 3599,
      };
    }
  } else if (url.pathname === '/track/v1/trackingnumbers' && request.method === 'POST') {
    const body = JSON.parse(await readBody(request)) as {
      includeDetailedScans?: unknown;
      trackingInfo?: Array<{ trackingNumberInfo?: { trackingNumber?: unknown } }>;
    };
    const rawGuide = body.trackingInfo?.[0]?.trackingNumberInfo?.trackingNumber;
    const guide = typeof rawGuide === 'string' ? rawGuide : '';
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
    if (request.headers['x-locale'] === 'es_CO') localeRequests += 1;
    trackingTokens.push(token);
    trackingGuides.push(guide);
    if (request.headers['x-locale'] !== 'es_CO' || body.includeDetailedScans !== true) {
      status = 400;
      payload = {
        transactionId: randomUUID(),
        errors: [{ code: 'INVALID.INPUT', message: 'Solicitud inválida' }],
      };
    } else if (
      (guide === 'RETRY-401-GUIDE' && token === 'rejected-token') ||
      (token !== 'tracking-valid-token' && !token.startsWith('fedex-renewed-'))
    ) {
      status = 401;
      payload = {
        transactionId: randomUUID(),
        errors: [{ code: 'NOT.AUTHORIZED.ERROR', message: 'token rechazado' }],
      };
    } else if (guide === 'NO-EXISTE') {
      // Así responde FedEx una guía con formato válido que no reconoce.
      payload = {
        transactionId: randomUUID(),
        output: {
          completeTrackResults: [
            {
              trackingNumber: guide,
              trackResults: [
                {
                  trackingNumberInfo: {
                    trackingNumber: guide,
                    trackingNumberUniqueId: '',
                    carrierCode: '',
                  },
                  error: {
                    code: 'TRACKING.TRACKINGNUMBER.NOTFOUND',
                    message: 'En este momento no se puede encontrar el número de rastreo.',
                  },
                },
              ],
            },
          ],
          alerts: [],
        },
      };
    } else if (guide === 'FORMATO-INVALIDO') {
      // Un número con formato inválido solo trae `transactionId`, sin `output`.
      payload = { transactionId: randomUUID() };
    } else if (failTracking && guide === sampleGuide) {
      status = 500;
      payload = {
        transactionId: randomUUID(),
        errors: [{ code: 'SYSTEM.UNEXPECTED.ERROR', message: 'fallo simulado de FedEx' }],
      };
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

process.env.FEDEX_API_URL = `http://127.0.0.1:${address.port}`;
process.env.FEDEX_CLIENT_ID = clientId;
process.env.FEDEX_CLIENT_SECRET = clientSecret;
process.env.FEDEX_TOKEN_PROVIDER = provider;

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
  logger: false,
});
await app.init();
const prisma = app.get(PrismaService);
const fedex = app.get(FedexService);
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

  const tracked = await fedex.trackGuide(sampleGuide);
  if (
    !tracked ||
    tracked.currentStatus !== 'Entregado' ||
    tracked.currentStatusId !== null ||
    tracked.origin !== 'ENVIGADO(ANT)' ||
    tracked.destination !== 'MEDELLIN(ANT)' ||
    tracked.events.length !== 5 ||
    authenticationCount() !== 0 ||
    trackingTokens.at(-1) !== 'tracking-valid-token' ||
    trackingGuides.at(-1) !== sampleGuide ||
    localeRequests === 0
  ) {
    throw new Error('El rastreo de FedEx no se normalizó como se esperaba.');
  }
  const [newest, second, exception, transit, oldest] = tracked.events;
  if (
    newest?.kind !== 'STATUS' ||
    newest.description !== 'Entregado' ||
    newest.occurredAt !== '2026-12-21T16:32:00.000Z' ||
    second?.description !== 'En reparto para entrega' ||
    second.occurredAt !== '2026-12-21T12:24:00.000Z' ||
    exception?.kind !== 'NOVEDAD' ||
    exception.description !== 'Excepción de entrega: destinatario ausente' ||
    exception.occurredAt !== '2026-12-20T15:00:00.000Z' ||
    transit?.description !== 'En tránsito' ||
    transit.occurredAt !== '2026-12-19T20:30:00.000Z' ||
    oldest?.description !== 'Recogido' ||
    oldest.occurredAt !== '2026-12-18T21:04:00.000Z'
  ) {
    throw new Error('Los eventos de FedEx no quedaron ordenados, clasificados o fechados bien.');
  }

  const missing = await fedex.trackGuide('NO-EXISTE');
  const invalid = await fedex.trackGuide('FORMATO-INVALIDO');
  if (missing !== null || invalid !== null || authenticationCount() !== 0) {
    throw new Error('Una guía inexistente o inválida debería devolver null sin renovar el token.');
  }

  // Un 401 de la API de rastreo renueva el token una sola vez y repite la consulta.
  await prisma.integrationToken.update({
    where: { provider },
    data: { accessToken: 'rejected-token', expiresAt: new Date(Date.now() + 3_600_000) },
  });
  const tokensBeforeRetry = trackingTokens.length;
  const retried = await fedex.trackGuide('RETRY-401-GUIDE');
  if (
    !retried ||
    authenticationCount() !== 1 ||
    trackingTokens.slice(tokensBeforeRetry).join(',') !== 'rejected-token,fedex-renewed-1'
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
      operationCode: `FTRK-${randomUUID().slice(0, 8)}`,
      source: OrderSource.CRM,
      customerId: customer.id,
      currency: 'COP',
    },
  });
  operationId = operation.id;
  const shipment = await prisma.shipment.create({
    data: {
      operationId: operation.id,
      carrier: 'FedEx',
      trackingNumber: sampleGuide,
      status: 'DISPATCHED',
    },
  });

  const tokensBeforeSnapshot = trackingTokens.length;
  const shipmentTracking = await shipments.tracking(operation.id);
  if (
    !shipmentTracking.available ||
    shipmentTracking.carrier !== 'FedEx' ||
    shipmentTracking.trackingNumber !== sampleGuide ||
    shipmentTracking.currentStatus !== 'Entregado' ||
    shipmentTracking.events.length !== 5 ||
    shipmentTracking.cached ||
    shipmentTracking.warning !== null ||
    shipmentTracking.changedAt !== shipmentTracking.checkedAt ||
    trackingTokens.length !== tokensBeforeSnapshot + 1
  ) {
    throw new Error('El envío de FedEx no devolvió el rastreo de su guía.');
  }
  const storedSnapshot = await prisma.shipmentTracking.findUnique({
    where: { shipmentId: shipment.id },
  });
  if (
    !storedSnapshot ||
    storedSnapshot.guide !== sampleGuide ||
    storedSnapshot.currentStatus !== 'Entregado'
  ) {
    throw new Error('El primer rastreo no guardó el snapshot en shipment_tracking.');
  }

  // Un segundo acceso inmediato sale del snapshot sin volver a llamar a FedEx.
  const cachedTracking = await shipments.tracking(operation.id);
  if (
    !cachedTracking.available ||
    !cachedTracking.cached ||
    trackingTokens.length !== tokensBeforeSnapshot + 1
  ) {
    throw new Error('Un snapshot vigente no se reutilizó sin consultar la transportadora.');
  }

  // «Entregado» es estado final: aunque el snapshot esté viejo, no se consulta de nuevo.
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
  sampleStatus = 'En tránsito';
  sampleExtraEvent = true;
  const refreshedChanged = await shipments.tracking(operation.id, true);
  const afterChanged = await prisma.shipmentTracking.findUniqueOrThrow({
    where: { shipmentId: shipment.id },
  });
  if (
    !refreshedChanged.available ||
    refreshedChanged.cached ||
    refreshedChanged.currentStatus !== 'En tránsito' ||
    refreshedChanged.events.length !== 6 ||
    afterChanged.currentStatus !== 'En tránsito' ||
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
    throw new Error('Un fallo de FedEx no devolvió el último snapshot con aviso.');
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
    data: { carrier: 'FedEx', trackingNumber: null },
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
    'FedEx tracking smoke: state, scan events order, delivery exception, missing/invalid guide, 401 retry, snapshot TTL/terminal/refresh and carrier routing checks passed.\n',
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
