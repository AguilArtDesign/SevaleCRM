import { Injectable } from '@nestjs/common';
import { parseBogotaDateTime } from '@sevale/shared';
import type { CarrierTracking, CarrierTrackingEvent } from '../../common/carrier-tracking.js';
import {
  IntegrationAuthenticationException,
  integrationPost,
  integrationUrl,
  invalidIntegrationResponse,
} from '../integration-http.js';
import { coordinadoraConfig } from './coordinadora-config.js';
import { CoordinadoraTokenService } from './coordinadora-token.service.js';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function integer(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/**
 * `estado[].fecha_estado` viene como `DD/MM/YYYY` y `hora_estado` como `HH:mm`, en hora de
 * Colombia. Se arma `YYYY-MM-DDTHH:mm:00` y `parseBogotaDateTime` le aplica el huso local.
 */
function parseStateMoment(dateValue: unknown, timeValue: unknown): string | null {
  const date = text(dateValue);
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date);
  if (!match) return null;
  const [, day, month, year] = match;
  const time = /^\d{2}:\d{2}$/.test(text(timeValue)) ? text(timeValue) : '00:00';
  const parsed = parseBogotaDateTime(`${year}-${month}-${day}T${time}:00`);
  return parsed ? parsed.toISOString() : null;
}

/** Las fechas de `novedad` llegan como `YYYY-MM-DD HH:mm:ss`, también en hora de Colombia. */
function parseNoveltyMoment(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = parseBogotaDateTime(raw.replace(' ', 'T'));
  return parsed ? parsed.toISOString() : null;
}

function stateEvents(entries: unknown): CarrierTrackingEvent[] {
  if (!Array.isArray(entries)) return [];
  const events: CarrierTrackingEvent[] = [];
  entries.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const description = text(entry.nombre_estado);
    if (!description) return;
    events.push({
      // El mismo `id_estado` puede repetirse en momentos distintos (p. ej. dos «En Distribución»),
      // así que la posición dentro de la respuesta es la que da una clave única.
      id: `estado-${index}`,
      kind: 'STATUS',
      description,
      occurredAt: parseStateMoment(entry.fecha_estado, entry.hora_estado),
    });
  });
  return events;
}

function noveltyEvents(entries: unknown): CarrierTrackingEvent[] {
  if (!Array.isArray(entries)) return [];
  const events: CarrierTrackingEvent[] = [];
  entries.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const description = text(entry.descripcion_novedad);
    if (!description) return;
    const occurredAt =
      parseNoveltyMoment(entry.fecha_hora_registro) ??
      parseNoveltyMoment(entry.fecha_hora_solucion) ??
      parseNoveltyMoment(entry.fecha_hora_aprobacion) ??
      parseNoveltyMoment(entry.fecha_hora_reporte);
    events.push({
      id: `novedad-${index}`,
      kind: 'NOVEDAD',
      description,
      occurredAt,
    });
  });
  return events;
}

function momentValue(event: CarrierTrackingEvent): number {
  return event.occurredAt ? Date.parse(event.occurredAt) : Number.NEGATIVE_INFINITY;
}

/** Del más reciente al más antiguo; los eventos sin fecha quedan al final. */
function newestFirst(events: CarrierTrackingEvent[]): CarrierTrackingEvent[] {
  return events.sort((a, b) => momentValue(b) - momentValue(a));
}

function normalizeGuide(payload: unknown, requestedGuide: string): CarrierTracking | null {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    throw invalidIntegrationResponse('Coordinadora');
  }
  const consulted = payload.data.guias_consultadas;
  if (!Array.isArray(consulted)) {
    // Si la guía no existe Coordinadora la pone en `guias_incorrectas`, pero `guias_consultadas`
    // sigue viniendo como arreglo. Sin ese arreglo la respuesta no es reconocible.
    throw invalidIntegrationResponse('Coordinadora');
  }
  const guide = consulted.filter(isRecord).find((entry) => text(entry.guia) === requestedGuide);
  if (!guide) return null;

  const events = newestFirst([...stateEvents(guide.estado), ...noveltyEvents(guide.novedad)]);
  return {
    currentStatus: text(guide.estado_actual) || null,
    currentStatusId: integer(guide.id_estado_actual),
    origin: text(guide.origen) || null,
    destination: text(guide.destino) || null,
    events,
  };
}

/**
 * Rastreo de Coordinadora. Solo expone lo que necesita el modal de Novedades del envío:
 * `estado_actual`, la cadena de `estado` y las `novedad` reportadas por la transportadora.
 */
@Injectable()
export class CoordinadoraService {
  constructor(private readonly tokenService: CoordinadoraTokenService) {}

  /**
   * Consulta una guía. Devuelve `null` cuando Coordinadora no la reconoce: responde `403
   * BAD_MESSAGE` si la guía no es válida para el NIT de la cuenta, o la lista en `guias_incorrectas`
   * / la omite en `guias_consultadas`.
   */
  async trackGuide(guide: string): Promise<CarrierTracking | null> {
    return this.withAuthenticationRetry((token) => this.requestTracking(guide, token));
  }

  private async requestTracking(guide: string, token: string): Promise<CarrierTracking | null> {
    const config = coordinadoraConfig();
    try {
      const payload = await integrationPost(
        integrationUrl(config.baseUrl, 'clientes-tracking/mio'),
        { Authorization: `Bearer ${token}` },
        { guias: [guide] },
        'Coordinadora',
      );
      return normalizeGuide(payload, guide);
    } catch (error) {
      // Un 403 con `BAD_MESSAGE` es una guía inexistente o ajena a la cuenta, no un token vencido:
      // no se renueva nada y la guía simplemente queda sin rastreo.
      if (
        error instanceof IntegrationAuthenticationException &&
        error.providerCode === 'BAD_MESSAGE'
      ) {
        return null;
      }
      throw error;
    }
  }

  /** Igual que Siigo: ante un 401 se renueva el token una sola vez y se repite la consulta. */
  private async withAuthenticationRetry<T>(request: (token: string) => Promise<T>): Promise<T> {
    const token = await this.tokenService.getAccessToken();
    try {
      return await request(token);
    } catch (error) {
      if (!(error instanceof IntegrationAuthenticationException)) throw error;
      const renewedToken = await this.tokenService.refreshAccessToken(token);
      return request(renewedToken);
    }
  }
}
