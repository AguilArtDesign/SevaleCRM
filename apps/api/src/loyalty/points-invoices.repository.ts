import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';

export type PointsInvoiceClaim =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'ALREADY_COMPLETED' }
  | { outcome: 'IN_PROGRESS' }
  | { outcome: 'UNVERIFIED' }
  /** Los puntos se anularon en el programa; volver a acumular exigiría un ajuste manual. */
  | { outcome: 'REVOKED' }
  | { outcome: 'CLAIMED'; accrualId: number; points: number };

export type PointsRevocationClaim =
  | { outcome: 'NOT_FOUND' }
  /** Sin acumulación confirmada no hay nada que anular. */
  | { outcome: 'NOT_ACCRUED' }
  | { outcome: 'ALREADY_REVOKED' }
  | { outcome: 'IN_PROGRESS' }
  | { outcome: 'UNVERIFIED' }
  | { outcome: 'CLAIMED'; accrualId: number };

export type NewPointsAccrual = {
  documentNumber: string;
  documentType: string;
  transactionIdentifier: Prisma.InputJsonValue;
};

/**
 * Resultado de quitar una factura del panel. La factura solo se borra si nunca se operó en Puntos
 * Colombia: los demás estados tienen puntos en el programa o un intento sin conciliar.
 */
export type PointsInvoiceRemoval =
  { outcome: 'NOT_FOUND' } | { outcome: 'NOT_DELETABLE' } | { outcome: 'DELETED'; name: string };

const invoiceInclude = {
  createdBy: { select: { id: true, name: true, email: true } },
  accruals: {
    orderBy: { id: 'desc' as const },
    take: 1,
    select: {
      id: true,
      status: true,
      pointsRequested: true,
      pointsEarned: true,
      pointsBalance: true,
      approbationNumber: true,
      balanceValueInMoney: true,
      balanceCheckedAt: true,
      documentNumber: true,
      documentType: true,
      // El identificador original es obligatorio para anular: sin él no hay nada que conciliar.
      transactionIdentifier: true,
      errorCode: true,
      errorMessage: true,
      revocationStatus: true,
      revocationErrorCode: true,
      revocationErrorMessage: true,
      revokedAt: true,
      revokedBy: { select: { id: true, name: true } },
      completedAt: true,
      createdAt: true,
      user: { select: { id: true, name: true } },
    },
  },
} as const;

export type PointsInvoiceWithAccrual = Prisma.PointsInvoiceGetPayload<{
  include: typeof invoiceInclude;
}>;

@Injectable()
export class PointsInvoicesRepository {
  constructor(private readonly prisma: PrismaService) {}

  detail(id: number) {
    return this.prisma.pointsInvoice.findUnique({ where: { id }, include: invoiceInclude });
  }

  /**
   * Primeras `take` filas que cumplen el filtro, para el listado unido del panel. Se ordena por
   * cuándo se registró la fila, igual que las redenciones: el panel mezcla las dos tablas y la
   * entrada más reciente —sin importar de qué tipo— debe quedar arriba.
   */
  listSlice(where: Prisma.PointsInvoiceWhereInput, take: number) {
    return this.prisma.pointsInvoice.findMany({
      where,
      include: invoiceInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  count(where: Prisma.PointsInvoiceWhereInput) {
    return this.prisma.pointsInvoice.count({ where });
  }

  bySiigoId(siigoInvoiceId: string) {
    return this.prisma.pointsInvoice.findUnique({ where: { siigoInvoiceId } });
  }

  byName(name: string) {
    return this.prisma.pointsInvoice.findFirst({ where: { name } });
  }

  /**
   * Borra la factura del panel.
   *
   * Una factura de prueba (`UAT_SEED`) se puede borrar en cualquier estado: existe para ensayar la
   * acumulación y hay que poder retirarla cuando el ensayo termina, incluso si quedó completada o por
   * verificar. Su historial no prueba nada sobre puntos reales.
   *
   * Una factura de Siigo solo se borra cuando nunca llegó a operarse en Puntos Colombia. La condición
   * va en el `where` y no solo en el servicio: así dos peticiones simultáneas no pueden borrar una
   * factura que otra acaba de acumular entre la comprobación y el borrado. `PENDING` es «registrada y
   * sin intentos» y `FAILED` es «se intentó y no acreditó»; los demás estados tienen puntos en el
   * programa o un intento sin conciliar, y su rastro no se puede perder.
   */
  async remove(id: number): Promise<PointsInvoiceRemoval> {
    return this.prisma.$transaction(async (transaction) => {
      const invoice = await transaction.pointsInvoice.findUnique({
        where: { id },
        select: { id: true, name: true, status: true, source: true },
      });
      if (!invoice) return { outcome: 'NOT_FOUND' };

      // Las de prueba se van con sus intentos: el `onDelete: Cascade` del esquema los arrastra.
      if (invoice.source === 'UAT_SEED') {
        const deletedUat = await transaction.pointsInvoice.deleteMany({ where: { id } });
        if (deletedUat.count !== 1) return { outcome: 'NOT_DELETABLE' };
        return { outcome: 'DELETED', name: invoice.name };
      }

      if (invoice.status !== 'PENDING' && invoice.status !== 'FAILED') {
        return { outcome: 'NOT_DELETABLE' };
      }
      // Un intento completado, en curso o sin conciliar bloquea el borrado aunque el estado de la
      // factura diga otra cosa: el historial es la única prueba de lo que pasó con esos puntos.
      const guarded = await transaction.pointsAccrual.count({
        where: { invoiceId: id, status: { in: ['COMPLETED', 'PROCESSING', 'UNVERIFIED'] } },
      });
      if (guarded > 0) return { outcome: 'NOT_DELETABLE' };

      const deleted = await transaction.pointsInvoice.deleteMany({
        where: { id, status: { in: ['PENDING', 'FAILED'] } },
      });
      if (deleted.count !== 1) return { outcome: 'NOT_DELETABLE' };
      return { outcome: 'DELETED', name: invoice.name };
    });
  }

  /** Los prefijos configurados: el administrador elige el contexto cuando un prefijo se repite. */
  invoicePrefixes() {
    return this.prisma.user.findMany({
      where: { siigoInvoicePrefix: { not: null } },
      select: { id: true, name: true, sellerId: true, siigoInvoicePrefix: true },
      orderBy: { name: 'asc' },
    });
  }

  /** Nombre del comercial por `sellerId`, para que la tabla no muestre solo un número. */
  sellerNames(sellerIds: number[]) {
    if (sellerIds.length === 0) return Promise.resolve([]);
    return this.prisma.user.findMany({
      where: { sellerId: { in: sellerIds } },
      select: { sellerId: true, name: true },
    });
  }

  /**
   * Productos del inventario para las líneas de una factura. El SKU de Siigo (`sku`) es único, así
   * que una sola consulta basta; las líneas cuyo producto no esté importado quedan sin coincidencia
   * y el panel las muestra igualmente con los datos de Siigo.
   */
  productsBySkus(skus: string[]) {
    if (skus.length === 0) return Promise.resolve([]);
    return this.prisma.product.findMany({
      where: { sku: { in: skus } },
      select: { sku: true, productName: true, imageUrl: true, store: true },
    });
  }

  /**
   * Guarda el snapshot de líneas de la factura. Se escribe al registrar y, en las filas anteriores,
   * la primera vez que se abre su detalle. Dos aperturas simultáneas escribirían lo mismo.
   */
  saveItems(id: number, items: Prisma.InputJsonValue) {
    return this.prisma.pointsInvoice.update({ where: { id }, data: { items } });
  }

  create(data: Prisma.PointsInvoiceUncheckedCreateInput) {
    return this.prisma.pointsInvoice.create({ data, include: invoiceInclude });
  }

  /**
   * Reclama la factura para acumular. La transacción es la que impide dos acumulaciones: el paso a
   * `PROCESSING` solo ocurre una vez, así que dos peticiones simultáneas no pueden ganar las dos.
   */
  claim(id: number, userId: string, accrual: NewPointsAccrual): Promise<PointsInvoiceClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const invoice = await transaction.pointsInvoice.findUnique({
        where: { id },
        select: { status: true, points: true },
      });
      if (!invoice) return { outcome: 'NOT_FOUND' };
      if (invoice.status === 'COMPLETED') return { outcome: 'ALREADY_COMPLETED' };
      if (invoice.status === 'PROCESSING') return { outcome: 'IN_PROGRESS' };
      // Tras un resultado ambiguo no se reenvía: repetir podría acumular dos veces.
      if (invoice.status === 'UNVERIFIED') return { outcome: 'UNVERIFIED' };
      // Anulada: los puntos ya se devolvieron y el proveedor conoce la operación. Sin este caso el
      // reclamo caía en el `updateMany` y se informaba como «en curso», que no dice nada.
      if (invoice.status === 'REVOKED') return { outcome: 'REVOKED' };

      const claimed = await transaction.pointsInvoice.updateMany({
        where: { id, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'PROCESSING' },
      });
      if (claimed.count !== 1) return { outcome: 'IN_PROGRESS' };

      const created = await transaction.pointsAccrual.create({
        data: {
          invoiceId: id,
          userId,
          documentNumber: accrual.documentNumber,
          documentType: accrual.documentType,
          transactionIdentifier: accrual.transactionIdentifier,
          pointsRequested: invoice.points,
          status: 'PROCESSING',
        },
      });
      return { outcome: 'CLAIMED', accrualId: created.id, points: invoice.points };
    });
  }

  markCompleted(
    invoiceId: number,
    accrualId: number,
    result: {
      pointsEarned: number;
      pointsBalance: number;
      approbationNumber: string | null;
    },
  ) {
    return this.prisma.$transaction([
      this.prisma.pointsInvoice.update({
        where: { id: invoiceId },
        data: { status: 'COMPLETED', completedAt: new Date() },
      }),
      this.prisma.pointsAccrual.update({
        where: { id: accrualId },
        data: {
          status: 'COMPLETED',
          pointsEarned: result.pointsEarned,
          pointsBalance: result.pointsBalance,
          approbationNumber: result.approbationNumber,
          completedAt: new Date(),
        },
      }),
    ]);
  }

  /**
   * Reclama la anulación. Igual que la acumulación, el paso a `PROCESSING` es único: dos peticiones
   * simultáneas no pueden anular dos veces. La factura pasa a `REVOKING` en la misma transacción,
   * así que la tabla deja de ofrecer la acción mientras el proveedor responde.
   */
  claimRevocation(
    invoiceId: number,
    userId: string,
    identifier: Prisma.InputJsonValue,
  ): Promise<PointsRevocationClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const invoice = await transaction.pointsInvoice.findUnique({
        where: { id: invoiceId },
        select: {
          status: true,
          accruals: {
            where: { status: 'COMPLETED' },
            orderBy: { id: 'desc' },
            take: 1,
            select: { id: true, revocationStatus: true },
          },
        },
      });
      if (!invoice) return { outcome: 'NOT_FOUND' };
      if (invoice.status === 'REVOKED') return { outcome: 'ALREADY_REVOKED' };
      if (invoice.status === 'REVOKING') return { outcome: 'IN_PROGRESS' };

      const accrual = invoice.accruals[0];
      // La anulación solo existe sobre una acumulación confirmada: si la factura quedó fallida o
      // por verificar, primero hay que resolver eso y no hay nada acreditado que devolver.
      if (!accrual || invoice.status !== 'COMPLETED') return { outcome: 'NOT_ACCRUED' };
      if (accrual.revocationStatus === 'COMPLETED') return { outcome: 'ALREADY_REVOKED' };
      // Tras un resultado ambiguo no se reenvía: repetir podría anular una operación ya anulada.
      if (accrual.revocationStatus === 'UNVERIFIED') return { outcome: 'UNVERIFIED' };

      const claimed = await transaction.pointsAccrual.updateMany({
        where: { id: accrual.id, OR: [{ revocationStatus: null }, { revocationStatus: 'FAILED' }] },
        data: {
          revocationStatus: 'PROCESSING',
          revocationIdentifier: identifier,
          revokedByUserId: userId,
          revocationErrorCode: null,
          revocationErrorMessage: null,
        },
      });
      if (claimed.count !== 1) return { outcome: 'IN_PROGRESS' };

      await transaction.pointsInvoice.update({
        where: { id: invoiceId },
        data: { status: 'REVOKING' },
      });
      return { outcome: 'CLAIMED', accrualId: accrual.id };
    });
  }

  markRevoked(invoiceId: number, accrualId: number) {
    return this.prisma.$transaction([
      this.prisma.pointsInvoice.update({
        where: { id: invoiceId },
        data: { status: 'REVOKED' },
      }),
      this.prisma.pointsAccrual.update({
        where: { id: accrualId },
        data: {
          revocationStatus: 'COMPLETED',
          revokedAt: new Date(),
          revocationErrorCode: null,
          revocationErrorMessage: null,
        },
      }),
    ]);
  }

  /**
   * Una anulación fallida no deshace nada: los puntos siguen acreditados, así que la factura vuelve
   * a `COMPLETED` y el error se guarda solo en el intento de anulación.
   */
  markRevocationFailed(
    invoiceId: number,
    accrualId: number,
    code: string,
    message: string,
    unverified: boolean,
  ) {
    return this.prisma.$transaction([
      this.prisma.pointsInvoice.update({
        where: { id: invoiceId },
        data: { status: 'COMPLETED' },
      }),
      this.prisma.pointsAccrual.update({
        where: { id: accrualId },
        data: {
          revocationStatus: unverified ? 'UNVERIFIED' : 'FAILED',
          revocationErrorCode: code,
          revocationErrorMessage: message,
        },
      }),
    ]);
  }

  /** El saldo en pesos se consulta después y puede faltar sin invalidar el éxito de la acumulación. */
  recordBalanceValue(accrualId: number, valueInMoney: number) {
    return this.prisma.pointsAccrual.update({
      where: { id: accrualId },
      data: { balanceValueInMoney: valueInMoney, balanceCheckedAt: new Date() },
    });
  }

  /**
   * Cierra el intento con un fallo. `unverified` distingue el error ambiguo —timeout o 5xx— del
   * definitivo: el primero bloquea el reenvío hasta conciliar.
   */
  markFailed(
    invoiceId: number,
    accrualId: number,
    code: string,
    message: string,
    unverified: boolean,
  ) {
    return this.prisma.$transaction([
      this.prisma.pointsInvoice.update({
        where: { id: invoiceId },
        data: { status: unverified ? 'UNVERIFIED' : 'FAILED' },
      }),
      this.prisma.pointsAccrual.update({
        where: { id: accrualId },
        data: {
          status: unverified ? 'UNVERIFIED' : 'FAILED',
          errorCode: code,
          errorMessage: message,
        },
      }),
    ]);
  }
}
