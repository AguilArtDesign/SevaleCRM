/**
 * Solo las bodegas principales de Siigo cuentan como stock disponible: PALI (177) y SERATUS (178).
 * El resto —«Sin asignar» (-1), Sabaneta, Portal 80, Salitre Plaza, etc.— se muestra en el desglose
 * pero no suma para el panel, los pedidos ni la sincronización con las tiendas.
 */
export const PRINCIPAL_WAREHOUSE_IDS = [177, 178] as const;

/** Id con el que el CRM agrupa la bodega principal al mostrar el desglose. */
export const PRINCIPAL_WAREHOUSE_GROUP_ID = 178;

const principalWarehouseIds = new Set<number>(PRINCIPAL_WAREHOUSE_IDS);

export function isPrincipalWarehouseId(id: number): boolean {
  return principalWarehouseIds.has(id);
}

/** Suma únicamente las unidades de las bodegas principales. */
export function principalWarehouseStock(
  warehouses: readonly { id: number; quantity: number }[] | null | undefined,
): number {
  if (!warehouses) return 0;
  return warehouses.reduce(
    (total, warehouse) =>
      isPrincipalWarehouseId(warehouse.id) ? total + warehouse.quantity : total,
    0,
  );
}
