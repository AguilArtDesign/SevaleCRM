import '../apps/api/src/config/load-environment.js';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { hashPassword } from 'better-auth/crypto';
import { AppModule } from '../apps/api/src/app.module.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { Role } from '../apps/api/src/generated/prisma/client.js';
import { rolePermissions } from '../packages/permissions/src/index.js';

process.env.BETTER_AUTH_SECRET ||= 'local-marketing-smoke-secret-at-least-32-characters';

function expectStatus(response: Response, status: number, context: string) {
  if (response.status !== status) {
    throw new Error(`${context}: se esperaba ${status} y se recibió ${response.status}.`);
  }
}

type SmsUpstreamRequest = {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  contentType: string | undefined;
  body: {
    messages?: Array<{
      sender?: string;
      destinations?: Array<{ to?: string }>;
      content?: { text?: string; transliteration?: string };
    }>;
    text?: string;
    transliteration?: string;
    options?: { schedule?: { sendAt?: string } };
  } | null;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const smsRequests: SmsUpstreamRequest[] = [];
const smsRequestCount = () => smsRequests.length;

function respondJson(response: ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
}

const smsUpstream = createServer((request: IncomingMessage, response: ServerResponse) => {
  void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as SmsUpstreamRequest['body']) : null;
    smsRequests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      contentType: request.headers['content-type'],
      body,
    });
    if (request.method === 'POST' && request.url === '/sms/1/preview') {
      const text = body?.text ?? '';
      const previews: unknown[] = [
        {
          textPreview: text,
          messageCount: 2,
          charactersRemaining: 17,
          configuration: {},
        },
      ];
      if (body?.transliteration) {
        previews.push({
          textPreview: `sin-tildes:${text}`,
          messageCount: 1,
          charactersRemaining: 101,
          configuration: { transliteration: body.transliteration },
        });
      }
      return respondJson(response, 200, { originalText: text, previews });
    }
    if (request.method !== 'POST' || request.url !== '/sms/3/messages') {
      return respondJson(response, 404, { message: 'not found' });
    }
    const destinations = body?.messages?.[0]?.destinations ?? [];
    return respondJson(response, 200, {
      bulkId: 'bulk-smoke',
      messages: destinations.map((entry, index) => ({
        messageId: `message-${index}`,
        status: {
          groupId: 1,
          groupName: 'PENDING',
          id: 26,
          name: 'PENDING_ACCEPTED',
          description: 'Message sent to next instance',
        },
        destination: entry.to,
      })),
    });
  })().catch(() => respondJson(response, 500, { message: 'mock failure' }));
});
await new Promise<void>((resolve) => smsUpstream.listen(0, '127.0.0.1', resolve));
const smsAddress = smsUpstream.address();
if (!smsAddress || typeof smsAddress === 'string') {
  throw new Error('No se inició el servidor simulado de SMS.');
}
const smsUpstreamUrl = `http://127.0.0.1:${smsAddress.port}`;

const originalSmsUrl = process.env.SMS_SERVICE_API_URL;
const originalSmsKey = process.env.SMS_SERVICE_API_KEY;

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
  logger: false,
});
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');

const prisma = app.get(PrismaService);
const baseUrl = await app.getUrl();
const origin = process.env.FRONTEND_URL || 'http://localhost:5173';
const runId = randomUUID();
const userIds: string[] = [];
const prospectIds: number[] = [];
const customerIds: number[] = [];

async function sessionFor(role: Role): Promise<string> {
  const userId = randomUUID();
  const email = `marketing-${role.toLowerCase()}-${runId}@example.invalid`;
  const password = `S-${randomUUID()}-9a!`;
  await prisma.user.create({
    data: {
      id: userId,
      name: `Marketing Smoke ${role}`,
      email,
      emailVerified: true,
      role,
      active: true,
      accounts: {
        create: {
          id: randomUUID(),
          accountId: userId,
          providerId: 'credential',
          issuer: 'local:credential',
          password: await hashPassword(password),
        },
      },
    },
  });
  userIds.push(userId);
  const login = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      'x-captcha-response': 'XXXX.DUMMY.TOKEN.XXXX',
    },
    body: JSON.stringify({ email, password }),
  });
  expectStatus(login, 200, `Inicio de sesión ${role}`);
  const cookie = login.headers.getSetCookie()[0]?.split(';')[0];
  if (!cookie) throw new Error(`Better Auth no creó la cookie de sesión para ${role}.`);
  return cookie;
}

function api(path: string, cookie?: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
  });
}

try {
  const adminPermissions = rolePermissions.ADMIN as readonly string[];
  const otherRoles = [Role.SUPERVISOR, Role.COMMERCIAL, Role.LOGISTICS];
  if (
    !adminPermissions.includes('marketing.read') ||
    !adminPermissions.includes('marketing.send') ||
    otherRoles.some((role) =>
      (rolePermissions[role] as readonly string[]).some((permission) =>
        permission.startsWith('marketing.'),
      ),
    )
  ) {
    throw new Error('El Panel de SMS debe ser exclusivo de ADMIN mientras está en desarrollo.');
  }

  expectStatus(await api('/api/marketing/sms/status'), 401, 'Consulta anónima del Panel de SMS');
  expectStatus(
    await api('/api/marketing/sms/messages', undefined, {
      method: 'POST',
      body: JSON.stringify({ destinations: ['573044251788'], text: 'Hola' }),
    }),
    401,
    'Envío anónimo de SMS',
  );
  expectStatus(
    await api('/api/marketing/sms/preview', undefined, {
      method: 'POST',
      body: JSON.stringify({ text: 'Hola' }),
    }),
    401,
    'Vista previa anónima de SMS',
  );
  expectStatus(
    await api('/api/marketing/sms/recipients?audience=prospects'),
    401,
    'Destinatarios anónimos de SMS',
  );

  const commercialCookie = await sessionFor(Role.COMMERCIAL);
  expectStatus(
    await api('/api/marketing/sms/status', commercialCookie),
    403,
    'Acceso de un comercial al Panel de SMS',
  );
  expectStatus(
    await api('/api/marketing/sms/messages', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ destinations: ['573044251788'], text: 'Hola' }),
    }),
    403,
    'Envío de SMS por un comercial',
  );
  expectStatus(
    await api('/api/marketing/sms/preview', commercialCookie, {
      method: 'POST',
      body: JSON.stringify({ text: 'Hola' }),
    }),
    403,
    'Vista previa de SMS por un comercial',
  );
  expectStatus(
    await api('/api/marketing/sms/recipients?audience=prospects', commercialCookie),
    403,
    'Destinatarios de SMS por un comercial',
  );

  const adminCookie = await sessionFor(Role.ADMIN);

  const runTag = runId.slice(0, 8);
  const prospectCo = await prisma.prospect.create({
    data: {
      displayName: `SMS ${runTag} Prospecto CO`,
      phone: '+573001112233',
      country: 'CO',
      status: 'NEW',
    },
  });
  const prospectMx = await prisma.prospect.create({
    data: {
      displayName: `SMS ${runTag} Prospecto MX`,
      phone: '+525512345678',
      country: 'MX',
    },
  });
  const prospectNoPhone = await prisma.prospect.create({
    data: { displayName: `SMS ${runTag} Prospecto sin teléfono`, country: 'CO' },
  });
  const prospectConverted = await prisma.prospect.create({
    data: {
      displayName: `SMS ${runTag} Prospecto convertido`,
      phone: '+573001112299',
      country: 'CO',
      status: 'CONVERTED',
    },
  });
  prospectIds.push(prospectCo.id, prospectMx.id, prospectNoPhone.id, prospectConverted.id);
  const customerCo = await prisma.customer.create({
    data: {
      personType: 'PERSON',
      displayName: `SMS ${runTag} Cliente CO`,
      documentType: '13',
      documentNumber: `SMS${runTag}C`,
      fiscalResponsibilities: [],
      phone: '+573001112244',
      country: 'CO',
    },
  });
  const customerNoPhone = await prisma.customer.create({
    data: {
      personType: 'PERSON',
      displayName: `SMS ${runTag} Cliente sin teléfono`,
      documentType: '13',
      documentNumber: `SMS${runTag}N`,
      fiscalResponsibilities: [],
      country: 'CO',
    },
  });
  customerIds.push(customerCo.id, customerNoPhone.id);

  const prospectsResponse = await api(
    `/api/marketing/sms/recipients?audience=prospects&country=CO&search=${runTag}`,
    adminCookie,
  );
  expectStatus(prospectsResponse, 200, 'Destinatarios de prospectos');
  const prospectsList = (await prospectsResponse.json()) as {
    data: Array<{
      id: number;
      displayName: string;
      phone: string;
      country: string | null;
      countryName: string | null;
    }>;
    pagination: { total: number };
  };
  if (
    prospectsList.data.length !== 1 ||
    prospectsList.data[0]?.id !== prospectCo.id ||
    prospectsList.data[0]?.phone !== '+573001112233' ||
    prospectsList.data[0]?.country !== 'CO' ||
    !prospectsList.data[0]?.countryName ||
    prospectsList.pagination.total !== 1
  ) {
    throw new Error('Los destinatarios de prospectos no filtraron teléfono, país ni convertidos.');
  }
  const prospectsMxResponse = await api(
    `/api/marketing/sms/recipients?audience=prospects&country=MX&search=${runTag}`,
    adminCookie,
  );
  expectStatus(prospectsMxResponse, 200, 'Destinatarios de prospectos por país');
  const prospectsMx = (await prospectsMxResponse.json()) as {
    data: Array<{ id: number }>;
  };
  if (prospectsMx.data.length !== 1 || prospectsMx.data[0]?.id !== prospectMx.id) {
    throw new Error('El filtro por país no devolvió los prospectos de México.');
  }

  const customersResponse = await api(
    `/api/marketing/sms/recipients?audience=customers&country=CO&search=${runTag}`,
    adminCookie,
  );
  expectStatus(customersResponse, 200, 'Destinatarios de clientes');
  const customersList = (await customersResponse.json()) as {
    data: Array<{ id: number; phone: string }>;
  };
  if (
    customersList.data.length !== 1 ||
    customersList.data[0]?.id !== customerCo.id ||
    customersList.data[0]?.phone !== '+573001112244'
  ) {
    throw new Error('Los destinatarios de clientes no filtraron por teléfono y país.');
  }
  expectStatus(
    await api('/api/marketing/sms/recipients?audience=otro', adminCookie),
    400,
    'Audiencia inválida de destinatarios',
  );

  process.env.SMS_SERVICE_API_URL = 'https://sms.example.invalid';
  process.env.SMS_SERVICE_API_KEY = 'smoke-sms-key';
  const configuredResponse = await api('/api/marketing/sms/status', adminCookie);
  expectStatus(configuredResponse, 200, 'Estado de SMS configurado');
  const configured = (await configuredResponse.json()) as { configured: boolean };
  if (configured.configured !== true) {
    throw new Error('El Panel de SMS no detectó las variables del servicio configuradas.');
  }

  delete process.env.SMS_SERVICE_API_URL;
  delete process.env.SMS_SERVICE_API_KEY;
  const pendingResponse = await api('/api/marketing/sms/status', adminCookie);
  expectStatus(pendingResponse, 200, 'Estado de SMS sin configurar');
  const pending = (await pendingResponse.json()) as { configured: boolean };
  if (pending.configured !== false) {
    throw new Error('El Panel de SMS no detectó las variables del servicio sin configurar.');
  }

  process.env.SMS_SERVICE_API_URL = smsUpstreamUrl;
  process.env.SMS_SERVICE_API_KEY = 'smoke-sms-key';

  const invalidNumber = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({ destinations: ['no-es-un-numero'], text: 'Hola' }),
  });
  expectStatus(invalidNumber, 400, 'Número inválido');
  if (
    ((await invalidNumber.json()) as { error?: { code?: string } }).error?.code !==
      'SMS_INVALID_DESTINATIONS' ||
    smsRequestCount() !== 0
  ) {
    throw new Error('Un número inválido no se rechazó antes de llamar al proveedor.');
  }

  const emptyText = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({ destinations: ['573044251788'], text: '   ' }),
  });
  expectStatus(emptyText, 400, 'Mensaje vacío');
  if (smsRequestCount() !== 0) throw new Error('Un mensaje vacío llamó al proveedor de SMS.');

  const sendResponse = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      destinations: ['+57 304 425 1788', '573507363779', '3044251788'],
      text: 'Hola desde Onemall',
    }),
  });
  expectStatus(sendResponse, 201, 'Envío de SMS');
  const sent = (await sendResponse.json()) as {
    bulkId: string | null;
    messages: Array<{ destination: string; messageId: string | null }>;
  };
  const upstream = smsRequests[0];
  const outbound = upstream?.body?.messages?.[0];
  if (
    sent.bulkId !== 'bulk-smoke' ||
    sent.messages.map((message) => message.destination).join(',') !== '573044251788,573507363779' ||
    smsRequestCount() !== 1 ||
    upstream?.method !== 'POST' ||
    upstream.url !== '/sms/3/messages' ||
    upstream.authorization !== 'App smoke-sms-key' ||
    !upstream.contentType?.includes('application/json') ||
    outbound?.sender !== 'Onemall' ||
    outbound.destinations?.map((entry) => entry.to).join(',') !== '573044251788,573507363779' ||
    outbound.content?.text !== 'Hola desde Onemall' ||
    outbound.content.transliteration !== 'CENTRAL_EUROPEAN' ||
    upstream.body?.options !== undefined
  ) {
    throw new Error('El envío de SMS no usó el contrato esperado o no deduplicó los destinos.');
  }

  const emptyPreview = await api('/api/marketing/sms/preview', adminCookie, {
    method: 'POST',
    body: JSON.stringify({ text: '   ' }),
  });
  expectStatus(emptyPreview, 400, 'Vista previa vacía');
  if (smsRequestCount() !== 1) throw new Error('Una vista previa vacía llamó al proveedor.');

  const previewText = 'Veamos cuántos caracteres quedan sin usar.';
  const previewResponse = await api('/api/marketing/sms/preview', adminCookie, {
    method: 'POST',
    body: JSON.stringify({ text: previewText }),
  });
  expectStatus(previewResponse, 201, 'Vista previa de SMS');
  const preview = (await previewResponse.json()) as {
    originalText: string;
    textPreview: string;
    messageCount: number;
    charactersRemaining: number;
  };
  const previewRequest = smsRequests.at(-1);
  if (
    preview.originalText !== previewText ||
    preview.textPreview !== `sin-tildes:${previewText}` ||
    preview.messageCount !== 1 ||
    preview.charactersRemaining !== 101 ||
    smsRequestCount() !== 2 ||
    previewRequest?.method !== 'POST' ||
    previewRequest.url !== '/sms/1/preview' ||
    previewRequest.authorization !== 'App smoke-sms-key' ||
    !previewRequest.contentType?.includes('application/json') ||
    previewRequest.body?.text !== previewText ||
    previewRequest.body.transliteration !== 'CENTRAL_EUROPEAN'
  ) {
    throw new Error('La vista previa de SMS no usó el contrato esperado del proveedor.');
  }

  const scheduledIso = new Date(Date.now() + 2 * MS_PER_DAY).toISOString();
  const scheduledResponse = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      destinations: ['573044251788'],
      text: 'Recordatorio',
      sendAt: scheduledIso,
    }),
  });
  expectStatus(scheduledResponse, 201, 'Envío programado de SMS');
  const scheduledRequest = smsRequests.at(-1);
  const scheduledOutbound = scheduledRequest?.body?.messages?.[0];
  if (
    smsRequestCount() !== 3 ||
    scheduledRequest?.body?.options?.schedule?.sendAt !== scheduledIso ||
    scheduledOutbound?.content?.text !== 'Recordatorio' ||
    scheduledOutbound.content.transliteration !== 'CENTRAL_EUROPEAN'
  ) {
    throw new Error('El envío programado no incluyó options.schedule.sendAt.');
  }

  const pastSchedule = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      destinations: ['573044251788'],
      text: 'Ayer',
      sendAt: new Date(Date.now() - 60_000).toISOString(),
    }),
  });
  expectStatus(pastSchedule, 400, 'Envío programado en el pasado');
  if (smsRequestCount() !== 3) throw new Error('Una fecha pasada llamó al proveedor de SMS.');

  const tooFarSchedule = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      destinations: ['573044251788'],
      text: 'Lejos',
      sendAt: new Date(Date.now() + 181 * MS_PER_DAY).toISOString(),
    }),
  });
  expectStatus(tooFarSchedule, 400, 'Envío programado a más de 180 días');
  if (smsRequestCount() !== 3) {
    throw new Error('Una fecha mayor a 180 días llamó al proveedor de SMS.');
  }

  const invalidSchedule = await api('/api/marketing/sms/messages', adminCookie, {
    method: 'POST',
    body: JSON.stringify({
      destinations: ['573044251788'],
      text: 'Mala fecha',
      sendAt: 'no-es-fecha',
    }),
  });
  expectStatus(invalidSchedule, 400, 'Envío programado con fecha inválida');
  if (smsRequestCount() !== 3) throw new Error('Una fecha inválida llamó al proveedor de SMS.');

  process.stdout.write(
    'Marketing smoke: marketing.read/send solo para ADMIN, estado de credenciales, destinatarios de prospectos/clientes con país y búsqueda, validación de destinos, vista previa, envío de SMS con transliteración (CENTRAL_EUROPEAN) y programación con sendAt OK.\n',
  );
} finally {
  if (originalSmsUrl === undefined) delete process.env.SMS_SERVICE_API_URL;
  else process.env.SMS_SERVICE_API_URL = originalSmsUrl;
  if (originalSmsKey === undefined) delete process.env.SMS_SERVICE_API_KEY;
  else process.env.SMS_SERVICE_API_KEY = originalSmsKey;
  if (customerIds.length > 0) {
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  }
  if (prospectIds.length > 0) {
    await prisma.prospect.deleteMany({ where: { id: { in: prospectIds } } });
  }
  if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
  await new Promise<void>((resolve, reject) =>
    smsUpstream.close((error) => (error ? reject(error) : resolve())),
  );
}
