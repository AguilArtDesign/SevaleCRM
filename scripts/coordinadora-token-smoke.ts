import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../apps/api/src/app.module.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { CoordinadoraTokenService } from '../apps/api/src/integrations/coordinadora/coordinadora-token.service.js';

const provider = `COORDINADORA_TOKEN_SMOKE_${randomUUID()}`;
const customerKey = 'coord-smoke-key';
const customerSecret = 'coord-smoke-secret';
const expectedAuthorization = `Basic ${Buffer.from(`${customerKey}:${customerSecret}`).toString('base64')}`;
let authenticationRequests = 0;
const authenticationCount = () => authenticationRequests;

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

async function handleUpstream(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  let status = 200;
  let payload: unknown;

  if (url.pathname === '/oauth/token' && request.method === 'POST') {
    const body = new URLSearchParams(await readBody(request));
    const contentType = request.headers['content-type'] ?? '';
    const accept = request.headers.accept ?? '';
    if (
      request.headers.authorization !== expectedAuthorization ||
      !contentType.startsWith('application/x-www-form-urlencoded') ||
      !accept.includes('application/json') ||
      body.get('grant_type') !== 'client_credentials'
    ) {
      status = 401;
      payload = { message: 'invalid_client' };
    } else {
      authenticationRequests += 1;
      await new Promise((resolve) => setTimeout(resolve, 60));
      // Coordinadora devuelve `expires_in` como texto y el margen de 60 s del CRM debe tolerarlo.
      payload = {
        access_token: `coord-token-${authenticationRequests}`,
        expires_in: '3599',
        token_type: 'Bearer',
      };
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
const coordinadora = app.get(CoordinadoraTokenService);

try {
  await prisma.integrationToken.create({
    data: {
      provider,
      accessToken: 'stored-valid-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  const validToken = await coordinadora.getAccessToken();
  if (validToken !== 'stored-valid-token' || authenticationCount() !== 0) {
    throw new Error('Un token vigente no fue reutilizado correctamente.');
  }

  await prisma.integrationToken.update({
    where: { provider },
    data: { accessToken: 'expired-token', expiresAt: new Date(Date.now() - 1_000) },
  });
  const renewedToken = await coordinadora.getAccessToken();
  const storedAfterExpiry = await prisma.integrationToken.findUnique({ where: { provider } });
  if (
    renewedToken !== 'coord-token-1' ||
    authenticationCount() !== 1 ||
    storedAfterExpiry?.accessToken !== 'coord-token-1' ||
    !storedAfterExpiry.expiresAt ||
    storedAfterExpiry.expiresAt <= new Date()
  ) {
    throw new Error('El token vencido no fue renovado y persistido correctamente.');
  }

  await prisma.integrationToken.update({
    where: { provider },
    data: { accessToken: 'rejected-token', expiresAt: new Date(Date.now() + 3_600_000) },
  });
  const retriedToken = await coordinadora.refreshAccessToken('rejected-token');
  if (retriedToken !== 'coord-token-2' || authenticationCount() !== 2) {
    throw new Error('Un token rechazado por el proveedor no se renovó.');
  }

  await prisma.integrationToken.update({
    where: { provider },
    data: { accessToken: 'concurrent-expired', expiresAt: new Date(Date.now() - 1_000) },
  });
  const concurrentTokens = await Promise.all(
    Array.from({ length: 6 }, () => coordinadora.getAccessToken()),
  );
  if (authenticationCount() !== 3 || concurrentTokens.some((token) => token !== 'coord-token-3')) {
    throw new Error('Las consultas simultáneas generaron más de una renovación de token.');
  }

  process.stdout.write(
    'Coordinadora token smoke: valid token, expired token, persistence, rejected token and concurrent refresh checks passed.\n',
  );
} finally {
  await prisma.integrationToken.deleteMany({ where: { provider } });
  await app.close();
  await new Promise<void>((resolve, reject) =>
    upstream.close((error) => (error ? reject(error) : resolve())),
  );
}
