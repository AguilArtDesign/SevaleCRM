import { INTERNAL_DISPATCH_CARRIER, LOCAL_DISPATCH_CARRIER } from '@sevale/shared';

/**
 * Transportadoras que ofrece el formulario de envío. La base guarda el nombre como texto libre —y
 * WooCommerce lo publica en `_wot_tracking_carrier`—, así que este catálogo son las opciones de la
 * interfaz, no una restricción del modelo: un valor antiguo que no esté aquí se sigue mostrando tal
 * cual en el formulario para no borrar lo que escribió logística.
 */
export type ShipmentCarrier = {
  /** Lo que se guarda en el envío y viaja a las tiendas. */
  id: string;
  label: string;
  /** Logotipo horizontal que corona el formulario en el tema claro. */
  logo: string;
  /** El mismo logotipo con el texto en blanco, para el tema oscuro. */
  logoDark: string;
  /** Isotipo cuadrado para el desplegable y el valor seleccionado. */
  favicon: string;
};

export const shipmentCarrierCatalog: readonly ShipmentCarrier[] = [
  {
    id: 'Coordinadora',
    label: 'Coordinadora',
    logo: '/img/coordinadora.svg',
    logoDark: '/img/coordinadora-dark.svg',
    favicon: '/img/coordinadora-favicon.svg',
  },
  {
    id: 'FedEx',
    label: 'FedEx',
    logo: '/img/fedex.svg',
    logoDark: '/img/fedex-dark.svg',
    favicon: '/img/fedex-favicon.svg',
  },
  {
    id: 'Interrapidísimo',
    label: 'Interrapidísimo',
    logo: '/img/interrapidisimo.svg',
    logoDark: '/img/interrapidisimo-dark.svg',
    favicon: '/img/interrapidisimo-favicon.svg',
  },
  {
    // Se entrega en mano: no lleva guía ni estado y no dispara el correo al cliente.
    id: INTERNAL_DISPATCH_CARRIER,
    label: INTERNAL_DISPATCH_CARRIER,
    logo: '/img/despacho-interno.svg',
    logoDark: '/img/despacho-interno-dark.svg',
    favicon: '/img/despacho-interno-favicon.svg',
  },
  {
    // Se entrega con un distribuidor local: igual que el despacho interno, sin guía ni estado,
    // pero sí permite notificar al cliente. Comparte el logotipo y el isotipo del interno.
    id: LOCAL_DISPATCH_CARRIER,
    label: LOCAL_DISPATCH_CARRIER,
    logo: '/img/despacho-interno.svg',
    logoDark: '/img/despacho-interno-dark.svg',
    favicon: '/img/despacho-interno-favicon.svg',
  },
];

const normalizeCarrierName = (value: string) =>
  value.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Reconoce el nombre guardado aunque venga con otra capitalización o sin tildes: así un envío con
 * «interrapidisimo» sigue apareciendo seleccionado y con su logotipo.
 */
export function findShipmentCarrier(value: string | null | undefined): ShipmentCarrier | null {
  const key = normalizeCarrierName(value ?? '');
  if (!key) return null;
  return shipmentCarrierCatalog.find((carrier) => normalizeCarrierName(carrier.id) === key) ?? null;
}
