/**
 * Despacho interno: el pedido se compra a nombre del cliente y se entrega en mano (a un familiar,
 * un amigo, etc.). No tiene número de guía ni estado de envío, no viaja a WooCommerce y no dispara
 * el correo de despacho; solo admite notas.
 */
export const INTERNAL_DISPATCH_CARRIER = 'Despacho interno';

const normalizeCarrierName = (value: string) =>
  value.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Reconoce el despacho interno aunque el texto guardado venga con otra capitalización. */
export function isInternalDispatch(carrier: string | null | undefined): boolean {
  return normalizeCarrierName(carrier ?? '') === normalizeCarrierName(INTERNAL_DISPATCH_CARRIER);
}
