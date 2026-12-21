/**
 * Rastreo de una guía tal como lo entrega la transportadora, ya normalizado para que el panel de
 * Envíos lo mezcle con la bitácora de logística. Coordinadora es la primera que lo implementa;
 * FedEx se agrega después devolviendo esta misma forma.
 */
export type CarrierTrackingEventKind = 'STATUS' | 'NOVEDAD';

export type CarrierTrackingEvent = {
  /** Identificador estable dentro de la guía para usar como `key` en la línea de tiempo. */
  id: string;
  kind: CarrierTrackingEventKind;
  description: string;
  /** Momento del evento en ISO; null si la transportadora no trajo una fecha reconocible. */
  occurredAt: string | null;
};

export type CarrierTracking = {
  /** Estado actual según la transportadora, por ejemplo «Entregada» o «En Distribución». */
  currentStatus: string | null;
  currentStatusId: number | null;
  origin: string | null;
  destination: string | null;
  /** Eventos de estado y novedades de la transportadora, del más reciente al más antiguo. */
  events: CarrierTrackingEvent[];
};

/** Respuesta de `GET /api/shipments/:operationId/tracking` para el modal de Novedades. */
export type ShipmentCarrierTracking =
  | {
      available: true;
      carrier: string;
      trackingNumber: string;
      currentStatus: string | null;
      currentStatusId: number | null;
      origin: string | null;
      destination: string | null;
      events: CarrierTrackingEvent[];
      /** Última consulta exitosa a la transportadora, en ISO. */
      checkedAt: string;
      /** Última vez que el rastreo cambió de verdad, en ISO. */
      changedAt: string;
      /** true si la respuesta salió del snapshot guardado sin consultar la API. */
      cached: boolean;
      /** Aviso cuando se intentó actualizar, falló y se devolvió el último snapshot. */
      warning: string | null;
    }
  | {
      available: false;
      carrier: string | null;
      trackingNumber: string | null;
      reason: 'NO_SHIPMENT' | 'NO_GUIDE' | 'UNSUPPORTED_CARRIER' | 'NOT_FOUND';
      message: string;
    };
