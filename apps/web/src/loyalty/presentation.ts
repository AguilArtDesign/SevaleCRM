import type { PointsInvoiceRecord, PointsInvoiceStatus, PointsRedemptionStatus } from './api';

export const statusMeta: Record<
  PointsInvoiceStatus,
  { label: string; color: 'default' | 'warning' | 'success' | 'danger' }
> = {
  PENDING: { label: 'Pendiente', color: 'warning' },
  PROCESSING: { label: 'Procesando', color: 'warning' },
  COMPLETED: { label: 'Completado', color: 'success' },
  FAILED: { label: 'Fallido', color: 'danger' },
  // Ambiguo: no se sabe si el proveedor acreditó, así que no se reintenta a ciegas.
  UNVERIFIED: { label: 'Por verificar', color: 'danger' },
  // Los puntos siguen acreditados: si la anulación falla, la factura vuelve a Completado.
  REVOKING: { label: 'Revocando', color: 'warning' },
  REVOKED: { label: 'Revocado', color: 'default' },
};

/**
 * Estado de una redención. `PENDING_INVOICE` es el normal al terminar: los puntos ya salieron de la
 * cuenta del cliente y falta la factura que documenta la venta. `REVOKED` es la anulación: los
 * puntos volvieron al cliente.
 */
export const redemptionStatusMeta: Record<
  PointsRedemptionStatus,
  { label: string; color: 'default' | 'warning' | 'success' | 'danger' }
> = {
  PROCESSING: { label: 'Redimiendo', color: 'warning' },
  PENDING_INVOICE: { label: 'Por facturar', color: 'warning' },
  COMPLETED: { label: 'Completado', color: 'success' },
  FAILED: { label: 'Fallido', color: 'danger' },
  UNVERIFIED: { label: 'Por verificar', color: 'danger' },
  // Los puntos siguen gastados: si la anulación falla, la redención vuelve a su estado anterior.
  REVOKING: { label: 'Revocando', color: 'warning' },
  REVOKED: { label: 'Revocado', color: 'default' },
};

/** Una redención solo se puede facturar mientras no tenga factura. */
export function canAttachInvoice(redemption: { status: PointsRedemptionStatus }) {
  return redemption.status === 'PENDING_INVOICE';
}

/**
 * Opciones del filtro de estados. No es la lista de estados del modelo: `PROCESSING` y `REVOKING`
 * solo duran lo que tarda el proveedor en responder, así que se ofrecen juntas como «En proceso».
 *
 * El resto va por separado a propósito, porque cada uno pide una acción distinta y mezclarlos
 * escondería trabajo: «Por facturar» hay que facturarlo, «Pendiente» acumularlo, «Fallido»
 * reintentarlo y «Por verificar» conciliarlo contra el proveedor.
 */
export const pointsStatusFilters = [
  { value: 'PENDING', label: 'Pendiente' },
  { value: 'PENDING_INVOICE', label: 'Por facturar' },
  { value: 'IN_PROGRESS', label: 'En proceso' },
  { value: 'COMPLETED', label: 'Completado' },
  { value: 'FAILED', label: 'Fallido' },
  { value: 'UNVERIFIED', label: 'Por verificar' },
  { value: 'REVOKED', label: 'Revocado' },
] as const;

export type PointsStatusFilter = 'all' | (typeof pointsStatusFilters)[number]['value'];

/**
 * Anular una redención devuelve los puntos al cliente. Se permite antes de facturar y después: el
 * caso típico es la venta facturada mal. Un intento fallido se puede repetir; uno ambiguo, no.
 */
export function canRevokeRedemption(redemption: {
  status: PointsRedemptionStatus;
  revocationStatus: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | null;
}) {
  if (redemption.status !== 'PENDING_INVOICE' && redemption.status !== 'COMPLETED') return false;
  const status = redemption.revocationStatus;
  return status === null || status === undefined || status === 'FAILED';
}
/** Solo los estados sin acumulación confirmada permiten operar la factura. */
export function canAccrue(invoice: PointsInvoiceRecord) {
  return invoice.status === 'PENDING' || invoice.status === 'FAILED';
}

/**
 * Quitar una redención del panel.
 *
 * Existe para las operaciones de prueba: una redención resuelta ya no ofrece ninguna acción, así que
 * sin esto se queda en la tabla para siempre. No se borra lo que todavía puede necesitar
 * conciliación: un intento en curso o una anulación sin confirmar son la única prueba de lo que pasó
 * con los puntos del cliente. La regla se repite en el backend, que es quien la aplica.
 */
export function canDeleteRedemption(redemption: {
  status: PointsRedemptionStatus;
  revocationStatus: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | null;
}) {
  if (redemption.status === 'PROCESSING' || redemption.status === 'UNVERIFIED') return false;
  if (redemption.status === 'REVOKING') return false;
  const revocation = redemption.revocationStatus;
  return revocation !== 'PROCESSING' && revocation !== 'UNVERIFIED';
}

/**
 * Conciliar una redención ambigua. Solo aplica a «Por verificar»: cuando Puntos Colombia confirma
 * por fuera si los puntos se quemaron, el administrador resuelve la fila a mano para poder facturar,
 * reintentar o eliminar. No se ofrece en ningún otro estado porque las demás ya tienen una salida.
 */
export function canReconcileRedemption(redemption: { status: PointsRedemptionStatus }) {
  return redemption.status === 'UNVERIFIED';
}

/**
 * Anular solo tiene sentido sobre puntos acreditados. Un intento de anulación que quedó fallido se
 * puede repetir; uno ambiguo, no: repetir podría anular una operación que ya se anuló.
 */
export function canRevoke(invoice: PointsInvoiceRecord) {
  if (invoice.status !== 'COMPLETED') return false;
  const status = invoice.accrual?.revocationStatus;
  return status === null || status === undefined || status === 'FAILED';
}

/**
 * Quitar la factura del panel.
 *
 * Una de prueba se puede quitar siempre: existe para ensayar la acumulación y hay que poder retirarla
 * al terminar el ensayo, incluso si quedó completada o por verificar.
 *
 * Una de Siigo solo mientras no se haya operado en Puntos Colombia. Es el caso del registro
 * equivocado: si no se borra, la tabla acumula facturas que nadie va a usar. Las que ya tienen
 * puntos —acreditados o devueltos— o un intento sin conciliar conservan su rastro y no se tocan. La
 * regla se repite en el backend, que es quien la aplica.
 */
export function canDelete(invoice: PointsInvoiceRecord) {
  if (invoice.source === 'UAT_SEED') return true;
  if (invoice.status !== 'PENDING' && invoice.status !== 'FAILED') return false;
  const accrual = invoice.accrual?.status;
  return accrual !== 'COMPLETED' && accrual !== 'PROCESSING' && accrual !== 'UNVERIFIED';
}

/** Fecha de factura tal como llega (`YYYY-MM-DD`), sin pasar por la zona del navegador. */
export function invoiceDate(value: string) {
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

/** Marca de tiempo real (la de la acumulación): se muestra en la zona del navegador. */
export function accrualTimestamp(value: string) {
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(value),
  );
}

/**
 * Siigo suele devolver la descripción del producto en mayúsculas. Cuando el SKU no está en el
 * inventario el detalle usa esa descripción, pero como título: «CACHETERO MARLON» → «Cachetero
 * Marlon». Una descripción que ya trae minúsculas viene escrita así a propósito y no se toca.
 * Dentro de una palabra se respetan las referencias con dígitos («2XL», «13005») y los códigos
 * cortos en mayúsculas («PA»), que perderían su significado si se convirtieran a título.
 */
export function siigoProductName(description: string): string {
  if (description !== description.toLocaleUpperCase('es')) return description;
  return description
    .split(/(\s+)/)
    .map((word) =>
      word
        .split('-')
        .map((segment) => {
          if (!segment || /\d/.test(segment)) return segment;
          if (segment.length <= 3 && segment === segment.toLocaleUpperCase('es')) return segment;
          return (
            segment.charAt(0).toLocaleUpperCase('es') + segment.slice(1).toLocaleLowerCase('es')
          );
        })
        .join('-'),
    )
    .join('');
}
