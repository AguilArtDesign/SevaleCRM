import '../apps/api/src/config/load-environment.js';
import { principalWarehouseStock } from '@sevale/shared';
import { parseWarehouseSnapshot } from '../apps/api/src/common/product-warehouses.js';
import { PrismaService } from '../apps/api/src/database/prisma.service.js';
import { SyncStatus } from '../apps/api/src/generated/prisma/client.js';
import { decimalOrNull, pricesAndStockMatch } from '../apps/api/src/inventory/product-prices.js';

/**
 * Recalcula `siigo_stock` de los productos existentes usando solo la bodega principal (PALI +
 * SERATUS) del snapshot `siigo_warehouses` guardado, y recalcula `sync_status` contra el espejo de
 * WooCommerce. No toca WooCommerce ni las tiendas: después de ejecutarlo, los productos cuya tienda
 * tenía el total de todas las bodegas quedan «Desactualizado» para sincronizarlos desde el CRM.
 *
 * Los productos sin snapshot (nunca se consultó Siigo o no llegó un desglose válido) se omiten y se
 * corrigen en su próxima actualización desde Siigo o n8n. Uso: `--dry-run` solo informa.
 */
const dryRun = process.argv.includes('--dry-run');
const prisma = new PrismaService();

let scanned = 0;
let withoutSnapshot = 0;
let withSnapshot = 0;
let stockChanged = 0;
let statusChanged = 0;
let updated = 0;

try {
  await prisma.$connect();
  const products = await prisma.product.findMany();
  for (const product of products) {
    scanned += 1;
    const warehouses = parseWarehouseSnapshot(product.siigoWarehouses);
    if (warehouses === null) {
      withoutSnapshot += 1;
      continue;
    }
    withSnapshot += 1;
    const stock = principalWarehouseStock(warehouses);
    let syncStatus = product.syncStatus;
    if (syncStatus === SyncStatus.SYNCED || syncStatus === SyncStatus.OUT_OF_SYNC) {
      syncStatus = pricesAndStockMatch(
        {
          priceCop: decimalOrNull(product.siigoPriceCop),
          priceUsd: decimalOrNull(product.siigoPriceUsd),
          priceMxn: decimalOrNull(product.siigoPriceMxn),
          priceEur: decimalOrNull(product.siigoPriceEur),
        },
        {
          priceCop: decimalOrNull(product.wooPriceCop),
          priceUsd: decimalOrNull(product.wooPriceUsd),
          priceMxn: decimalOrNull(product.wooPriceMxn),
          priceEur: decimalOrNull(product.wooPriceEur),
        },
        stock,
        product.wooStock,
      )
        ? SyncStatus.SYNCED
        : SyncStatus.OUT_OF_SYNC;
    }
    if (stock === product.siigoStock && syncStatus === product.syncStatus) continue;
    if (stock !== product.siigoStock) stockChanged += 1;
    if (syncStatus !== product.syncStatus) statusChanged += 1;
    updated += 1;
    if (!dryRun) {
      await prisma.product.update({
        where: { id: product.id },
        data: { siigoStock: stock, syncStatus, updatedAt: product.updatedAt },
      });
    }
  }
} finally {
  await prisma.$disconnect();
}

process.stdout.write(
  [
    `Backfill de stock por bodega${dryRun ? ' (simulación)' : ''}:`,
    `${scanned} productos revisados, ${withSnapshot} con snapshot de bodegas y ${withoutSnapshot} sin snapshot (omitidos).`,
    `${updated} productos ${dryRun ? 'a actualizar' : 'actualizados'}: ${stockChanged} con stock recalculado y ${statusChanged} con estado de sincronización recalculado.`,
    '',
  ].join('\n'),
);
