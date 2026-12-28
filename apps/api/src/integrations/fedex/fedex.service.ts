import { Injectable } from '@nestjs/common';
import { parseBogotaDateTime } from '@sevale/shared';
import type {
  CarrierTracking,
  CarrierTrackingEvent,
  CarrierTrackingEventKind,
} from '../../common/carrier-tracking.js';
import {
  IntegrationAuthenticationException,
  integrationPost,
  integrationUrl,
  invalidIntegrationResponse,
} from '../integration-http.js';
import { fedexConfig } from './fedex-config.js';
import { FedexTokenService } from './fedex-token.service.js';

type UnknownRecord = Record<string, unknown>;

/**
 * FedEx devuelve los textos de estado y de cada escaneo en el idioma de `X-locale`. La petición
 * usa `es_CO`, el español de Colombia de la cuenta.
 */
const FEDEX_LOCALE = 'es_CO';

/**
 * Códigos de FedEx que cierran el recorrido de la guía. Sus textos localizados no siempre coinciden
 * con los de `TERMINAL_TRACKING_STATUSES` (el estado de entrega puede venir como «Tenemos…» o una
 * frase distinta), así que se normalizan a la etiqueta que el CRM ya reconoce como final.
 */
const DELIVERED_STATUS_CODE = 'DL';
const DELIVERED_LABEL = 'Entregado';

/** Código de FedEx para una excepción de entrega: se muestra como novedad de advertencia. */
const DELIVERY_EXCEPTION_CODE = 'DE';

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Las fechas de FedEx llegan con el huso del lugar del escaneo (`2026-12-21T11:32:00-05:00`). Si
 * vinieran sin huso, se asumen en hora de Colombia como las demás transportadoras locales.
 */
function parseFedexMoment(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/u.test(raw)) {
    const moment = Date.parse(raw);
    return Number.isNaN(moment) ? null : new Date(moment).toISOString();
  }
  const parsed = parseBogotaDateTime(raw.replace(' ', 'T'));
  return parsed ? parsed.toISOString() : null;
}

function addressLabel(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const city = text(value.city);
  const state = text(value.stateOrProvinceCode);
  if (city && state) return `${city}(${state})`;
  return city || state || text(value.countryCode) || null;
}

function locationLabel(value: unknown): string | null {
  return isRecord(value) ? addressLabel(value.address) : null;
}

function scanEvents(entries: unknown): CarrierTrackingEvent[] {
  if (!Array.isArray(entries)) return [];
  const events: CarrierTrackingEvent[] = [];
  entries.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const description =
      text(entry.eventDescription) || text(entry.derivedStatus) || text(entry.eventType);
    if (!description) return;
    const eventCode = text(entry.eventType).toUpperCase();
    const derivedCode = text(entry.derivedStatusCode).toUpperCase();
    const kind: CarrierTrackingEventKind =
      eventCode === DELIVERY_EXCEPTION_CODE || derivedCode === DELIVERY_EXCEPTION_CODE
        ? 'NOVEDAD'
        : 'STATUS';
    events.push({
      id: `scan-${index}`,
      kind,
      description,
      occurredAt: parseFedexMoment(entry.date),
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

function findTrackResult(payload: unknown, requestedGuide: string): UnknownRecord | null {
  if (!isRecord(payload)) throw invalidIntegrationResponse('FedEx');
  const output = payload.output;
  // FedEx responde solo `{ transactionId }` cuando el número de guía ni siquiera tiene un formato
  // válido; para una guía con formato válida pero desconocida trae `completeTrackResults` con un
  // `error` en el resultado. Ambos casos significan que no hay rastreo que mostrar.
  if (!isRecord(output) || !Array.isArray(output.completeTrackResults)) return null;
  const entries = output.completeTrackResults.filter(isRecord);
  const entry =
    entries.find((item) => text(item.trackingNumber) === requestedGuide) ?? entries[0] ?? null;
  if (!entry) return null;
  const results = Array.isArray(entry.trackResults) ? entry.trackResults.filter(isRecord) : [];
  const result =
    results.find((item) => {
      const info = isRecord(item.trackingNumberInfo) ? item.trackingNumberInfo : null;
      return info !== null && text(info.trackingNumber) === requestedGuide;
    }) ??
    results[0] ??
    null;
  if (!result || isRecord(result.error)) return null;
  return result;
}

function normalizeGuide(payload: unknown, requestedGuide: string): CarrierTracking | null {
  const result = findTrackResult(payload, requestedGuide);
  if (!result) return null;

  const latest = isRecord(result.latestStatusDetail) ? result.latestStatusDetail : null;
  const statusCode = latest ? text(latest.code).toUpperCase() : '';
  const currentStatus =
    statusCode === DELIVERED_STATUS_CODE
      ? DELIVERED_LABEL
      : latest
        ? text(latest.statusByLocale) || text(latest.description) || null
        : null;
  const events = newestFirst(scanEvents(result.scanEvents));
  if (!currentStatus && events.length === 0) return null;

  return {
    currentStatus,
    currentStatusId: null,
    origin:
      locationLabel(result.shipperInformation) ?? locationLabel(result.originLocation) ?? null,
    destination:
      locationLabel(result.recipientInformation) ??
      locationLabel(result.destinationLocation) ??
      null,
    events,
  };
}

/**
 * Rastreo de FedEx. Igual que Coordinadora, expone lo que necesita el modal de Novedades del envío:
 * estado actual, origen y destino, y los escaneos de la guía como eventos de la línea de tiempo.
 */
@Injectable()
export class FedexService {
  constructor(private readonly tokenService: FedexTokenService) {}

  /**
   * Consulta una guía en `POST /track/v1/trackingnumbers`. Devuelve `null` cuando FedEx no
   * reconoce la guía (`TRACKING.TRACKINGNUMBER.NOTFOUND`) o responde sin resultados.
   */
  async trackGuide(guide: string): Promise<CarrierTracking | null> {
    return this.withAuthenticationRetry((token) => this.requestTracking(guide, token));
  }

  private async requestTracking(guide: string, token: string): Promise<CarrierTracking | null> {
    const config = fedexConfig();
    const payload = await integrationPost(
      integrationUrl(config.baseUrl, 'track/v1/trackingnumbers'),
      { Authorization: `Bearer ${token}`, 'X-locale': FEDEX_LOCALE },
      {
        includeDetailedScans: true,
        trackingInfo: [{ trackingNumberInfo: { trackingNumber: guide } }],
      },
      'FedEx',
    );
    return normalizeGuide(payload, guide);
  }

  /** Igual que Siigo y Coordinadora: ante un 401 se renueva el token una sola vez y se repite. */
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
