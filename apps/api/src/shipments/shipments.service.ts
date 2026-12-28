import { Injectable, NotFoundException } from '@nestjs/common';
import { isUntrackedDispatch } from '@sevale/shared';
import type { ShipmentListQuery } from '@sevale/validation';
import type {
  CarrierTracking,
  CarrierTrackingEvent,
  ShipmentCarrierTracking,
} from '../common/carrier-tracking.js';
import { CoordinadoraService } from '../integrations/coordinadora/coordinadora.service.js';
import { FedexService } from '../integrations/fedex/fedex.service.js';
import { ShipmentsRepository } from './shipments.repository.js';

/** Vigencia del snapshot: en tránsito no se consulta la transportadora más de una vez cada 5 min. */
const TRACKING_TTL_MS = 5 * 60 * 1000;

/**
 * Estados que cierran el recorrido de la guía: después de ellos no se consulta la transportadora
 * salvo que el usuario pulse «Actualizar». Se comparan sin mayúsculas ni tildes.
 */
const TERMINAL_TRACKING_STATUSES = new Set([
  'entregada',
  'entregado',
  'devuelta',
  'devuelto',
  'rechazada',
  'rechazado',
  'cancelada',
  'cancelado',
]);

type TrackingSnapshot = {
  guide: string;
  currentStatus: string | null;
  currentStatusId: number | null;
  origin: string | null;
  destination: string | null;
  events: CarrierTrackingEvent[];
};

const normalizeCarrierName = (value: string) =>
  value
    .trim()
    .toLocaleLowerCase('es')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

function isTerminalTrackingStatus(status: string | null): boolean {
  return status !== null && TERMINAL_TRACKING_STATUSES.has(normalizeCarrierName(status));
}

/**
 * Firma estable de los eventos para comparar el snapshot. No basta `JSON.stringify` del arreglo:
 * MySQL normaliza las columnas JSON y reordena las claves de cada objeto, así que dos rastreos
 * idénticos podrían serializarse distinto. Se toman solo los campos conocidos en orden fijo.
 */
function eventsSignature(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  return JSON.stringify(
    value.map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const event = entry as Record<string, unknown>;
      return [event.id, event.kind, event.description, event.occurredAt];
    }),
  );
}

/** ¿El rastreo recién consultado es igual al snapshot guardado? */
function sameTracking(
  stored: Omit<TrackingSnapshot, 'events'> & { events: unknown },
  next: TrackingSnapshot,
): boolean {
  const storedEvents = eventsSignature(stored.events);
  return (
    stored.guide === next.guide &&
    stored.currentStatus === next.currentStatus &&
    stored.currentStatusId === next.currentStatusId &&
    stored.origin === next.origin &&
    stored.destination === next.destination &&
    storedEvents !== null &&
    storedEvents === eventsSignature(next.events)
  );
}

function unavailable(
  carrier: string | null,
  trackingNumber: string | null,
  reason: Extract<ShipmentCarrierTracking, { available: false }>['reason'],
  message: string,
): ShipmentCarrierTracking {
  return { available: false, carrier, trackingNumber, reason, message };
}

/**
 * Filas del panel de Envíos. El envío se aplana a lo que la tabla necesita: la guía y la
 * transportadora son una sola por operación, mientras la sincronización es por tienda, así que van
 * por separado y el panel decide cómo mostrarlas.
 */
@Injectable()
export class ShipmentsService {
  constructor(
    private readonly shipments: ShipmentsRepository,
    private readonly coordinadora: CoordinadoraService,
    private readonly fedex: FedexService,
  ) {}

  async list(query: ShipmentListQuery) {
    const [[rows, total], pending] = await Promise.all([
      this.shipments.list(query),
      this.shipments.pendingCount(),
    ]);

    return {
      data: rows.map((operation) => ({
        operationId: operation.id,
        operationCode: operation.operationCode,
        currency: operation.currency,
        total: operation.total.toFixed(2),
        createdAt: operation.createdAt.toISOString(),
        updatedAt: operation.updatedAt.toISOString(),
        customer: {
          id: operation.customer.id,
          displayName: operation.customer.displayName,
          personType: operation.customer.personType,
          documentType: operation.customer.documentType,
          documentNumber: operation.customer.documentNumber,
          email: operation.customer.email,
        },
        stores: operation.orders.map(({ store }) => store),
        quotation: operation.siigoQuotation?.name
          ? {
              name: operation.siigoQuotation.name,
              number: operation.siigoQuotation.number,
              url: operation.siigoQuotation.url,
            }
          : null,
        shipment: operation.shipment
          ? {
              carrier: operation.shipment.carrier,
              trackingNumber: operation.shipment.trackingNumber,
              status: operation.shipment.status,
              notifiedAt: operation.shipment.notifiedAt?.toISOString() ?? null,
              updatedAt: operation.shipment.updatedAt.toISOString(),
              syncs: operation.shipment.storeSyncs.map((sync) => ({
                store: sync.store,
                syncStatus: sync.syncStatus,
                errorMessage: sync.lastSyncErrorMessage,
              })),
              lastEvent: operation.shipment.events[0]
                ? {
                    status: operation.shipment.events[0].status,
                    note: operation.shipment.events[0].note,
                    createdAt: operation.shipment.events[0].createdAt.toISOString(),
                    author: operation.shipment.events[0].createdBy?.name ?? null,
                  }
                : null,
            }
          : null,
      })),
      // Los que todavía no tienen guía: es la cola de trabajo de logística.
      pending,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  /** Bitácora del envío. La operación existe o no existe: no hay un «envío» suelto que consultar. */
  async history(operationId: number) {
    const operation = await this.shipments.history(operationId);
    if (!operation) throw new NotFoundException('El envío no existe.');

    return {
      operationId: operation.id,
      operationCode: operation.operationCode,
      shipment: operation.shipment
        ? {
            carrier: operation.shipment.carrier,
            trackingNumber: operation.shipment.trackingNumber,
            status: operation.shipment.status,
            updatedAt: operation.shipment.updatedAt.toISOString(),
            syncs: operation.shipment.storeSyncs.map((sync) => ({
              store: sync.store,
              syncStatus: sync.syncStatus,
              errorMessage: sync.lastSyncErrorMessage,
            })),
            events: operation.shipment.events.map((event) => ({
              id: event.id,
              status: event.status,
              note: event.note,
              createdAt: event.createdAt.toISOString(),
              author: event.createdBy?.name ?? null,
            })),
          }
        : null,
    };
  }

  /**
   * Rastreo de la transportadora para la guía del envío, con snapshot en `shipment_tracking`.
   *
   * Mientras el envío está en tránsito se consulta al abrir el modal si el snapshot tiene más de
   * `TRACKING_TTL_MS`; en estado final se devuelve el snapshot sin consultar, salvo `refresh`. Cada
   * consulta exitosa actualiza `checked_at`, pero el snapshot solo se reescribe cuando el estado o
   * los eventos cambian de verdad (`changed_at`). Si la API falla y hay snapshot, se devuelve el
   * último guardado con un aviso. Una transportadora sin integración, un envío sin guía o una guía
   * que el proveedor no reconoce devuelven `available: false` con el motivo.
   */
  async tracking(operationId: number, refresh = false): Promise<ShipmentCarrierTracking> {
    const operation = await this.shipments.trackingTarget(operationId);
    if (!operation) throw new NotFoundException('El envío no existe.');

    const carrier = operation.shipment?.carrier ?? null;
    const trackingNumber = operation.shipment?.trackingNumber?.trim() || null;
    if (!carrier) {
      return unavailable(
        carrier,
        trackingNumber,
        'NO_SHIPMENT',
        'El envío todavía no tiene transportadora.',
      );
    }
    if (isUntrackedDispatch(carrier)) {
      return unavailable(
        carrier,
        trackingNumber,
        'UNSUPPORTED_CARRIER',
        `${carrier} no tiene número de guía ni rastreo con transportadora.`,
      );
    }
    if (!trackingNumber) {
      return unavailable(carrier, null, 'NO_GUIDE', 'El envío todavía no tiene número de guía.');
    }

    const tracker = this.trackerFor(carrier);
    if (!tracker) {
      return unavailable(
        carrier,
        trackingNumber,
        'UNSUPPORTED_CARRIER',
        `El rastreo automático todavía no está disponible para ${carrier}.`,
      );
    }

    const shipment = operation.shipment;
    if (!shipment)
      return unavailable(carrier, trackingNumber, 'NO_SHIPMENT', 'El envío no existe.');

    // Un snapshot de otra guía ya no sirve: logística cambió el número y hay que consultar de nuevo.
    const storedRow = shipment.tracking?.guide === trackingNumber ? shipment.tracking : null;
    const stored: TrackingSnapshot | null = storedRow
      ? {
          guide: storedRow.guide,
          currentStatus: storedRow.currentStatus,
          currentStatusId: storedRow.currentStatusId,
          origin: storedRow.origin,
          destination: storedRow.destination,
          events: Array.isArray(storedRow.events)
            ? (storedRow.events as unknown as CarrierTrackingEvent[])
            : [],
        }
      : null;

    const snapshotResponse = (
      snapshot: TrackingSnapshot,
      checkedAt: Date,
      changedAt: Date,
      cached: boolean,
      warning: string | null,
    ): ShipmentCarrierTracking => ({
      available: true,
      carrier,
      trackingNumber,
      currentStatus: snapshot.currentStatus,
      currentStatusId: snapshot.currentStatusId,
      origin: snapshot.origin,
      destination: snapshot.destination,
      events: snapshot.events,
      checkedAt: checkedAt.toISOString(),
      changedAt: changedAt.toISOString(),
      cached,
      warning,
    });

    const now = new Date();
    const fresh =
      storedRow !== null && now.getTime() - storedRow.checkedAt.getTime() < TRACKING_TTL_MS;
    const terminal = stored !== null && isTerminalTrackingStatus(stored.currentStatus);
    if (stored && storedRow && !refresh && (fresh || terminal)) {
      return snapshotResponse(stored, storedRow.checkedAt, storedRow.changedAt, true, null);
    }

    let tracking: CarrierTracking | null;
    try {
      tracking = await tracker(trackingNumber);
    } catch (error) {
      if (stored && storedRow) {
        return snapshotResponse(
          stored,
          storedRow.checkedAt,
          storedRow.changedAt,
          true,
          `No pudimos actualizar el rastreo con ${carrier}; se muestra el último guardado.`,
        );
      }
      throw error;
    }

    if (!tracking) {
      return unavailable(
        carrier,
        trackingNumber,
        'NOT_FOUND',
        `${carrier} no devolvió información de rastreo para la guía ${trackingNumber}.`,
      );
    }

    const next: TrackingSnapshot = {
      guide: trackingNumber,
      currentStatus: tracking.currentStatus,
      currentStatusId: tracking.currentStatusId,
      origin: tracking.origin,
      destination: tracking.destination,
      events: tracking.events,
    };
    if (stored && storedRow && sameTracking(stored, next)) {
      await this.shipments.touchTrackingCheckedAt(shipment.id, now);
      return snapshotResponse(next, now, storedRow.changedAt, false, null);
    }
    await this.shipments.saveTrackingSnapshot(shipment.id, next, now);
    return snapshotResponse(next, now, now, false, null);
  }

  /** Proveedor de rastreo según la transportadora; las demás se suman aquí. */
  private trackerFor(carrier: string): ((guide: string) => Promise<CarrierTracking | null>) | null {
    const normalized = normalizeCarrierName(carrier);
    if (normalized === 'coordinadora') {
      return (guide) => this.coordinadora.trackGuide(guide);
    }
    if (normalized === 'fedex') {
      return (guide) => this.fedex.trackGuide(guide);
    }
    return null;
  }

  async addNote(operationId: number, note: string, createdByUserId: string) {
    const event = await this.shipments.addNote(operationId, note, createdByUserId);
    if (!event) {
      throw new NotFoundException(
        'La operación todavía no tiene guía asignada, así que no admite novedades.',
      );
    }
    return {
      id: event.id,
      status: event.status,
      note: event.note,
      createdAt: event.createdAt.toISOString(),
      author: event.createdBy?.name ?? null,
    };
  }
}
