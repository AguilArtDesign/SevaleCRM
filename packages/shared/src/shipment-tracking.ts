/**
 * Rastreo público de las transportadoras. La URL puede llevar la guía (Coordinadora y FedEx) o ser
 * solo la página de consulta (Interrapidísimo), que no admite parámetros en la URL.
 */
type ShipmentTrackingCarrier = {
  id: string;
  label: string;
  /** La URL identifica la guía; si es falso, el sitio pide el número a mano. */
  includesGuide: boolean;
  buildUrl: (guide: string) => string;
};

const shipmentTrackingCarriers: readonly ShipmentTrackingCarrier[] = [
  {
    id: 'Coordinadora',
    label: 'Coordinadora',
    includesGuide: true,
    buildUrl: (guide) =>
      `https://coordinadora.com/rastreo/rastreo-de-guia/detalle-de-rastreo-de-guia?guia=${encodeURIComponent(guide)}`,
  },
  {
    id: 'FedEx',
    label: 'FedEx',
    includesGuide: true,
    buildUrl: (guide) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(guide)}`,
  },
  {
    id: 'Interrapidísimo',
    label: 'Interrapidísimo',
    includesGuide: false,
    buildUrl: () => 'https://siguetuenvio.interrapidisimo.com/',
  },
];

const normalizeCarrier = (value: string) =>
  value.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

export function findShipmentTrackingCarrier(value: string | null | undefined) {
  const key = normalizeCarrier(value ?? '');
  if (!key) return null;
  return (
    shipmentTrackingCarriers.find((carrier) =>
      [carrier.id, carrier.label].some((name) => normalizeCarrier(name) === key),
    ) ?? null
  );
}

export type ShipmentTracking = { url: string; includesGuide: boolean };

/**
 * URL de rastreo para una guía. `null` si la transportadora no tiene un formato conocido.
 * Interrapidísimo devuelve su página de consulta aunque no pueda identificar la guía en la URL.
 */
export function resolveShipmentTracking(
  carrier: string | null | undefined,
  guide: string | null | undefined,
): ShipmentTracking | null {
  const entry = findShipmentTrackingCarrier(carrier);
  if (!entry) return null;
  const normalizedGuide = guide?.trim() ?? '';
  if (!normalizedGuide && entry.includesGuide) return null;
  return { url: entry.buildUrl(normalizedGuide), includesGuide: entry.includesGuide };
}
