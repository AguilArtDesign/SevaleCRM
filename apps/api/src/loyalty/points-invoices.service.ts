import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type PointsInvoiceStatus,
  type PointsRedemptionStatus,
} from '../generated/prisma/client.js';
import type {
  PointsAccountLookupInput,
  PointsAccrualInput,
  PointsInvoiceListQuery,
  PointsInvoiceSearchInput,
  PointsUatInvoiceInput,
} from '@sevale/validation';
import { describePointsError } from '@sevale/shared';
import { hasGlobalScope } from '@sevale/permissions';
import {
  SiigoService,
  type SiigoInvoice,
  type SiigoInvoiceItem,
} from '../integrations/siigo/siigo.service.js';
import {
  IntegrationAuthenticationException,
  IntegrationRequestRejectedException,
  IntegrationResourceMissingException,
} from '../integrations/integration-http.js';
import {
  PointsAccountNotFoundError,
  PointsAccrualRejectedError,
  PointsCancellationRejectedError,
  PuntosColombiaService,
  puntoColombiaDate,
  type PointsBalance,
  type TransactionIdentifier,
} from '../integrations/puntos-colombia/puntos-colombia.service.js';
import { puntosColombiaConfig } from '../integrations/puntos-colombia/puntos-colombia-config.js';
import { IntegrationLogsService } from '../integration-logs/integration-logs.service.js';
import {
  PointsInvoicesRepository,
  type PointsInvoiceWithAccrual,
} from './points-invoices.repository.js';
import { PointsRedemptionsRepository } from './points-redemptions.repository.js';
import { serializeRedemption } from './points-redemption-view.js';
import { PointsLocationService } from './points-location.service.js';

/** Regla fija acordada: cada $1.000 de la factura valen un punto, redondeando hacia abajo. */
export function pointsForTotal(total: Prisma.Decimal | number): number {
  const amount = total instanceof Prisma.Decimal ? total : new Prisma.Decimal(total);
  return amount.dividedBy(1000).floor().toNumber();
}

export type SessionUser = { id: string; role: string };

function businessError(
  type: typeof BadRequestException,
  code: string,
  message: string,
): BadRequestException {
  return new type({ success: false, error: { code, message } });
}

/**
 * Un error ambiguo deja la acumulación abierta; uno definitivo permite reintentar. Un
 * `POS_DUPLICATE_TRANSACTION` entra aquí: el proveedor ya conoce ese identificador, así que pudo
 * haber acreditado. Sin correlacionar no es ni un fallo definitivo ni un éxito, y reintentar con
 * otro identificador arriesga una segunda acumulación.
 */
/**
 * Un error ambiguo deja la acumulación abierta; uno definitivo permite reintentar.
 *
 * Lo ambiguo es lo que no se sabe si el proveedor aplicó: un timeout, un `5xx` o una transacción que
 * ya conoce y que por tanto pudo haber acreditado. Un rechazo `4xx` no acreditó nada, así que la
 * factura queda fallida y se puede reintentar cuando el cliente resuelva el motivo.
 */
function isAmbiguous(error: unknown): boolean {
  if (error instanceof PointsAccrualRejectedError) {
    // Lo único de un rechazo que no se puede reintentar a ciegas.
    return error.resultCode === 'POS_DUPLICATE_TRANSACTION';
  }
  if (
    error instanceof IntegrationRequestRejectedException ||
    error instanceof IntegrationResourceMissingException
  ) {
    return false;
  }
  return (
    error instanceof GatewayTimeoutException ||
    (typeof error === 'object' &&
      error !== null &&
      'getStatus' in error &&
      typeof (error as { getStatus: () => number }).getStatus === 'function' &&
      (error as { getStatus: () => number }).getStatus() >= 500)
  );
}

/**
 * Código que dejó el proveedor, para la fila. Es el que permite el diagnóstico y el que sirve para
 * buscar el caso en su documentación; el código interno (`POINTS_*`) se reserva para responder al
 * panel, que es quien decide qué hacer con el estado.
 */
function providerCodeOf(error: unknown): string | null {
  if (error instanceof PointsAccrualRejectedError) return error.resultCode;
  if (error instanceof PointsCancellationRejectedError) return error.resultCode;
  if (error instanceof IntegrationRequestRejectedException) return error.providerCode;
  return null;
}

/**
 * Motivo tal como lo dio el proveedor, para guardarlo en la fila. El panel no lo muestra al
 * comercial —ahí va un texto corto— pero sí es lo que alimenta el diagnóstico del administrador.
 */
function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length <= 300) return error.message;
  return fallback;
}

/**
 * Código con el que el panel decide qué hacer. Un error de transporte trae su propio código
 * genérico (`INTEGRATION_REQUEST_FAILED`), que no distingue un fallo definitivo de uno ambiguo, así
 * que solo se respeta un código propio del módulo.
 */
function errorCode(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'getResponse' in error) {
    const response = (error as { getResponse: () => unknown }).getResponse();
    if (
      typeof response === 'object' &&
      response !== null &&
      'error' in response &&
      typeof (response as { error?: { code?: unknown } }).error?.code === 'string'
    ) {
      const code = (response as { error: { code: string } }).error.code;
      if (code.startsWith('POINTS_')) return code;
    }
  }
  return fallback;
}

function serializeInvoice(
  invoice: PointsInvoiceWithAccrual,
  sellerName: string | null = null,
  options: { diagnosis?: boolean } = {},
) {
  const [accrual] = invoice.accruals;
  return {
    id: invoice.id,
    source: invoice.source,
    siigoInvoiceId: invoice.siigoInvoiceId,
    name: invoice.name,
    invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
    sellerId: invoice.sellerId,
    sellerName,
    customerIdentification: invoice.customerIdentification,
    customerDocumentType: invoice.customerDocumentType,
    total: invoice.total.toFixed(2),
    itemCount: invoice.itemCount,
    points: invoice.points,
    status: invoice.status,
    completedAt: invoice.completedAt,
    createdBy: invoice.createdBy,
    createdAt: invoice.createdAt,
    accrual: accrual
      ? {
          ...accrual,
          balanceValueInMoney: accrual.balanceValueInMoney?.toFixed(2) ?? null,
          /**
           * El mensaje que ve el comercial es corto y depende del estado, no del texto del proveedor:
           * «valor inferior al monto mínimo permitido» no le dice nada en el mostrador. El detalle
           * técnico sigue guardado en la fila y es lo que alimenta el diagnóstico del administrador.
           */
          errorMessage: options.diagnosis ? accrual.errorMessage : shortAccrualFailure(accrual),
          revocationErrorMessage: options.diagnosis
            ? accrual.revocationErrorMessage
            : shortRevocationFailure(accrual),
          /**
           * Traducción del error para quien administra. Solo viaja al administrador: el comercial ve
           * el mensaje corto, y un `POS_LOCATION_NOT_OF_PARTNER` no le dice nada.
           */
          diagnosis: options.diagnosis
            ? describePointsError({
                code: accrual.errorCode,
                message: accrual.errorMessage,
                service: 'Acumulación',
              })
            : null,
          revocationDiagnosis: options.diagnosis
            ? describePointsError({
                code: accrual.revocationErrorCode,
                message: accrual.revocationErrorMessage,
                service: 'Acumulación',
              })
            : null,
        }
      : null,
  };
}

/**
 * Texto corto según el estado de la acumulación. Sin error no hay nada que decir; con uno ambiguo, el
 * operador necesita saber que no puede reintentar a ciegas.
 */
function shortAccrualFailure(accrual: { errorCode: string | null; status: string }): string | null {
  if (!accrual.errorCode) return null;
  return accrual.status === 'UNVERIFIED'
    ? 'No se pudo confirmar la acumulación.'
    : 'No se pudo acumular los puntos.';
}

function shortRevocationFailure(accrual: {
  revocationErrorCode: string | null;
  revocationStatus: string | null;
}): string | null {
  if (!accrual.revocationErrorCode) return null;
  return accrual.revocationStatus === 'UNVERIFIED'
    ? 'No se pudo confirmar la anulación.'
    : 'No se pudo anular los puntos.';
}

/**
 * Producto del inventario que corresponde a una línea de la factura. Es solo la parte que el panel
 * necesita para pintar la miniatura y el nombre; el precio y la cantidad salen de Siigo.
 */
export type PointsInvoiceProductView = {
  sku: string;
  productName: string;
  imageUrl: string | null;
  store: string;
};

/** Línea de la factura cruzada con el inventario local por SKU. */
export type PointsInvoiceItemView = SiigoInvoiceItem & {
  product: PointsInvoiceProductView | null;
};

/**
 * Líneas guardadas como JSON. Se validan al leer: una fila vieja o alterada no debe romper el
 * detalle. Una lista inválida se trata como ausente y se vuelve a pedir a Siigo.
 */
function storedInvoiceItems(value: Prisma.JsonValue | null): SiigoInvoiceItem[] | null {
  if (!Array.isArray(value)) return null;
  const items: SiigoInvoiceItem[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    const { code, description, quantity, price, total } = record;
    if (
      typeof code !== 'string' ||
      typeof description !== 'string' ||
      typeof quantity !== 'number' ||
      typeof price !== 'number' ||
      typeof total !== 'number'
    ) {
      return null;
    }
    items.push({ code, description, quantity, price, total });
  }
  return items;
}

function serializeBalance(balance: PointsBalance) {
  return {
    name: balance.name,
    pointsAmount: balance.pointsAmount,
    pointsValueInMoney: balance.pointsValueInMoney,
    allowAccrual: balance.allowAccrual,
    allowRedemption: balance.allowRedemption,
  };
}

/**
 * Qué estados del filtro miran las facturas. `PENDING_INVOICE` significa que el filtro no puede
 * devolver facturas: pedir las que están pendientes de factura solo puede dar redenciones.
 */
function hasInvoiceStatus(status: PointsInvoiceListQuery['status']): boolean {
  // `PENDING_INVOICE` es un estado exclusivo de la redención: la factura nunca espera factura.
  return status !== 'PENDING_INVOICE';
}

/**
 * Lo mismo para las redenciones. `REVOKING`/`REVOKED` sí las miran: una redención también se puede
 * anular, así que el filtro tiene que poder devolverlas.
 */
function hasRedemptionStatus(status: PointsInvoiceListQuery['status']): boolean {
  return status !== 'PENDING';
}

/**
 * El estado del filtro traducido al de cada tabla. `IN_PROGRESS` agrupa los dos estados que solo
 * existen mientras el proveedor responde, para no ofrecer dos opciones que casi nunca aparecen.
 */
function invoiceStatusFilter(
  status: PointsInvoiceListQuery['status'],
): PointsInvoiceStatus | { in: PointsInvoiceStatus[] } {
  if (status === 'IN_PROGRESS') return { in: ['PROCESSING', 'REVOKING'] };
  // `hasInvoiceStatus` ya descartó `PENDING_INVOICE`, que no existe en la factura.
  return status as PointsInvoiceStatus;
}

function redemptionStatusFilter(
  status: PointsInvoiceListQuery['status'],
): PointsRedemptionStatus | { in: PointsRedemptionStatus[] } {
  if (status === 'IN_PROGRESS') return { in: ['PROCESSING', 'REVOKING'] };
  // `hasRedemptionStatus` ya descartó `PENDING`, que no existe en la redención.
  return status as PointsRedemptionStatus;
}

function invoiceWhere(query: PointsInvoiceListQuery): Prisma.PointsInvoiceWhereInput {
  return {
    ...(query.status === 'all' ? {} : { status: invoiceStatusFilter(query.status) }),
    // Por el comercial que la registró, no por seller: el seller se comparte entre varios usuarios.
    ...(query.ownerId ? { createdByUserId: query.ownerId } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search } },
            { customerIdentification: { contains: query.search } },
          ],
        }
      : {}),
    ...(query.dateFrom || query.dateTo
      ? {
          invoiceDate: {
            ...(query.dateFrom ? { gte: query.dateFrom } : {}),
            ...(query.dateTo ? { lte: query.dateTo } : {}),
          },
        }
      : {}),
  };
}

function redemptionWhere(query: PointsInvoiceListQuery): Prisma.PointsRedemptionWhereInput {
  // Búsqueda y fecha usan las dos `OR`, así que se combinan con `AND`: en un mismo objeto la segunda
  // clave `OR` pisaría a la primera y el filtro de fecha se perdería.
  const conditions: Prisma.PointsRedemptionWhereInput[] = [];
  if (query.status !== 'all') {
    conditions.push({ status: redemptionStatusFilter(query.status) });
  }
  // Igual que en las facturas: el comercial que la registró, porque el seller se comparte.
  if (query.ownerId) {
    conditions.push({ createdByUserId: query.ownerId });
  }
  if (query.search) {
    conditions.push({
      OR: [
        { invoiceName: { contains: query.search } },
        { documentNumber: { contains: query.search } },
        { customerName: { contains: query.search } },
      ],
    });
  }
  /**
   * La fecha de una redención es la de su factura o, mientras no la tenga, la del día en que se
   * redimió: es la única que existe para ordenarla y filtrarla.
   */
  if (query.dateFrom || query.dateTo) {
    const range = {
      ...(query.dateFrom ? { gte: query.dateFrom } : {}),
      ...(query.dateTo ? { lte: query.dateTo } : {}),
    };
    conditions.push({
      OR: [{ invoiceDate: range }, { invoiceDate: null, createdAt: range }],
    });
  }
  return conditions.length > 0 ? { AND: conditions } : {};
}

@Injectable()
export class PointsInvoicesService {
  private readonly logger = new Logger(PointsInvoicesService.name);

  constructor(
    private readonly invoices: PointsInvoicesRepository,
    private readonly redemptions: PointsRedemptionsRepository,
    private readonly siigo: SiigoService,
    private readonly puntos: PuntosColombiaService,
    private readonly logs: IntegrationLogsService,
    private readonly location: PointsLocationService,
  ) {}

  async list(query: PointsInvoiceListQuery, user: SessionUser) {
    const diagnosis = user.role === 'ADMIN';
    /**
     * El comercial solo ve lo suyo: el filtro por comercial no se toma del navegador, se fuerza al
     * usuario de la sesión. Los roles con alcance global (ADMIN y SUPERVISOR) conservan el filtro
     * opcional de la barra y, sin él, ven todo el panel.
     */
    const scopedQuery: PointsInvoiceListQuery = hasGlobalScope(user.role)
      ? query
      : { ...query, ownerId: user.id };
    /**
     * El panel muestra dos operaciones distintas. Cada tabla aporta sus filas y se mezclan aquí: la
     * página no se puede pedir a una sola tabla porque una acumulación y una redención del mismo día
     * se alternan. Se piden las primeras `page × pageSize` de cada lado, ordenadas las dos por
     * `createdAt`, que es la misma clave con la que se mezclan; luego se corta la página que toca.
     */
    const take = query.page * query.pageSize;
    const showsInvoices = hasInvoiceStatus(query.status);
    // Una redención también la registró un comercial, así que el filtro por comercial la alcanza.
    const showsRedemptions = hasRedemptionStatus(query.status);

    const [invoiceRows, invoiceTotal, redemptionRows, redemptionTotal] = await Promise.all([
      showsInvoices
        ? this.invoices.listSlice(invoiceWhere(scopedQuery), take)
        : Promise.resolve([]),
      showsInvoices ? this.invoices.count(invoiceWhere(scopedQuery)) : Promise.resolve(0),
      showsRedemptions
        ? this.redemptions.listSlice(redemptionWhere(scopedQuery), take)
        : Promise.resolve([]),
      showsRedemptions ? this.redemptions.count(redemptionWhere(scopedQuery)) : Promise.resolve(0),
    ]);

    const names = await this.sellerNames(invoiceRows.map((row) => row.sellerId));
    const rows = [
      ...invoiceRows.map((row) => ({
        // La entrada más reciente del panel es la que se creó de última, no la que tiene la fecha
        // de factura más nueva: una factura registrada hoy con fecha de hoy a medianoche se
        // quedaría debajo de un pago mixto hecho esta mañana.
        at: row.createdAt.getTime(),
        kind: 'ACCRUAL' as const,
        payload: serializeInvoice(
          row,
          row.sellerId === null ? null : (names.get(row.sellerId) ?? null),
          { diagnosis },
        ),
      })),
      ...redemptionRows.map((row) => ({
        at: row.createdAt.getTime(),
        kind: 'REDEMPTION' as const,
        payload: serializeRedemption(row, { diagnosis }),
      })),
    ].sort((first, second) => second.at - first.at);

    const total = invoiceTotal + redemptionTotal;
    const start = (query.page - 1) * query.pageSize;
    return {
      data: rows
        .slice(start, start + query.pageSize)
        .map(({ kind, payload }) => ({ ...payload, kind })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  /**
   * Si una factura con ese nombre ya está registrada en el panel. Lo consulta el pago mixto antes de
   * asociar su factura: una factura registrada para acumular no puede documentar además un pago mixto.
   */
  async isInvoiceRegistered(name: string): Promise<boolean> {
    return (await this.invoices.byName(name)) !== null;
  }

  /**
   * Una factura con su acumulación. El diagnóstico del error solo viaja al administrador: el
   * comercial ve el mensaje corto, que es el que entiende.
   */
  async detail(id: number, user?: SessionUser) {
    return (await this.invoicePayload(id, user)).payload;
  }

  /**
   * Vista del modal de detalle: la factura y sus productos, cruzados con el inventario por SKU. Los
   * productos solo se piden aquí; el listado y las respuestas de operación no consultan Siigo por
   * una fila que nadie está mirando.
   */
  async detailWithProducts(id: number, user?: SessionUser) {
    const { invoice, payload } = await this.invoicePayload(id, user);
    return { ...payload, items: await this.invoiceItems(invoice) };
  }

  private async invoicePayload(id: number, user?: SessionUser) {
    const invoice = await this.invoices.detail(id);
    if (!invoice) throw new NotFoundException('La factura no existe en el panel.');
    // El listado ya está acotado al comercial, pero el detalle se puede pedir por id: aquí se
    // vuelve a comprobar que la factura sea suya antes de devolverla.
    if (user) this.assertOwned(invoice, user);
    const names = await this.sellerNames([invoice.sellerId]);
    return {
      invoice,
      payload: serializeInvoice(
        invoice,
        invoice.sellerId === null ? null : (names.get(invoice.sellerId) ?? null),
        { diagnosis: user?.role === 'ADMIN' },
      ),
    };
  }

  /**
   * Productos de la factura: primero el snapshot guardado; si no lo hay —una fila anterior a la
   * columna o con un JSON inválido— se consulta Siigo una vez y se guarda. Devuelve `null` si Siigo
   * no responde: el modal sigue mostrando la factura y solo omite las líneas, en vez de convertirse
   * en un error. Una factura UAT no existe en Siigo y su lista vacía no es un fallo.
   */
  private async invoiceItems(
    invoice: PointsInvoiceWithAccrual,
  ): Promise<PointsInvoiceItemView[] | null> {
    if (invoice.source !== 'SIIGO') return [];
    const snapshot = storedInvoiceItems(invoice.items);
    if (snapshot) return this.withInventoryProducts(snapshot);
    try {
      const siigoInvoice = await this.siigo.findInvoiceByName(invoice.name);
      if (!siigoInvoice) return null;
      const items = await this.withInventoryProducts(siigoInvoice.items);
      try {
        await this.invoices.saveItems(invoice.id, siigoInvoice.items);
      } catch {
        // El snapshot es una optimización: si no se guarda, el detalle igual muestra las líneas.
        this.logger.warn(`No se pudo guardar el snapshot de ${invoice.name}.`);
      }
      return items;
    } catch {
      this.logger.warn(`No se pudieron consultar los productos de ${invoice.name} en Siigo.`);
      return null;
    }
  }

  /** Completa cada línea con el producto del inventario cuyo SKU coincide. */
  private async withInventoryProducts(items: SiigoInvoiceItem[]): Promise<PointsInvoiceItemView[]> {
    const codes = [...new Set(items.map((item) => item.code).filter(Boolean))];
    const products = codes.length === 0 ? [] : await this.invoices.productsBySkus(codes);
    const bySku = new Map(products.map((product) => [product.sku, product]));
    return items.map((item) => ({
      ...item,
      product: bySku.get(item.code) ?? null,
    }));
  }

  /**
   * Nombre del vendedor para la tabla. Primero se busca entre los usuarios del CRM, que es la
   * fuente natural; si el `sellerId` de la factura no corresponde a ninguno (vendedores históricos
   * o cuentas de Siigo que nunca se dieron de alta aquí), se consulta Siigo para no mostrar el
   * número suelto. Un fallo de Siigo no rompe el listado: la columna cae al número.
   */
  private async sellerNames(ids: (number | null)[]) {
    const distinct = [...new Set(ids.filter((id): id is number => id !== null))];
    const rows = await this.invoices.sellerNames(distinct);
    const names = new Map<number, string>();
    for (const row of rows) {
      if (row.sellerId !== null) names.set(row.sellerId, row.name);
    }
    await Promise.all(
      distinct
        .filter((id) => !names.has(id))
        .map(async (id) => {
          try {
            const name = await this.siigo.sellerName(id);
            if (name) names.set(id, name);
          } catch {
            // Sin nombre el panel muestra `Siigo #id`, que sigue siendo identificable.
          }
        }),
    );
    return names;
  }

  /** Prefijos disponibles para el buscador del administrador. */
  async prefixOptions() {
    const users = await this.invoices.invoicePrefixes();
    return users
      .filter((user) => user.siigoInvoicePrefix)
      .map((user) => ({
        prefix: user.siigoInvoicePrefix as string,
        sellerId: user.sellerId,
        userName: user.name,
        /** Identifica al comercial en el CRM: el seller ya no sirve, porque se comparte. */
        userId: user.id,
      }));
  }

  /**
   * Consulta la factura en Siigo y devuelve la vista previa, sin guardarla. El prefijo lo pone el
   * backend: el navegador solo manda el número, así que no puede pedir la factura de otro seller.
   */
  async search(input: PointsInvoiceSearchInput, user: SessionUser) {
    const { prefix, sellerId } = await this.resolveInvoicePrefix(user, input.ownerId);
    const name = `${prefix}${input.number}`;
    const invoice = await this.siigo.findInvoiceByName(name);
    if (!invoice) {
      throw businessError(
        NotFoundException,
        'POINTS_INVOICE_NOT_FOUND',
        `No encontramos la factura ${name} en Siigo.`,
      );
    }
    // La pertenencia se comprueba contra el seller que devuelve Siigo, no contra el prefijo: varios
    // sellers comparten prefijo y compartirlo no da acceso a sus facturas. Los roles con alcance
    // global operan en nombre de cualquier comercial.
    if (!hasGlobalScope(user.role) && sellerId !== invoice.sellerId) {
      throw businessError(
        ForbiddenException,
        'POINTS_INVOICE_NOT_OWNED',
        'La factura pertenece a otro vendedor.',
      );
    }
    const existing = await this.invoices.bySiigoId(invoice.id);
    return {
      invoice: {
        id: invoice.id,
        name: invoice.name,
        date: invoice.date,
        sellerId: invoice.sellerId,
        total: invoice.total.toFixed(2),
        customerIdentification: invoice.customerIdentification,
        itemCount: invoice.itemCount,
        points: pointsForTotal(invoice.total),
      },
      /** Ya registrada: el panel ofrece abrir su fila en lugar de duplicarla. */
      existingId: existing?.id ?? null,
    };
  }

  /** Registra la factura ya validada. Se vuelve a consultar Siigo: el navegador no es la fuente. */
  async register(input: PointsInvoiceSearchInput, user: SessionUser) {
    const { prefix, sellerId } = await this.resolveInvoicePrefix(user, input.ownerId);
    const name = `${prefix}${input.number}`;
    const invoice = await this.siigo.findInvoiceByName(name);
    if (!invoice) {
      throw businessError(
        NotFoundException,
        'POINTS_INVOICE_NOT_FOUND',
        `No encontramos la factura ${name} en Siigo.`,
      );
    }
    if (!hasGlobalScope(user.role) && sellerId !== invoice.sellerId) {
      throw businessError(
        ForbiddenException,
        'POINTS_INVOICE_NOT_OWNED',
        'La factura pertenece a otro vendedor.',
      );
    }
    const existing = await this.invoices.bySiigoId(invoice.id);
    if (existing) return this.detail(existing.id, user);
    // Una factura que ya documentó un pago mixto no se registra para acumular: la venta ya movió
    // puntos y volver a acumular sobre ella los duplicaría. La comprobación es solo para `MIXED`.
    if (await this.redemptions.mixedInvoiceNameTaken(invoice.name)) {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_USED_BY_MIXED',
        'Esta factura ya se usó en un pago mixto.',
      );
    }

    const points = pointsForTotal(invoice.total);
    if (points <= 0) {
      throw businessError(
        BadRequestException,
        'POINTS_INVOICE_TOO_SMALL',
        'La factura no alcanza el mínimo de $1.000.',
      );
    }
    const created = await this.invoices.create({
      source: 'SIIGO',
      siigoInvoiceId: invoice.id,
      name: invoice.name,
      invoiceDate: new Date(`${invoice.date}T00:00:00.000Z`),
      sellerId: invoice.sellerId,
      customerIdentification: invoice.customerIdentification,
      total: new Prisma.Decimal(invoice.total.toFixed(2)),
      itemCount: invoice.itemCount,
      // Las líneas de una factura emitida no cambian: se guardan aquí para que el detalle no
      // dependa de Siigo en cada apertura.
      items: invoice.items,
      points,
      status: 'PENDING',
      createdByUserId: user.id,
    });
    return this.detail(created.id, user);
  }

  /**
   * Alta manual de una factura de prueba. Existe porque en UAT no hay facturas de Siigo con los datos
   * que el proveedor tiene cargados, y probar la acumulación exigía sembrarlas por código. La factura
   * nace `PENDING` y marcada como `UAT_SEED`, así que nunca se confunde con una real: la tabla la
   * distingue con su chip y no guarda `siigoInvoiceId`.
   */
  async createUat(input: PointsUatInvoiceInput, user: SessionUser) {
    const total = new Prisma.Decimal(input.total);
    const points = pointsForTotal(total);
    if (points <= 0) {
      throw businessError(
        BadRequestException,
        'POINTS_INVOICE_TOO_SMALL',
        'La factura no alcanza el mínimo de $1.000.',
      );
    }
    if (await this.invoices.byName(input.name)) {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_DUPLICATE',
        `La factura ${input.name} ya está en el panel.`,
      );
    }

    const created = await this.invoices.create({
      source: 'UAT_SEED',
      siigoInvoiceId: null,
      name: input.name,
      invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
      sellerId: null,
      customerIdentification: input.customerIdentification,
      customerDocumentType: input.documentType,
      total,
      // El formulario no pide líneas de producto y el dato no interviene en la acumulación.
      itemCount: 1,
      points,
      status: 'PENDING',
      createdByUserId: user.id,
    });
    this.logger.log(`Factura de prueba ${created.name} agregada por ${user.id}.`);
    return this.detail(created.id, user);
  }

  /**
   * Consulta de cuenta: valida en Puntos Colombia si el cliente puede acumular. El punto de venta es
   * el del usuario que opera, así que la consulta no se puede hacer sin uno.
   */
  async lookupAccount(input: PointsAccountLookupInput, user: SessionUser) {
    const locationCode = await this.location.requireLocationCode(user.id);
    try {
      const balance = await this.puntos.lookupAccount(
        input.documentNumber,
        input.documentType,
        locationCode,
      );
      return { found: true as const, balance: serializeBalance(balance) };
    } catch (error) {
      if (error instanceof PointsAccountNotFoundError) return { found: false as const };
      throw error;
    }
  }

  /**
   * Acumula los puntos de una factura. Todo lo que viaja al proveedor sale de la factura guardada y
   * de la configuración, nunca del navegador: el único dato del operador son el documento y su tipo.
   */
  async accrue(id: number, input: PointsAccrualInput, user: SessionUser) {
    const invoice = await this.invoices.detail(id);
    if (!invoice) throw new NotFoundException('La factura no existe en el panel.');
    this.assertOwned(invoice, user);
    // Una factura que ya documentó un pago mixto no puede acumular otra vez: la venta ya movió puntos.
    if (await this.redemptions.mixedInvoiceNameTaken(invoice.name)) {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_USED_BY_MIXED',
        'Esta factura ya se usó en un pago mixto.',
      );
    }

    // El punto de venta es de quien opera: sin él no se acumula, y se valida antes de tocar la factura.
    const locationCode = await this.location.requireLocationCode(user.id);

    // Se revalida la cuenta antes de acumular: el estado del botón no es una garantía.
    const balance = await this.puntos
      .lookupAccount(input.documentNumber, input.documentType, locationCode)
      .catch((error) => {
        if (error instanceof PointsAccountNotFoundError) {
          throw businessError(
            BadRequestException,
            'POINTS_ACCOUNT_NOT_FOUND',
            'El cliente no está registrado en Puntos Colombia.',
          );
        }
        throw error;
      });
    if (!balance.allowAccrual) {
      throw businessError(
        BadRequestException,
        'POINTS_ACCOUNT_NOT_ENABLED',
        'La cuenta no permite acumular puntos.',
      );
    }

    // El identificador se genera y se guarda antes del envío: si el resultado es incierto, no se
    // puede regenerar, porque es lo que le permite conciliar la operación.
    const transactionIdentifier: TransactionIdentifier = {
      terminalId: this.terminalId(),
      transactionId: invoice.name,
      cashierId: this.cashierId(),
      locationCode,
      transactionDate: puntoColombiaDate(),
      nut: invoice.name,
    };

    const claim = await this.invoices.claim(id, user.id, {
      documentNumber: input.documentNumber,
      documentType: input.documentType,
      transactionIdentifier: transactionIdentifier,
    });
    if (claim.outcome === 'NOT_FOUND')
      throw new NotFoundException('La factura no existe en el panel.');
    if (claim.outcome === 'ALREADY_COMPLETED') {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_ALREADY_ACCRUED',
        'Esta factura ya acumuló sus puntos.',
      );
    }
    if (claim.outcome === 'IN_PROGRESS') {
      throw businessError(
        ConflictException,
        'POINTS_ACCRUAL_IN_PROGRESS',
        'La acumulación está en curso.',
      );
    }
    if (claim.outcome === 'UNVERIFIED') {
      throw businessError(
        ConflictException,
        'POINTS_ACCRUAL_UNVERIFIED',
        'La acumulación anterior quedó por verificar.',
      );
    }
    if (claim.outcome === 'REVOKED') {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_REVOKED',
        'Esta factura ya fue revocada.',
      );
    }

    try {
      const result = await this.puntos.processSale(
        input.documentNumber,
        input.documentType,
        transactionIdentifier,
        claim.points,
      );
      await this.invoices.markCompleted(id, claim.accrualId, result);
      // El saldo en pesos se consulta aparte: si falla, la acumulación sigue siendo un éxito.
      const valueInMoney = await this.puntos
        .lookupAccount(input.documentNumber, input.documentType, locationCode)
        .then((updated) => updated.pointsValueInMoney)
        .catch(() => null);
      if (valueInMoney !== null) {
        await this.invoices.recordBalanceValue(claim.accrualId, valueInMoney);
      }
      await this.logs.record({
        integration: 'PUNTOS_COLOMBIA',
        operation: 'accrual.processsale',
        outcome: 'SUCCESS',
        code: 'POINTS_ACCRUED',
        message: `Factura ${invoice.name}: ${result.pointsEarned} puntos acreditados.`,
        responseBody: result,
        referenceType: 'POINTS_INVOICE',
        referenceId: id,
        userId: user.id,
      });
      return this.detail(id, user).then((updated) => ({
        invoice: updated,
        pointsEarned: result.pointsEarned,
        pointsBalance: result.pointsBalance,
        balanceValueInMoney: valueInMoney,
      }));
    } catch (error) {
      const unverified = isAmbiguous(error);
      const code = errorCode(
        error,
        unverified ? 'POINTS_ACCRUAL_UNVERIFIED' : 'POINTS_ACCRUAL_FAILED',
      );
      // La fila guarda el código y el motivo del proveedor: es lo que alimenta su diagnóstico.
      const storedCode = providerCodeOf(error) ?? code;
      const storedMessage = safeMessage(error, 'No se pudo acumular los puntos.');
      // Lo que ve el comercial es corto y depende del estado: el detalle técnico no le dice nada.
      const clientMessage = unverified
        ? 'No se pudo confirmar la acumulación.'
        : 'No se pudo acumular los puntos.';
      await this.invoices.markFailed(id, claim.accrualId, storedCode, storedMessage, unverified);
      this.logger.warn(`Acumulación de ${invoice.name} falló (${code}).`);
      throw new BadGatewayException({
        success: false,
        error: { code, message: clientMessage },
      });
    }
  }

  /**
   * Quita una factura del panel.
   *
   * Una factura de Siigo solo se puede borrar mientras no se haya operado en Puntos Colombia: una
   * acumulada o revocada tiene puntos reales en el programa y su borrado perdería el rastro, y una
   * que quedó por verificar necesita conciliarse antes.
   *
   * Una factura de prueba se borra en cualquier estado: existe para ensayar la acumulación y tiene que
   * poder retirarse al terminar el ensayo, aunque haya quedado completada. La regla vive también en el
   * repositorio, que es quien la aplica con la condición dentro de la transacción.
   */
  async remove(id: number, user: SessionUser) {
    const invoice = await this.invoices.detail(id);
    if (!invoice) throw new NotFoundException('La factura no existe en el panel.');
    this.assertOwned(invoice, user);

    const result = await this.invoices.remove(id);
    if (result.outcome === 'NOT_FOUND') {
      throw new NotFoundException('La factura no existe en el panel.');
    }
    if (result.outcome === 'NOT_DELETABLE') {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_NOT_DELETABLE',
        'Esta factura ya se operó en Puntos Colombia.',
      );
    }
    this.logger.log(`Factura ${result.name} eliminada del panel por ${user.id}.`);
    return { success: true as const, name: result.name };
  }

  /**
   * Anula los puntos ya acreditados de una factura. Necesita dos identificadores: el original, que
   * quedó guardado cuando se acumuló, y uno nuevo para la anulación. El nuevo se genera y se guarda
   * antes del envío, igual que en la acumulación, para que un resultado incierto siga siendo
   * conciliable.
   */
  async revoke(id: number, user: SessionUser) {
    const invoice = await this.invoices.detail(id);
    if (!invoice) throw new NotFoundException('La factura no existe en el panel.');
    this.assertOwned(invoice, user);
    const accrual = invoice.accruals[0];
    if (!accrual) {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_NOT_ACCRUED',
        'La factura no tiene puntos acumulados.',
      );
    }

    // El identificador original se reutiliza tal cual: es el que el proveedor reconoce. El de la
    // anulación lleva el punto de venta de quien la ejecuta.
    const locationCode = await this.location.requireLocationCode(user.id);
    const original = accrual.transactionIdentifier as unknown as TransactionIdentifier;
    const cancellation: TransactionIdentifier = {
      terminalId: this.terminalId(),
      transactionId: invoice.name,
      cashierId: this.cashierId(),
      locationCode,
      transactionDate: puntoColombiaDate(),
      nut: invoice.name,
    };

    const claim = await this.invoices.claimRevocation(id, user.id, { ...cancellation });
    if (claim.outcome === 'NOT_FOUND')
      throw new NotFoundException('La factura no existe en el panel.');
    if (claim.outcome === 'NOT_ACCRUED') {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_NOT_ACCRUED',
        'La factura no tiene puntos acumulados.',
      );
    }
    if (claim.outcome === 'ALREADY_REVOKED') {
      throw businessError(
        ConflictException,
        'POINTS_INVOICE_ALREADY_REVOKED',
        'Esta factura ya fue revocada.',
      );
    }
    if (claim.outcome === 'IN_PROGRESS') {
      throw businessError(
        ConflictException,
        'POINTS_REVOCATION_IN_PROGRESS',
        'La revocación está en curso.',
      );
    }
    if (claim.outcome === 'UNVERIFIED') {
      throw businessError(
        ConflictException,
        'POINTS_REVOCATION_UNVERIFIED',
        'La revocación anterior quedó por verificar.',
      );
    }

    try {
      await this.puntos.cancelTransaction(original, cancellation);
      await this.invoices.markRevoked(id, claim.accrualId);
      await this.logs.record({
        integration: 'PUNTOS_COLOMBIA',
        operation: 'accrual.cancel',
        outcome: 'SUCCESS',
        code: 'POINTS_REVOKED',
        message: `Factura ${invoice.name}: se revocaron ${accrual.pointsEarned ?? accrual.pointsRequested} puntos.`,
        responseBody: { original, cancellation },
        referenceType: 'POINTS_INVOICE',
        referenceId: id,
        userId: user.id,
      });
      return this.detail(id, user);
    } catch (error) {
      // Un rechazo del proveedor es definitivo: reintentar con los mismos datos daría lo mismo. Un
      // 404 de la anulación también lo es: la operación original no existe en el proveedor.
      const rejected =
        error instanceof PointsCancellationRejectedError ||
        error instanceof IntegrationResourceMissingException;
      const unverified =
        !rejected && !(error instanceof IntegrationAuthenticationException) && isAmbiguous(error);
      const code = rejected
        ? 'POINTS_REVOCATION_REJECTED'
        : unverified
          ? 'POINTS_REVOCATION_UNVERIFIED'
          : 'POINTS_REVOCATION_FAILED';
      const storedMessage = safeMessage(error, 'No se pudo anular los puntos.');
      const clientMessage = unverified
        ? 'No se pudo confirmar la anulación.'
        : 'No se pudo anular los puntos.';
      await this.invoices.markRevocationFailed(
        id,
        claim.accrualId,
        providerCodeOf(error) ?? code,
        storedMessage,
        unverified,
      );
      this.logger.warn(`Revocación de ${invoice.name} falló (${code}).`);
      throw new BadGatewayException({
        success: false,
        error: { code, message: clientMessage },
      });
    }
  }

  /**
   * El prefijo sale del usuario que opera. Los roles con alcance global (ADMIN y SUPERVISOR)
   * pueden elegir a nombre de quién trabajan, y lo hacen por **usuario del CRM** y no por seller:
   * varios comerciales comparten el mismo seller desde que el negocio cerró cuentas de Siigo, así
   * que el seller ya no identifica a una persona.
   */
  async resolveInvoicePrefix(
    user: SessionUser,
    requestedOwnerId?: string,
  ): Promise<{ prefix: string; sellerId: number | null; ownerId: string }> {
    if (hasGlobalScope(user.role) && requestedOwnerId) {
      const owner = await this.invoices
        .invoicePrefixes()
        .then((rows) => rows.find((row) => row.id === requestedOwnerId));
      if (!owner?.siigoInvoicePrefix) {
        throw businessError(
          BadRequestException,
          'POINTS_PREFIX_NOT_CONFIGURED',
          'Ese comercial no tiene prefijo de factura.',
        );
      }
      return { prefix: owner.siigoInvoicePrefix, sellerId: owner.sellerId, ownerId: owner.id };
    }
    const own = await this.ownPrefix(user.id);
    if (!own?.siigoInvoicePrefix) {
      throw businessError(
        BadRequestException,
        'POINTS_PREFIX_NOT_CONFIGURED',
        'Tu usuario no tiene prefijo de factura.',
      );
    }
    return { prefix: own.siigoInvoicePrefix, sellerId: own.sellerId, ownerId: own.id };
  }

  /**
   * Una operación de Puntos Colombia pertenece al comercial que la **registró**, no al seller de
   * Siigo: desde que el negocio cerró cuentas que no se usaban, varios comerciales comparten seller y
   * compararlo dejaría que uno operara las facturas del otro. El correo del CRM sí es único por
   * persona, y es lo que distingue a dos usuarios con el mismo seller.
   *
   * Los roles con alcance global (ADMIN y SUPERVISOR) no pasan por aquí: operan en nombre de
   * cualquiera.
   */
  private assertOwned(
    invoice: { source: string; createdByUserId: string | null },
    user: SessionUser,
  ) {
    if (invoice.source !== 'SIIGO' || hasGlobalScope(user.role)) return;
    if (invoice.createdByUserId !== user.id) {
      throw businessError(
        ForbiddenException,
        'POINTS_INVOICE_NOT_OWNED',
        'La factura pertenece a otro comercial.',
      );
    }
  }

  /** El prefijo y el seller del usuario que opera. El prefijo no es único; el seller tampoco. */
  private ownPrefix(userId: string) {
    return this.invoices
      .invoicePrefixes()
      .then((rows) => rows.find((row) => row.id === userId) ?? null);
  }

  private terminalId() {
    return puntosColombiaConfig().terminalId;
  }

  private cashierId() {
    return puntosColombiaConfig().cashierId;
  }
}

export type { SiigoInvoice };
