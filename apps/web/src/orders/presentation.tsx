import {
  bogotaTimeZone,
  resolveCustomerCountryName,
  resolveCustomerRegionName,
} from '@sevale/shared';
import { Chip } from '../components/Chip';
import { upperCaseAddress } from '../customers/presentation';
import type { OrderListRecord, OrderSource, OrderStatus } from './api';

const statusMeta: Record<OrderStatus, { label: string; color: 'warning' | 'success' | 'danger' }> =
  {
    PENDING: { label: 'Pendiente', color: 'warning' },
    COMPLETED: { label: 'Completada', color: 'success' },
    CANCELLED: { label: 'Cancelada', color: 'danger' },
  };

// Estados nativos de WooCommerce con la traducción y el color que usa la tienda.
const wooStatusMeta: Record<
  string,
  { label: string; color: 'accent' | 'danger' | 'default' | 'success' | 'warning' }
> = {
  pending: { label: 'Pendiente', color: 'warning' },
  processing: { label: 'Procesando', color: 'accent' },
  'on-hold': { label: 'En espera', color: 'warning' },
  completed: { label: 'Completado', color: 'success' },
  cancelled: { label: 'Cancelado', color: 'default' },
  refunded: { label: 'Reembolsado', color: 'default' },
  failed: { label: 'Fallido', color: 'danger' },
};

/**
 * Importe con el símbolo de su moneda, sin el código. Intl separa el símbolo del importe con un
 * espacio duro; el CRM los muestra pegados.
 */
export function formattedMoney(value: string, currency: string): string {
  const parts = new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 0,
    maximumFractionDigits: currency === 'COP' ? 0 : 2,
  }).formatToParts(Number(value));

  const symbol = parts.find((part) => part.type === 'currency')?.value ?? '';
  const amount = parts
    .filter((part) => part.type !== 'currency' && part.type !== 'literal')
    .map((part) => part.value)
    .join('');

  return `${symbol}${amount}`;
}

/** Importe con el código de moneda al final, para totales donde la divisa no es obvia. */
export function formattedMoneyWithCode(value: string, currency: string): string {
  return `${formattedMoney(value, currency)} ${currency}`;
}

/**
 * Las fechas del CRM son eventos de negocio en Colombia, así que se muestran en hora de Bogotá sin
 * importar el huso horario de quien consulte.
 */
export function formattedDate(value: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: bogotaTimeZone,
  }).format(new Date(value));
}

type AddressParts = {
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  country: string | null;
};

/**
 * Dirección desglosada: un dato por línea, en el orden en que se lee. Las tiendas guardan el país y
 * la región como códigos (`CO`, `CO-ANT`), así que se traducen al nombre real; las dos líneas de
 * dirección se muestran en mayúsculas, como en la ficha del cliente y en la guía de transporte.
 */
export function addressLines(parts: AddressParts): string[] {
  const region = resolveCustomerRegionName(parts.country, parts.state);
  const country = resolveCustomerCountryName(parts.country);

  return [
    upperCaseAddress(parts.address1),
    upperCaseAddress(parts.address2),
    parts.city,
    region,
    country,
    parts.postcode,
  ].filter((line): line is string => Boolean(line));
}

/**
 * Bloque de una dirección: el nombre en primer plano y, debajo, un dato por línea. Se comparte entre
 * el detalle del panel de Pedidos y el del historial del cliente para que los dos se vean igual.
 */
export function OrderAddress({
  title,
  name,
  lines,
}: {
  title: string;
  name: string;
  lines: Array<string | null>;
}) {
  return (
    <div>
      <span>{title}</span>
      <strong>{name}</strong>
      {lines
        .filter((line): line is string => Boolean(line))
        .map((line) => (
          <p key={line}>{line}</p>
        ))}
    </div>
  );
}

/**
 * El envío se asigna y se edita en el panel de Envíos. Aquí solo se consulta, y solo cuando el
 * envío ya existe —«Preparando» incluido—: una operación sin envío no tiene nada que mostrar al
 * comercial.
 */
export function allowsShipment(order: { shipmentReady: boolean }): boolean {
  return order.shipmentReady;
}

/**
 * Cuándo se ofrece la acción de Siigo en el menú de la fila.
 *
 * Consultar una cotización que ya existe no depende del estado del pedido: el documento está en
 * Siigo y el comercial puede volver a verlo aunque la operación ya esté completada. Para crear o
 * actualizar, manda `quotationAllowed`, que el backend calcula: un pedido completado sí se cotiza si
 * es de los nuevos, y los históricos quedan fuera para no duplicar lo que ya se hizo en Siigo.
 */
export function allowsSiigoQuotation(order: {
  status: OrderStatus;
  quotationAction: 'CREATE' | 'UPDATE' | 'VIEW';
  quotationAllowed: boolean;
}): boolean {
  // Una operación cancelada no se cotiza: el backend responde NOT_ALLOWED.
  if (order.status === 'CANCELLED') return false;
  // `VIEW` significa que la cotización existe y coincide con el pedido: solo se consulta.
  if (order.quotationAction === 'VIEW') return true;
  return order.quotationAllowed;
}

/**
 * Texto de la acción de la fila. No dice "Siigo": quien cotiza ya sabe qué hace ese botón, y el
 * nombre del documento solo alargaba el menú.
 */
export function quotationActionLabel(action: 'CREATE' | 'UPDATE' | 'VIEW'): string {
  if (action === 'VIEW') return 'Ver Cotización';
  if (action === 'UPDATE') return 'Actualizar Cotización';
  return 'Crear Cotización';
}

/** Un pedido cuenta como completado si el estado que ve el usuario es "Completado". */
// WooCommerce devuelve el estado en minúsculas y admite estados propios de plugins: los
// desconocidos se muestran tal cual, sin inventar una traducción.
export function resolveWooStatus(wooStatus: string) {
  return (
    wooStatusMeta[wooStatus.trim().toLocaleLowerCase('en')] ?? {
      label: wooStatus,
      color: 'default' as const,
    }
  );
}

/**
 * Emoji de estado del recibo: un archivo por estado de WooCommerce. Dos archivos no siguen la
 * ortografía de la tienda (`procesing` sin la segunda "c" y `canceled` con una sola "l"), así que el
 * mapa traduce del estado al nombre real del archivo.
 */
const wooStatusEmoji: Record<string, string> = {
  pending: 'pending',
  processing: 'procesing',
  'on-hold': 'on-hold',
  completed: 'completed',
  cancelled: 'canceled',
  refunded: 'refunded',
  failed: 'failed',
};

// Mientras el pedido no exista en la tienda solo hay estado local del CRM.
const crmStatusEmoji: Record<OrderStatus, string> = {
  PENDING: 'pending',
  COMPLETED: 'completed',
  CANCELLED: 'canceled',
};

/** Imagen que sustituye al producto cuando no está en el inventario o no tiene foto cargada. */
export const productImageFallback = '/status/fallback.webp';

export function orderStatusEmoji(
  status: OrderStatus,
  wooStatus?: string | null,
  source?: OrderSource,
): string {
  // Una operación del CRM reabierta para corregir vuelve a `PENDING` aunque su pedido siga
  // completado en la tienda: el emoji sigue el estado que ve el usuario en el chip.
  if (source === 'CRM' && status === 'PENDING') return `/status/${crmStatusEmoji[status]}.webp`;
  const clave = wooStatus?.trim().toLocaleLowerCase('en') ?? '';
  const archivo = wooStatusEmoji[clave] ?? crmStatusEmoji[status];
  return `/status/${archivo}.webp`;
}

/** Estado de la sincronización del pedido con su tienda. */
export const syncStatusMeta = {
  PENDING: { label: 'Pendiente', color: 'warning' as const },
  SYNCING: { label: 'Sincronizando', color: 'accent' as const },
  SYNCED: { label: 'Sincronizado', color: 'success' as const },
  ERROR: { label: 'Error', color: 'danger' as const },
};

/**
 * Miniatura del producto en el recibo. Cae a la imagen de respaldo cuando el producto no está en el
 * inventario (sin `imageUrl`) o cuando la foto de la tienda no carga: son URLs externas y pueden
 * responder con error. La marca en `dataset` evita un bucle si el propio respaldo fallara.
 */
export function ProductThumb({ src }: { src?: string | null }) {
  return (
    <img
      className="order-ticket-thumb"
      src={src || productImageFallback}
      alt=""
      onError={(event) => {
        const image = event.currentTarget;
        if (image.dataset.fallback === 'true') return;
        image.dataset.fallback = 'true';
        image.src = productImageFallback;
      }}
    />
  );
}

// El chip refleja el estado real de la tienda cuando el pedido ya existe en WooCommerce; mientras no
// se haya creado, solo hay estado local del CRM.
//
// La excepción es una operación del CRM reabierta: vuelve a `PENDING` pero el pedido sigue existiendo
// en la tienda con su estado anterior. Mostrar «Completado» ahí contradiría el menú, que ya ofrece
// editarla, así que manda el estado de la operación.
export function resolveOrderStatus(
  status: OrderStatus,
  wooStatus?: string | null,
  source?: OrderSource,
) {
  if (source === 'CRM' && status === 'PENDING') return statusMeta[status];
  return wooStatus ? resolveWooStatus(wooStatus) : statusMeta[status];
}

/**
 * Un pedido reabierto se trabaja en el CRM aunque la tienda lo siga teniendo cancelado: el chip lo
 * dice para que nadie lea «Fallido» y piense que no se puede hacer nada. Solo mientras siga
 * pendiente: al completarlo manda el estado que ya devolvió la tienda.
 */
export function OrderStatusChip({
  status,
  wooStatus,
  reopenedAt,
  source,
}: {
  status: OrderStatus;
  wooStatus?: string | null;
  reopenedAt?: string | null;
  source?: OrderSource;
}) {
  if (reopenedAt && status === 'PENDING') return <Chip color="warning">Reabierto</Chip>;
  const meta = resolveOrderStatus(status, wooStatus, source);
  return <Chip color={meta.color}>{meta.label}</Chip>;
}

export function StoreChip({ store }: Pick<OrderListRecord, 'store'>) {
  return (
    <Chip
      className={store === 'SERATUS' ? 'inventory-store-chip-seratus' : 'inventory-store-chip-pali'}
    >
      {store === 'SERATUS' ? 'Seratus' : 'Pali'}
    </Chip>
  );
}

// Origen del pedido: las tiendas usan su propio morado y el CRM el azul de acento de la aplicación.
export function OrderSourceChip({ source }: { source: OrderSource }) {
  return (
    <Chip className={source === 'CRM' ? 'order-source-chip-crm' : 'order-source-chip-woocommerce'}>
      {source === 'CRM' ? 'CRM' : 'WooCommerce'}
    </Chip>
  );
}
