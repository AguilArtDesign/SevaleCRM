import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Label, ListBox, Modal, Spinner, TextField } from '@heroui/react';
import { Trolley } from '@gravity-ui/icons';
import {
  canSetShipmentStatus,
  isShipmentStatusCode,
  isUntrackedDispatch,
  shipmentStatusCatalog,
} from '@sevale/shared';
import type { UpdateShipmentInput } from '@sevale/validation';
import { Input } from '../components/Input';
import { Select } from '../components/Select';
import { Textarea } from '../components/Textarea';
import { useTheme } from '../theme/ThemeProvider';
import type { OrderDetailRecord } from './api';
import { findShipmentCarrier, shipmentCarrierCatalog } from './shipmentCarriers';

/**
 * Payload del envío. «Preparando» no debe inventar transportadora ni guía: solo reenvía lo que ya
 * estuviera guardado. La regla vive fuera del componente para poder probarla sin montar el modal.
 */
export function buildShipmentPayload(input: {
  savedCarrier: string | null;
  savedTracking: string | null;
  lockedCarrier: string | null;
  lockedTracking: string | null;
  carrier: string;
  trackingNumber: string;
  status: string;
  note: string;
}): UpdateShipmentInput {
  const isPreparing = input.status.trim().toUpperCase() === 'PREPARING';
  const isUntracked = isUntrackedDispatch(input.carrier);
  return {
    carrier: isPreparing ? input.savedCarrier : (input.lockedCarrier ?? input.carrier) || null,
    trackingNumber: isUntracked
      ? null
      : isPreparing
        ? input.savedTracking
        : (input.lockedTracking ?? input.trackingNumber) || null,
    status: isUntracked ? null : input.status || null,
    note: input.note || null,
  };
}

/**
 * Asignación del envío. Lo usan el panel de Pedidos y el de Envíos, así que espera el detalle ya
 * cargado: mientras no llegue muestra el cargador, no un formulario vacío que parecería listo.
 */
export function ShipmentModal({
  isOpen,
  order,
  isSubmitting,
  serverError,
  onClose,
  onSubmit,
}: {
  isOpen: boolean;
  order: OrderDetailRecord | undefined;
  isSubmitting: boolean;
  serverError: string;
  onClose: () => void;
  onSubmit: (input: UpdateShipmentInput) => Promise<void>;
}) {
  const { theme } = useTheme();
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    const savedCarrier = order?.shipment?.carrier ?? '';
    setCarrier(
      // Un envío nuevo no preselecciona transportadora: se elige al despachar. El existente conserva
      // la suya, reconocida con o sin tildes para que el desplegable la muestre seleccionada.
      order?.shipment ? (findShipmentCarrier(savedCarrier)?.id ?? savedCarrier) : '',
    );
    setTrackingNumber(order?.shipment?.trackingNumber ?? '');
    // Un envío nuevo arranca en «Preparando»: es la reserva del pedido, todavía sin guía.
    setStatus(order?.shipment ? (order.shipment.status ?? '') : order ? 'PREPARING' : '');
    setNote('');
  }, [order]);

  const activeCarrier = findShipmentCarrier(carrier);
  // Cada transportadora trae su logotipo con el texto en blanco para el tema oscuro.
  const carrierLogo = theme === 'dark' ? activeCarrier?.logoDark : activeCarrier?.logo;
  /**
   * El estado era texto libre, así que en la base puede haber valores que no son del catálogo
   * («En camino»). Se ofrecen como opción extra para no borrar lo que escribió logística. Lo mismo
   * vale para la transportadora: un valor antiguo fuera del catálogo se conserva.
   */
  const legacyStatus = status && !isShipmentStatusCode(status) ? status : null;
  const legacyCarrier = carrier && !activeCarrier ? carrier : null;
  /**
   * Con guía y transportadora ya guardadas, esos datos quedan bloqueados: logística solo cambia el
   * estado y la nota. Los despachos interno y local también quedan bloqueados en su transportadora
   * porque nacen para entregarse sin guía. El API aplica la misma regla aunque alguien llame el
   * endpoint.
   */
  const isShipmentLocked = Boolean(
    order?.shipment?.carrier &&
    (order.shipment.trackingNumber || isUntrackedDispatch(order.shipment.carrier)),
  );
  // Los despachos sin guía no tienen estado de envío: solo se ofrece la nota.
  const isUntracked = isUntrackedDispatch(carrier);
  /**
   * «Preparando» reserva el pedido sin transportadora ni guía: esos datos se piden al despachar, que
   * es también cuando sale el correo al cliente. Los estados posteriores mantienen el formulario de
   * siempre.
   */
  const isPreparing = status.trim().toUpperCase() === 'PREPARING';
  const showCarrier = !isPreparing;
  const showTracking = !isPreparing && !isUntracked;
  const showStatus = !isUntracked;
  // El envío no retrocede: solo se ofrecen el estado actual y los siguientes. Una novedad o una
  // devolución pueden corregirse a cualquier estado.
  const availableStatuses = shipmentStatusCatalog.filter((entry) =>
    canSetShipmentStatus(order?.shipment?.status, entry.code),
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Bloqueados, se reenvían los valores guardados tal cual: el desplegable muestra la
    // transportadora normalizada («Interrapidísimo»), pero la base puede tener otra grafía.
    const lockedShipment = isShipmentLocked ? order?.shipment : null;
    void onSubmit(
      buildShipmentPayload({
        savedCarrier: order?.shipment?.carrier ?? null,
        savedTracking: order?.shipment?.trackingNumber ?? null,
        lockedCarrier: lockedShipment?.carrier ?? null,
        lockedTracking: lockedShipment?.trackingNumber ?? null,
        carrier,
        trackingNumber,
        status,
        note,
      }),
    );
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container size="sm" placement="center" scroll="inside">
          <Modal.Dialog className="shipment-modal">
            <Modal.CloseTrigger aria-label="Cerrar envío" />
            <form onSubmit={submit}>
              <Modal.Header>
                <div>
                  <Modal.Heading>
                    {order?.shipment ? 'Actualizar envío' : 'Asignar envío'}
                  </Modal.Heading>
                  <p className="shipment-modal-subtitle">
                    {order?.siigoQuotation?.name
                      ? `Cotización ${order.siigoQuotation.name}`
                      : (order?.operationCode ?? 'Cargando pedido…')}
                  </p>
                </div>
              </Modal.Header>
              <Modal.Body>
                {serverError && (
                  <Alert status="danger">
                    <Alert.Content>
                      <Alert.Description>{serverError}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
                {!order ? (
                  <div className="orders-empty">
                    <Spinner />
                    <span>Cargando envío…</span>
                  </div>
                ) : (
                  <div className="shipment-form">
                    {!isPreparing && activeCarrier && carrierLogo && (
                      <img
                        className="shipment-modal-logo"
                        src={carrierLogo}
                        alt={activeCarrier.label}
                      />
                    )}
                    <div className="shipment-form-grid">
                      {showCarrier && (
                        <div className="customer-field">
                          <Label isRequired>Transportadora</Label>
                          <Select
                            aria-label="Transportadora"
                            isRequired
                            isDisabled={isShipmentLocked}
                            value={carrier || null}
                            placeholder="Seleccionar transportadora"
                            variant="secondary"
                            onChange={(value) => setCarrier(value === null ? '' : String(value))}
                          >
                            <Select.Trigger>
                              <Select.Value>
                                {({ isPlaceholder }) =>
                                  isPlaceholder ? (
                                    'Seleccionar transportadora'
                                  ) : (
                                    <span className="shipment-carrier-value">
                                      {activeCarrier && (
                                        <img
                                          className="shipment-carrier-favicon"
                                          src={activeCarrier.favicon}
                                          alt=""
                                          aria-hidden="true"
                                        />
                                      )}
                                      {activeCarrier?.label ?? carrier}
                                    </span>
                                  )
                                }
                              </Select.Value>
                              <Select.Indicator />
                            </Select.Trigger>
                            <Select.Popover>
                              <ListBox>
                                {legacyCarrier && (
                                  <ListBox.Item key={legacyCarrier} id={legacyCarrier}>
                                    {legacyCarrier}
                                  </ListBox.Item>
                                )}
                                {shipmentCarrierCatalog.map((entry) => (
                                  <ListBox.Item
                                    key={entry.id}
                                    id={entry.id}
                                    textValue={entry.label}
                                  >
                                    <img
                                      className="shipment-carrier-favicon"
                                      src={entry.favicon}
                                      alt=""
                                      aria-hidden="true"
                                    />
                                    {entry.label}
                                  </ListBox.Item>
                                ))}
                              </ListBox>
                            </Select.Popover>
                          </Select>
                        </div>
                      )}
                      {showTracking && (
                        <TextField isRequired name="trackingNumber">
                          <Label>Número de guía</Label>
                          <Input
                            variant="secondary"
                            disabled={isShipmentLocked}
                            value={trackingNumber}
                            onChange={(event) => setTrackingNumber(event.target.value)}
                            maxLength={191}
                          />
                        </TextField>
                      )}
                      {showStatus && (
                        <div className="customer-field">
                          <Label isRequired>Estado</Label>
                          <Select
                            aria-label="Estado del envío"
                            isRequired
                            value={status || null}
                            placeholder="Seleccionar estado"
                            variant="secondary"
                            onChange={(value) => setStatus(value === null ? '' : String(value))}
                          >
                            <Select.Trigger>
                              <Select.Value />
                              <Select.Indicator />
                            </Select.Trigger>
                            <Select.Popover>
                              <ListBox>
                                {legacyStatus && (
                                  <ListBox.Item key={legacyStatus} id={legacyStatus}>
                                    {legacyStatus}
                                  </ListBox.Item>
                                )}
                                {availableStatuses.map((entry) => (
                                  <ListBox.Item key={entry.code} id={entry.code}>
                                    {entry.label}
                                  </ListBox.Item>
                                ))}
                              </ListBox>
                            </Select.Popover>
                          </Select>
                        </div>
                      )}
                      <TextField name="note">
                        <Label>Nota</Label>
                        <Textarea
                          variant="secondary"
                          value={note}
                          onChange={(event) => setNote(event.target.value)}
                          maxLength={2_000}
                        />
                      </TextField>
                    </div>
                  </div>
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button variant="tertiary" onPress={onClose} isDisabled={isSubmitting}>
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  isDisabled={!order}
                  isPending={isSubmitting}
                >
                  {({ isPending }) => (
                    <>
                      {isPending ? <Spinner color="current" size="sm" /> : <Trolley width={17} />}
                      {isPending
                        ? 'Guardando'
                        : order?.shipment
                          ? 'Actualizar envío'
                          : 'Crear envío'}
                    </>
                  )}
                </Button>
              </Modal.Footer>
            </form>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
