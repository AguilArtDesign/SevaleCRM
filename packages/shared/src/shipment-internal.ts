/**
 * Despacho interno: el pedido se compra a nombre del cliente y se entrega en mano (a un familiar,
 * un amigo, etc.). No tiene número de guía ni estado de envío, no viaja a WooCommerce y no dispara
 * el correo de despacho; solo admite notas.
 */
export const INTERNAL_DISPATCH_CARRIER = 'Despacho interno';

/**
 * Despacho local: se entrega con uno de nuestros distribuidores locales. Se comporta como el
 * despacho interno —sin guía ni estado, sin sincronización con WooCommerce—, pero sí admite avisar
 * al cliente por correo desde el panel de Envíos.
 */
export const LOCAL_DISPATCH_CARRIER = 'Despacho local';

const normalizeCarrierName = (value: string) =>
  value.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Reconoce el despacho interno aunque el texto guardado venga con otra capitalización. */
export function isInternalDispatch(carrier: string | null | undefined): boolean {
  return normalizeCarrierName(carrier ?? '') === normalizeCarrierName(INTERNAL_DISPATCH_CARRIER);
}

/** Reconoce el despacho local aunque el texto guardado venga con otra capitalización. */
export function isLocalDispatch(carrier: string | null | undefined): boolean {
  return normalizeCarrierName(carrier ?? '') === normalizeCarrierName(LOCAL_DISPATCH_CARRIER);
}

/**
 * Despachos sin guía ni estado: el interno y el local. Se guardan y se bloquean igual; la única
 * diferencia es que el local sí se puede notificar al cliente.
 */
export function isUntrackedDispatch(carrier: string | null | undefined): boolean {
  return isInternalDispatch(carrier) || isLocalDispatch(carrier);
}

/**
 * Transportadoras con las que logística puede notificar al cliente desde el panel de Envíos. Las
 * tres transportadoras reales mandan la guía y el rastreo; el despacho local no tiene guía, pero
 * su correo avisa que lo entregará un distribuidor local.
 */
export const NOTIFIABLE_SHIPMENT_CARRIERS = [
  'Coordinadora',
  'FedEx',
  'Interrapidísimo',
  LOCAL_DISPATCH_CARRIER,
] as const;

export function isNotifiableShipmentCarrier(carrier: string | null | undefined): boolean {
  const key = normalizeCarrierName(carrier ?? '');
  return NOTIFIABLE_SHIPMENT_CARRIERS.some((candidate) => normalizeCarrierName(candidate) === key);
}
