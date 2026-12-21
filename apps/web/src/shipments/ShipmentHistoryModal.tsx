import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Modal, Spinner, TextField } from '@heroui/react';
import { ArrowRotateRight, PaperPlane } from '@gravity-ui/icons';
import { isUntrackedDispatch, resolveShipmentStatus } from '@sevale/shared';
import { hasPermission } from '@sevale/permissions';
import { Chip } from '../components/Chip';
import { Textarea } from '../components/Textarea';
import { formattedDate } from '../orders/presentation';
import { useCurrentUser } from '../users/useCurrentUser';
import { shipmentsApi, type ShipmentEventRecord, type ShipmentTrackingEvent } from './api';

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'No pudimos completar la solicitud.';
}

type TimelineEntry =
  | {
      key: string;
      source: 'LOGISTICS';
      occurredAt: string;
      event: ShipmentEventRecord;
    }
  | {
      key: string;
      source: 'CARRIER';
      occurredAt: string | null;
      event: ShipmentTrackingEvent;
    };

function timelineMoment(entry: TimelineEntry): number {
  if (!entry.occurredAt) return Number.NEGATIVE_INFINITY;
  const moment = Date.parse(entry.occurredAt);
  return Number.isNaN(moment) ? Number.NEGATIVE_INFINITY : moment;
}

/** Color del marcador: logística, estado de la transportadora o novedad (advertencia). */
function timelineItemClass(entry: TimelineEntry): string {
  const tone =
    entry.source === 'LOGISTICS'
      ? 'logistics'
      : entry.event.kind === 'NOVEDAD'
        ? 'warning'
        : 'carrier';
  return `shipment-timeline-item shipment-timeline-item--${tone}`;
}

/** Mezcla la bitácora de logística con los eventos de la transportadora, del más nuevo al más viejo. */
function buildTimeline(
  logisticsEvents: ShipmentEventRecord[],
  carrierEvents: ShipmentTrackingEvent[],
): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...logisticsEvents.map((event): TimelineEntry => ({
      key: `logistics-${event.id}`,
      source: 'LOGISTICS',
      occurredAt: event.createdAt,
      event,
    })),
    ...carrierEvents.map((event): TimelineEntry => ({
      key: `carrier-${event.id}`,
      source: 'CARRIER',
      occurredAt: event.occurredAt,
      event,
    })),
  ];
  return entries.sort((a, b) => timelineMoment(b) - timelineMoment(a));
}

/**
 * Novedades del envío. Reúne en una sola línea de tiempo lo que registra logística en el CRM
 * —preparación, despacho, notas manuales— y lo que reporta la transportadora por la guía. El estado
 * principal es el que devuelve la API de la transportadora; si no hay rastreo disponible se muestra
 * el estado guardado en el CRM.
 */
export function ShipmentHistoryModal({
  operationId,
  onClose,
}: {
  operationId: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  // Escribir la novedad es una escritura sobre el envío: mismo permiso que asignar la guía.
  const canComment = Boolean(user && hasPermission(user.role, 'orders.shipping.update'));
  const [note, setNote] = useState('');
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const historyQuery = useQuery({
    queryKey: ['shipments', 'history', operationId],
    queryFn: () => shipmentsApi.history(operationId),
  });
  const trackingQuery = useQuery({
    queryKey: ['shipments', 'tracking', operationId],
    queryFn: () => shipmentsApi.tracking(operationId),
  });
  const history = historyQuery.data;
  const shipment = history?.shipment ?? null;
  // Los despachos interno y local no tienen guía: solo ese dato se muestra como no aplicable. El
  // estado de envío sí se registra y se muestra igual que en una transportadora.
  const isUntracked = isUntrackedDispatch(shipment?.carrier);
  const tracking = trackingQuery.data;
  const trackingAvailable = tracking?.available === true;
  const carrierLabel = tracking?.carrier ?? shipment?.carrier ?? null;
  const crmStatus = shipment?.status ? resolveShipmentStatus(shipment.status).label : null;
  const currentStatus = trackingAvailable
    ? (tracking.currentStatus ?? 'Sin estado')
    : (crmStatus ?? 'Sin asignar');
  const timeline = buildTimeline(shipment?.events ?? [], trackingAvailable ? tracking.events : []);

  const addNote = useMutation({
    mutationFn: (value: string) => shipmentsApi.addNote(operationId, value),
    onSuccess: async () => {
      setNote('');
      // El panel muestra la última novedad en su columna, así que también hay que refrescarlo.
      await queryClient.invalidateQueries({ queryKey: ['shipments'] });
    },
  });

  // «Actualizar» salta la vigencia y el corte por estado final del snapshot: fuerza la consulta.
  const refreshTracking = useMutation({
    mutationFn: () => shipmentsApi.tracking(operationId, true),
    onSuccess: (data) => {
      setRefreshError(null);
      queryClient.setQueryData(['shipments', 'tracking', operationId], data);
    },
    onError: (error) => setRefreshError(messageFrom(error)),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = note.trim();
    if (!value || addNote.isPending) return;
    addNote.mutate(value);
  };

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container size="md" placement="center" scroll="inside">
          <Modal.Dialog className="shipment-history-modal">
            <Modal.CloseTrigger aria-label="Cerrar novedades del envío" />
            <Modal.Header>
              <div>
                <Modal.Heading>Novedades del envío</Modal.Heading>
                <p>{history?.operationCode ?? 'Cargando envío…'}</p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {historyQuery.isPending ? (
                <div className="orders-empty">
                  <Spinner />
                  <span>Cargando novedades…</span>
                </div>
              ) : historyQuery.isError ? (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Title>No pudimos cargar las novedades</Alert.Title>
                    <Alert.Description>{messageFrom(historyQuery.error)}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : (
                <div className="shipment-history-content">
                  {shipment && (
                    <dl className="shipment-summary">
                      <div>
                        <dt>Transportadora</dt>
                        <dd>{shipment.carrier || 'Sin asignar'}</dd>
                      </div>
                      <div>
                        <dt>Número de guía</dt>
                        <dd>
                          {isUntracked ? 'No aplica' : shipment.trackingNumber || 'Sin asignar'}
                        </dd>
                      </div>
                      <div>
                        <dt>Estado actual</dt>
                        <dd>{currentStatus}</dd>
                      </div>
                    </dl>
                  )}

                  {!shipment && (
                    <p className="shipment-history-empty">
                      Prepara el envío para poder registrar novedades.
                    </p>
                  )}

                  {shipment && trackingAvailable && (
                    <div className="shipment-tracking-toolbar">
                      <small>Último rastreo: {formattedDate(tracking.checkedAt)}</small>
                      <Button
                        size="sm"
                        variant="ghost"
                        isPending={refreshTracking.isPending}
                        onPress={() => refreshTracking.mutate()}
                      >
                        <ArrowRotateRight width={14} height={14} />
                        Actualizar
                      </Button>
                    </div>
                  )}

                  {shipment && trackingAvailable && tracking.warning && (
                    <Alert status="warning">
                      <Alert.Content>
                        <Alert.Description>{tracking.warning}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  )}

                  {shipment && refreshError && (
                    <Alert status="danger">
                      <Alert.Content>
                        <Alert.Title>No pudimos actualizar el rastreo</Alert.Title>
                        <Alert.Description>{refreshError}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  )}

                  {shipment && trackingQuery.isError && (
                    <Alert status="danger">
                      <Alert.Content>
                        <Alert.Title>No pudimos consultar el rastreo</Alert.Title>
                        <Alert.Description>{messageFrom(trackingQuery.error)}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  )}

                  {shipment && trackingQuery.isPending && !trackingQuery.isError && (
                    <div className="shipment-tracking-loading">
                      <Spinner size="sm" />
                      <span>Consultando a {shipment.carrier || 'la transportadora'}…</span>
                    </div>
                  )}

                  {shipment && tracking && !tracking.available && !isUntracked && (
                    <p className="shipment-history-empty">{tracking.message}</p>
                  )}

                  {timeline.length > 0 && (
                    <ol className="shipment-timeline" aria-label="Línea de tiempo del envío">
                      {timeline.map((entry) => (
                        <li key={entry.key} className={timelineItemClass(entry)}>
                          <span className="shipment-timeline-marker" aria-hidden="true" />
                          <div className="shipment-timeline-body">
                            {entry.source === 'LOGISTICS' ? (
                              <>
                                <div className="shipment-timeline-head">
                                  <Chip color={resolveShipmentStatus(entry.event.status).color}>
                                    {resolveShipmentStatus(entry.event.status).label}
                                  </Chip>
                                  <small>
                                    Logística · {formattedDate(entry.event.createdAt)}
                                    {entry.event.author ? ` · ${entry.event.author}` : ''}
                                  </small>
                                </div>
                                {entry.event.note && (
                                  <p className="shipment-history-note">{entry.event.note}</p>
                                )}
                              </>
                            ) : (
                              <>
                                <div className="shipment-timeline-head">
                                  {entry.event.kind === 'NOVEDAD' ? (
                                    <Chip color="warning">Novedad</Chip>
                                  ) : (
                                    <strong className="shipment-timeline-status">
                                      {entry.event.description}
                                    </strong>
                                  )}
                                  <small>
                                    {carrierLabel ?? 'Transportadora'}
                                    {entry.event.occurredAt
                                      ? ` · ${formattedDate(entry.event.occurredAt)}`
                                      : ''}
                                  </small>
                                </div>
                                {entry.event.kind === 'NOVEDAD' && (
                                  <p className="shipment-history-note">{entry.event.description}</p>
                                )}
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}

                  {shipment &&
                    !trackingQuery.isPending &&
                    !trackingQuery.isError &&
                    timeline.length === 0 && (
                      <p className="shipment-history-empty">
                        Todavía no hay novedades registradas.
                      </p>
                    )}

                  {addNote.isError && (
                    <Alert status="danger">
                      <Alert.Content>
                        <Alert.Description>{messageFrom(addNote.error)}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  )}
                </div>
              )}
            </Modal.Body>
            {canComment && shipment && (
              <Modal.Footer>
                <form className="shipment-note-form" onSubmit={submit}>
                  <TextField className="shipment-note-field">
                    <Textarea
                      aria-label="Nueva novedad del envío"
                      variant="secondary"
                      placeholder="Qué pasó con el envío…"
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </TextField>
                  <Button
                    type="submit"
                    variant="primary"
                    isIconOnly
                    isPending={addNote.isPending}
                    isDisabled={!note.trim() || addNote.isPending}
                    aria-label="Agregar novedad"
                  >
                    <PaperPlane width={16} height={16} />
                  </Button>
                </form>
              </Modal.Footer>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
