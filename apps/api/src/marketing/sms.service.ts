import { BadRequestException, Injectable } from '@nestjs/common';
import type { SmsSendInput } from '@sevale/validation';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import {
  integrationPost,
  integrationUrl,
  invalidIntegrationResponse,
  requireIntegrationValue,
} from '../integrations/integration-http.js';

/** Remitente aprobado en el servicio de mensajería. */
const SMS_SENDER = 'Onemall';
/** Tope de destinos por envío: el proveedor admite varios, pero un lote enorme se manda por partes. */
export const SMS_MAX_DESTINATIONS = 1_000;
/**
 * Transliteración fija de todos los mensajes: deja el texto en GSM-7 sin tildes para que cada SMS
 * rinda hasta 160 caracteres en lugar de 70 en Unicode. Conserva ñ, ¿, ¡ y ü.
 */
export const SMS_TRANSLITERATION = 'CENTRAL_EUROPEAN';

type UnknownRecord = Record<string, unknown>;

export type SmsMessageStatus = {
  groupName: string | null;
  name: string | null;
  description: string | null;
};

export type SmsDestinationResult = {
  destination: string;
  messageId: string | null;
  status: SmsMessageStatus;
};

export type SmsSendResult = {
  bulkId: string | null;
  messages: SmsDestinationResult[];
};

export type SmsPreviewResult = {
  originalText: string;
  textPreview: string;
  messageCount: number;
  charactersRemaining: number;
};

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Deja el teléfono en el formato que exige el proveedor: solo dígitos con indicativo de país, sin
 * `+` (por ejemplo `573044251788`). Acepta `+57…`, `57…` y el número nacional de 10 dígitos, que se
 * interpreta como colombiano. Un número que no existe se rechaza en vez de mandar el SMS a otra
 * persona.
 */
export function normalizeSmsDestination(raw: string): string | null {
  const compact = raw.trim().replace(/[\s().-]/g, '');
  if (!compact) return null;
  const digits = compact.replace(/\D/g, '');
  if (!digits || /^0+$/.test(digits) || digits.length > 15) return null;
  const parsed = compact.startsWith('+')
    ? parsePhoneNumberFromString(compact)
    : digits.length === 10
      ? parsePhoneNumberFromString(digits, 'CO')
      : parsePhoneNumberFromString(`+${digits}`);
  if (!parsed?.isValid()) return null;
  return parsed.number.replace(/^\+/, '');
}

function invalidDestinations(raw: string[]): BadRequestException {
  const shown = raw.slice(0, 5).join(', ');
  const extra = raw.length > 5 ? ` y ${raw.length - 5} más` : '';
  return new BadRequestException({
    success: false,
    error: {
      code: 'SMS_INVALID_DESTINATIONS',
      message: `Estos números no son válidos: ${shown}${extra}. Usa el formato internacional, por ejemplo +573001234567.`,
    },
  });
}

function parseStatus(value: unknown): SmsMessageStatus {
  if (!isRecord(value)) return { groupName: null, name: null, description: null };
  return {
    groupName: optionalText(value.groupName),
    name: optionalText(value.name),
    description: optionalText(value.description),
  };
}

function parseResponse(payload: unknown): SmsSendResult {
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    throw invalidIntegrationResponse('SMS');
  }
  const messages = payload.messages.filter(isRecord).map((entry) => ({
    destination: optionalText(entry.destination) ?? '',
    messageId: optionalText(entry.messageId),
    status: parseStatus(entry.status),
  }));
  return {
    bulkId: optionalText(payload.bulkId),
    messages,
  };
}

function isTransliteratedPreview(configuration: unknown): boolean {
  return isRecord(configuration) && configuration.transliteration === SMS_TRANSLITERATION;
}

/**
 * El proveedor responde con el escenario por defecto (`configuration: {}`) y otro con la
 * transliteración pedida. Se usa el transliterado: es el texto sin tildes que se envía y el que
 * tiene el conteo real.
 */
function parsePreviewResponse(payload: unknown): SmsPreviewResult {
  if (!isRecord(payload) || !Array.isArray(payload.previews)) {
    throw invalidIntegrationResponse('SMS');
  }
  const previews = payload.previews.filter(isRecord);
  const preview = previews.find((entry) => isTransliteratedPreview(entry.configuration));
  if (
    !preview ||
    typeof preview.textPreview !== 'string' ||
    typeof preview.messageCount !== 'number' ||
    !Number.isFinite(preview.messageCount) ||
    typeof preview.charactersRemaining !== 'number' ||
    !Number.isFinite(preview.charactersRemaining)
  ) {
    throw invalidIntegrationResponse('SMS');
  }
  return {
    originalText: optionalText(payload.originalText) ?? preview.textPreview,
    textPreview: preview.textPreview,
    messageCount: preview.messageCount,
    charactersRemaining: preview.charactersRemaining,
  };
}

@Injectable()
export class SmsService {
  private credentials() {
    const baseUrl = requireIntegrationValue('SMS_SERVICE_API_URL', 'SMS');
    const apiKey = requireIntegrationValue('SMS_SERVICE_API_KEY', 'SMS');
    return { baseUrl, headers: { Authorization: `App ${apiKey}` } };
  }

  /**
   * Vista previa del texto en el proveedor: cuántos SMS ocupa, cuántos caracteres quedan libres y
   * el texto sin tildes tal como se enviará. Es una consulta de lectura y no gasta créditos.
   */
  async previewMessage(text: string): Promise<SmsPreviewResult> {
    const { baseUrl, headers } = this.credentials();
    const payload = await integrationPost(
      integrationUrl(baseUrl, 'sms/1/preview'),
      headers,
      { text, transliteration: SMS_TRANSLITERATION },
      'SMS',
      {
        timeoutMs: 10_000,
        // El texto del mensaje no se guarda en el panel de logs.
        confidential: true,
      },
    );
    return parsePreviewResponse(payload);
  }

  /**
   * Envía un texto a uno o varios destinos en una sola petición, siempre con la transliteración fija
   * para que llegue sin tildes. No se reintenta: un POST repetido podría enviar el SMS dos veces y
   * gastar dos créditos.
   */
  async sendMessage(input: SmsSendInput): Promise<SmsSendResult> {
    const normalized: string[] = [];
    const invalids: string[] = [];
    for (const raw of input.destinations) {
      const destination = normalizeSmsDestination(raw);
      if (!destination) {
        invalids.push(raw.trim());
      } else if (!normalized.includes(destination)) {
        normalized.push(destination);
      }
    }
    if (invalids.length > 0) throw invalidDestinations(invalids);
    if (normalized.length === 0) throw invalidDestinations(input.destinations);
    if (normalized.length > SMS_MAX_DESTINATIONS) {
      throw new BadRequestException({
        success: false,
        error: {
          code: 'SMS_TOO_MANY_DESTINATIONS',
          message: `Puedes enviar a máximo ${SMS_MAX_DESTINATIONS} destinatarios por vez.`,
        },
      });
    }

    const body: Record<string, unknown> = {
      messages: [
        {
          sender: SMS_SENDER,
          destinations: normalized.map((to) => ({ to })),
          content: { text: input.text, transliteration: SMS_TRANSLITERATION },
        },
      ],
    };
    if (input.sendAt) {
      body.options = { schedule: { sendAt: input.sendAt.toISOString() } };
    }

    const { baseUrl, headers } = this.credentials();
    const payload = await integrationPost(
      integrationUrl(baseUrl, 'sms/3/messages'),
      headers,
      body,
      'SMS',
      {
        timeoutMs: 20_000,
        // El cuerpo lleva teléfonos de clientes y el texto del mensaje: no debe quedar en el panel de
        // logs. El registro conserva estado, duración y ruta, pero no los cuerpos.
        confidential: true,
      },
    );
    return parseResponse(payload);
  }
}
