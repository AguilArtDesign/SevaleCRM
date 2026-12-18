import {
  isNotifiableShipmentCarrier,
  isUntrackedDispatch,
} from '@sevale/shared';
import type { UpdateShipmentInput } from '@sevale/validation';

/**
 * Comentario automático que se deja en la conversación de la operación al guardar el envío. Solo
 * se escribe al pasar a «Despachado» con Coordinadora, FedEx o Interrapidísimo: es el momento en que
 * aparecen la transportadora y la guía. El resto de cambios de estado no deja comentario automático;
 * la nota que escriba logística sí se conserva, en su propia línea bajo la etiqueta en negrita
 * «Nota». El nombre del autor no va en el texto: lo aporta la relación del comentario con `User`.
 */
export function buildShipmentComment(input: UpdateShipmentInput): string | null {
  const note = input.note?.trim();
  const code = (input.status ?? '').trim().toUpperCase();
  const trackedCarrier =
    isNotifiableShipmentCarrier(input.carrier) && !isUntrackedDispatch(input.carrier);
  const automatic =
    code === 'DISPATCHED' && trackedCarrier
      ? `Se ha despachado el pedido por ${input.carrier} con el Número de Guía ${input.trackingNumber ?? ''}.`
      : null;

  if (automatic && note) return `${automatic}\n**Nota**\n${note}`;
  return automatic ?? note ?? null;
}
