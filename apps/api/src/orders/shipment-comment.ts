import { isInternalDispatch, isShipmentStatusCode, resolveShipmentStatus } from '@sevale/shared';
import type { UpdateShipmentInput } from '@sevale/validation';

/**
 * Frase que se deja en la conversación de la operación al guardar el envío. La concordancia del
 * verbo depende del estado: «se está preparando», «se ha despachado», «el pedido está en tránsito».
 * El nombre del autor no va en el texto: lo aporta la relación del comentario con `User`.
 */
const shipmentCommentActions = {
  PREPARING: 'Se está preparando el pedido',
  DISPATCHED: 'Se ha despachado el pedido',
  IN_TRANSIT: 'El pedido está en tránsito',
  DELIVERED: 'Se ha entregado el pedido',
  ISSUE: 'Se ha registrado una novedad en el pedido',
  RETURNED: 'Se ha devuelto el pedido',
} as const;

export function buildShipmentComment(input: UpdateShipmentInput, isNewShipment: boolean): string {
  const note = input.note?.trim();
  // El despacho interno no tiene transportadora, guía ni estado: solo cuenta que se registró o que
  // se actualizó, y la nota si la hay.
  if (isInternalDispatch(input.carrier)) {
    const comment = isNewShipment
      ? 'Se ha registrado un despacho interno.'
      : 'Se ha actualizado el despacho interno.';
    return note ? `${comment} ${note}` : comment;
  }

  const code = (input.status ?? '').trim().toUpperCase();
  const status = resolveShipmentStatus(code).label;
  // Un estado antiguo fuera del catálogo («En camino») se conserva tal cual en vez de inventarle
  // una conjugación que no le corresponde.
  const action = isShipmentStatusCode(code)
    ? shipmentCommentActions[code]
    : `Se ha actualizado el pedido a ${status}`;
  // La transportadora y la guía solo se mencionan al despachar: «Preparando» todavía no las tiene y
  // repetirlas en cada novedad llenaría la conversación con el mismo dato. La nota va tal cual, sin
  // la etiqueta «Nota:».
  const comment =
    code === 'DISPATCHED'
      ? `${action} por ${input.carrier} con el Número de Guía ${input.trackingNumber ?? ''}.`
      : `${action}.`;

  return note ? `${comment} ${note}` : comment;
}
