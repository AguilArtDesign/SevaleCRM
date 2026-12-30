import { Injectable } from '@nestjs/common';
import { canSetShipmentStatus, isUntrackedDispatch } from '@sevale/shared';
import type {
  CreateOrderCommentInput,
  OrderListQuery,
  UpdateShipmentInput,
} from '@sevale/validation';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { PreparedOperation, PreparedStoreOrder } from './orders.types.js';
import { reopenableOrder } from './order-reopen-window.js';
import { completableStoreOperation } from './order-completion-window.js';
import { buildShipmentComment } from './shipment-comment.js';

export const orderDetailInclude = {
  customer: true,
  createdBy: { select: { id: true, name: true, email: true } },
  updatedBy: { select: { id: true, name: true, email: true } },
  orders: {
    orderBy: { store: 'asc' as const },
    include: {
      items: {
        orderBy: { id: 'asc' as const },
        include: {
          product: {
            select: {
              id: true,
              sku: true,
              productName: true,
              store: true,
              imageUrl: true,
            },
          },
        },
      },
      coupons: { orderBy: { id: 'asc' as const } },
    },
  },
  shipment: {
    include: {
      events: {
        orderBy: { createdAt: 'asc' as const },
        include: { createdBy: { select: { id: true, name: true, email: true } } },
      },
      storeSyncs: { orderBy: { store: 'asc' as const } },
    },
  },
  siigoQuotation: true,
} as const;

export type OrderOperationDetail = Prisma.OrderOperationGetPayload<{
  include: typeof orderDetailInclude;
}>;

const orderOperationCommentInclude = {
  user: { select: { id: true, name: true, email: true } },
} as const;

/** Datos de la operación que acompañan a cada pedido de tienda en el historial del cliente. */
const customerOrderOperationSelect = {
  id: true,
  operationCode: true,
  source: true,
  status: true,
  currency: true,
  createdAt: true,
  updatedAt: true,
  paymentMethod: true,
  paymentMethodTitle: true,
  createdBy: { select: { id: true, name: true, email: true } },
  billingFirstName: true,
  billingLastName: true,
  billingCompany: true,
  billingAddress1: true,
  billingAddress2: true,
  billingCity: true,
  billingState: true,
  billingPostcode: true,
  billingCountry: true,
  billingEmail: true,
  billingPhone: true,
  shippingMethod: true,
  shippingMethodTitle: true,
  shippingFirstName: true,
  shippingLastName: true,
  shippingAddress1: true,
  shippingAddress2: true,
  shippingCity: true,
  shippingState: true,
  shippingPostcode: true,
  shippingCountry: true,
  shippingPhone: true,
} as const;

const outboundOrderInclude = {
  operation: {
    include: {
      customer: { include: { integrations: true } },
    },
  },
  items: {
    orderBy: { id: 'asc' as const },
    include: {
      product: {
        select: {
          id: true,
          store: true,
          wooParentId: true,
          wooVariationId: true,
        },
      },
    },
  },
} as const;

export type OutboundOrder = Prisma.OrderGetPayload<{ include: typeof outboundOrderInclude }>;

type UpdateResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_EDITABLE' }
  | { outcome: 'CURRENCY_LOCKED' }
  | { outcome: 'UPDATED'; operation: OrderOperationDetail };

type DeleteResult =
  { outcome: 'NOT_FOUND' } | { outcome: 'UPDATED'; operation: OrderOperationDetail };

export type ReopenResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_REOPENABLE' }
  | { outcome: 'CLOSED' }
  | { outcome: 'REOPENED'; operation: OrderOperationDetail };

export type ReopenCompletedResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_REOPENABLE' }
  | { outcome: 'REOPENED'; operation: OrderOperationDetail };

export type CompleteClaim =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_COMPLETABLE' }
  | { outcome: 'ALREADY_COMPLETED' }
  | { outcome: 'CLAIMED'; orderIds: number[] };

export type RetryClaim =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_RETRYABLE' }
  | { outcome: 'NOTHING_TO_RETRY' }
  | { outcome: 'CLAIMED'; orderIds: number[] };

export type RetryOrderClaim =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_RETRYABLE' }
  | { outcome: 'NOTHING_TO_RETRY' }
  | { outcome: 'CLAIMED'; operationId: number; orderIds: number[] };

export type ShipmentUpdateResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_ALLOWED' }
  | { outcome: 'LOCKED' }
  | { outcome: 'STATUS_REGRESSION' }
  | {
      outcome: 'UPDATED';
      operation: OrderOperationDetail;
      /** Hubo un cambio real; repetir el mismo guardado no deja eventos ni comentarios. */
      changed: boolean;
    };

const shipmentSyncJobInclude = {
  shipment: {
    include: {
      operation: {
        include: {
          orders: { select: { store: true, wooOrderId: true } },
        },
      },
    },
  },
} as const;

export type ShipmentSyncJob = Prisma.ShipmentStoreSyncGetPayload<{
  include: typeof shipmentSyncJobInclude;
}>;

/**
 * Datos de la operación que necesita una cotización de Siigo: el cliente con su vínculo, y los
 * productos de todas las tiendas de la operación con el SKU que Siigo usa como código.
 */
const quotationOperationInclude = {
  customer: { include: { integrations: true } },
  siigoQuotation: true,
  orders: {
    include: {
      items: {
        orderBy: { id: 'asc' as const },
        include: { product: { select: { id: true, sku: true, productName: true } } },
      },
    },
  },
} as const;

export type QuotationOperation = Prisma.OrderOperationGetPayload<{
  include: typeof quotationOperationInclude;
}>;

const siigoQuotationJobInclude = {
  operation: { include: quotationOperationInclude },
} as const;

export type SiigoQuotationJob = Prisma.SiigoQuotationGetPayload<{
  include: typeof siigoQuotationJobInclude;
}>;

export type QuotationSeller = {
  id: number | null;
  name: string;
  email: string;
};

export type SiigoQuotationClaim =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NOT_ALLOWED' }
  | { outcome: 'ALREADY_SYNCED' }
  | { outcome: 'IN_PROGRESS' }
  /** `update` indica que la cotización ya existe en Siigo y hay que actualizarla, no crearla. */
  | { outcome: 'CLAIMED'; quotationId: number; update: boolean };

/**
 * Orden del panel. "createdAt" es la fecha de creación del pedido y no la de la operación: la que
 * registró WooCommerce cuando el pedido ya existe en la tienda y la del CRM mientras tanto. Las
 * demás columnas ordenan por el campo equivalente de la operación.
 */
function orderSort(query: OrderListQuery): Prisma.OrderOrderByWithRelationInput[] {
  if (query.sort === 'total') return [{ total: query.order }, { id: 'desc' }];
  if (query.sort === 'createdAt') return [{ wooCreatedAt: query.order }, { id: 'desc' }];
  return [{ operation: { [query.sort]: query.order } }, { id: 'desc' }];
}

/**
 * Un pedido nace en el CRM o en la tienda, y su fecha de creación es la del sistema que lo registró
 * primero. Al crearlo aquí se guarda la fecha del CRM como provisional en `wooCreatedAt`; cuando el
 * pedido llega a WooCommerce (por el envío o por el webhook) la fecha de la tienda la reemplaza.
 * Tener siempre el valor permite ordenar el historial por la fecha real del pedido.
 */
function orderCreateData(order: PreparedStoreOrder) {
  return {
    store: order.store,
    wooCreatedAt: new Date(),
    subtotal: order.subtotal,
    discountTotal: order.discountTotal,
    shippingTotal: order.shippingTotal,
    total: order.total,
    items: { create: order.items },
    coupons: { create: order.coupons },
  };
}

function operationData(operation: PreparedOperation) {
  return Object.fromEntries(Object.entries(operation).filter(([key]) => key !== 'orders')) as Omit<
    PreparedOperation,
    'orders'
  >;
}

@Injectable()
export class OrdersRepository {
  constructor(private readonly prisma: PrismaService) {}

  findCoupon(id: number) {
    return this.prisma.coupon.findUnique({ where: { id } });
  }

  list(query: OrderListQuery) {
    const numericWooOrderId = /^\d+$/.test(query.search) ? BigInt(query.search) : null;
    const parsedLocalOrderId = Number(query.search);
    const numericLocalOrderId =
      /^\d+$/.test(query.search) &&
      Number.isSafeInteger(parsedLocalOrderId) &&
      parsedLocalOrderId <= 2_147_483_647
        ? parsedLocalOrderId
        : null;
    const operationWhere: Prisma.OrderOperationWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.dateFrom || query.dateTo
        ? {
            createdAt: {
              ...(query.dateFrom ? { gte: query.dateFrom } : {}),
              ...(query.dateTo ? { lte: query.dateTo } : {}),
            },
          }
        : {}),
    };
    const where: Prisma.OrderWhereInput = {
      operation: { is: operationWhere },
      ...(query.store ? { store: query.store } : {}),
      ...(query.search
        ? {
            OR: [
              ...(numericLocalOrderId ? [{ id: numericLocalOrderId }] : []),
              {
                operation: {
                  is: {
                    OR: [
                      { operationCode: { contains: query.search } },
                      {
                        customer: {
                          is: {
                            OR: [
                              { displayName: { contains: query.search } },
                              { firstName: { contains: query.search } },
                              { lastName: { contains: query.search } },
                              { company: { contains: query.search } },
                              { documentNumber: { contains: query.search } },
                              { email: { contains: query.search } },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
              { items: { some: { skuSnapshot: { contains: query.search } } } },
              ...(numericWooOrderId ? [{ wooOrderId: numericWooOrderId }] : []),
            ],
          }
        : {}),
    };
    const orderBy = orderSort(query);

    return this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          operation: {
            select: {
              id: true,
              operationCode: true,
              source: true,
              status: true,
              currency: true,
              createdAt: true,
              updatedAt: true,
              // La fila muestra «Reabierto» en vez del estado de la tienda mientras dure la marca.
              reopenedAt: true,
              // Cerrar la operación depende de todos sus pedidos, no solo de la fila abierta: una
              // operación de dos tiendas se completa una vez y cierra las dos.
              orders: { select: { wooStatus: true, wooCreatedAt: true } },
              // El panel de Pedidos solo muestra «Detalles de envío» cuando el envío ya existe
              // —«Preparando» incluido—: sin estos campos habría que pedir el detalle de cada fila.
              shipment: { select: { carrier: true, trackingNumber: true, status: true } },
              // El resumen de la cotización decide qué dice la acción de la fila: crear, actualizar
              // o ver. `externalId` distingue una cotización que ya vive en Siigo.
              siigoQuotation: {
                // Se traen también el número y la URL: el listado muestra la cotización en su
                // propia columna y abre el enlace público sin pedir el detalle de cada fila.
                select: { status: true, externalId: true, number: true, name: true, url: true },
              },
              customer: {
                select: {
                  id: true,
                  displayName: true,
                  // Decide si el nombre se normaliza al leer: una empresa conserva su forma.
                  personType: true,
                  documentType: true,
                  documentNumber: true,
                  email: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
  }

  /**
   * Pedidos de tienda del cliente, uno por tienda: es lo que muestra el historial de su detalle y
   * coincide con las filas del panel de Pedidos. Se ordenan por la fecha de creación del pedido, la
   * misma que muestra la columna Fecha.
   */
  customerOrders(customerId: number, page: number, pageSize: number) {
    const where: Prisma.OrderWhereInput = { operation: { is: { customerId, deletedAt: null } } };

    return this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: [{ wooCreatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          operation: { select: customerOrderOperationSelect },
          items: {
            orderBy: { id: 'asc' as const },
            include: {
              product: {
                select: {
                  id: true,
                  sku: true,
                  productName: true,
                  store: true,
                  imageUrl: true,
                },
              },
            },
          },
          coupons: { orderBy: { id: 'asc' as const } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
  }

  /**
   * Resumen del historial en una sola consulta: cuántos pedidos de tienda tiene el cliente y cuánto
   * ha comprado en pedidos completados. Se agrupa por moneda porque los totales no se suman entre sí.
   */
  customerOrdersSummary(customerId: number) {
    return this.prisma.$transaction([
      this.prisma.order.count({ where: { operation: { is: { customerId, deletedAt: null } } } }),
      this.prisma.orderOperation.groupBy({
        by: ['currency'],
        where: { customerId, deletedAt: null, status: 'COMPLETED' },
        _sum: { total: true },
        orderBy: { currency: 'asc' },
      }),
    ]);
  }

  detail(id: number) {
    return this.prisma.orderOperation.findFirst({
      where: { id, deletedAt: null },
      include: orderDetailInclude,
    });
  }

  findCustomer(id: number) {
    return this.prisma.customer.findFirst({ where: { id, deletedAt: null } });
  }

  findProducts(ids: number[]) {
    return this.prisma.product.findMany({ where: { id: { in: ids } } });
  }

  claimCompletion(id: number, completedByUserId: string): Promise<CompleteClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        select: {
          source: true,
          status: true,
          createdAt: true,
          reopenedAt: true,
          orders: { select: { wooStatus: true, wooCreatedAt: true } },
        },
      });
      if (!operation) return { outcome: 'NOT_FOUND' };
      /**
       * Un pedido de la tienda se puede cerrar desde el CRM en dos casos: el comercial lo reabrió
       * porque la tienda lo había cerrado, o la tienda lo dejó abierto esperando una gestión humana
       * —pago pendiente o en verificación— y el comercial ya cobró por fuera de la pasarela. Sin la
       * segunda salida la operación quedaba congelada: se editaba aquí y nunca llegaba a la tienda,
       * porque completar es lo que dispara la sincronización.
       */
      const closable =
        operation.source === 'CRM' ||
        completableStoreOperation(
          operation.orders,
          operation.createdAt,
          operation.reopenedAt != null,
        );
      if (!closable || operation.status === 'CANCELLED') {
        return { outcome: 'NOT_COMPLETABLE' };
      }
      if (operation.status === 'COMPLETED') return { outcome: 'ALREADY_COMPLETED' };

      const completed = await transaction.orderOperation.updateMany({
        where: { id, status: 'PENDING', deletedAt: null },
        data: {
          status: 'COMPLETED',
          // Completar también modifica la operación: cuenta como última modificación de esta persona.
          updatedByUserId: completedByUserId,
          updatedByAt: new Date(),
        },
      });
      if (completed.count === 0) return { outcome: 'ALREADY_COMPLETED' };

      /**
       * Qué pedidos hay que cerrar en la tienda. Los creados en el CRM todavía no existen allá y solo
       * se dan de alta si quedaron pendientes o con error; los de la tienda ya existen y se
       * actualizan siempre, aunque su sincronización anterior esté en orden.
       */
      const reset = {
        syncStatus: 'SYNCING' as const,
        lastSyncErrorCode: null,
        lastSyncErrorMessage: null,
      };
      await transaction.order.updateMany({
        where: { operationId: id, wooOrderId: null, syncStatus: { in: ['PENDING', 'ERROR'] } },
        data: reset,
      });
      await transaction.order.updateMany({
        where: { operationId: id, wooOrderId: { not: null } },
        data: reset,
      });
      const orders = await transaction.order.findMany({
        where: { operationId: id, syncStatus: 'SYNCING' },
        select: { id: true },
      });
      return { outcome: 'CLAIMED', orderIds: orders.map(({ id: orderId }) => orderId) };
    });
  }

  claimRetry(id: number): Promise<RetryClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        select: { source: true, status: true },
      });
      if (!operation) return { outcome: 'NOT_FOUND' };
      if (operation.source !== 'CRM' || operation.status !== 'COMPLETED') {
        return { outcome: 'NOT_RETRYABLE' };
      }
      const retryable = await transaction.order.findMany({
        where: { operationId: id, wooOrderId: null, syncStatus: 'ERROR' },
        select: { id: true },
      });
      if (retryable.length === 0) return { outcome: 'NOTHING_TO_RETRY' };
      const orderIds: number[] = [];
      for (const { id: orderId } of retryable) {
        const claimed = await transaction.order.updateMany({
          where: { id: orderId, wooOrderId: null, syncStatus: 'ERROR' },
          data: {
            syncStatus: 'SYNCING',
            lastSyncErrorCode: null,
            lastSyncErrorMessage: null,
          },
        });
        if (claimed.count === 1) orderIds.push(orderId);
      }
      if (orderIds.length === 0) return { outcome: 'NOTHING_TO_RETRY' };
      return { outcome: 'CLAIMED', orderIds };
    });
  }

  claimOrderRetry(id: number): Promise<RetryOrderClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findFirst({
        where: { id, operation: { deletedAt: null } },
        select: {
          id: true,
          operationId: true,
          wooOrderId: true,
          syncStatus: true,
          operation: { select: { source: true, status: true } },
        },
      });
      if (!order) return { outcome: 'NOT_FOUND' };
      if (order.operation.source !== 'CRM' || order.operation.status !== 'COMPLETED') {
        return { outcome: 'NOT_RETRYABLE' };
      }
      if (order.wooOrderId !== null || order.syncStatus !== 'ERROR') {
        return { outcome: 'NOTHING_TO_RETRY' };
      }
      const claimed = await transaction.order.updateMany({
        where: { id, wooOrderId: null, syncStatus: 'ERROR' },
        data: {
          syncStatus: 'SYNCING',
          lastSyncErrorCode: null,
          lastSyncErrorMessage: null,
        },
      });
      if (claimed.count === 0) return { outcome: 'NOTHING_TO_RETRY' };
      return { outcome: 'CLAIMED', operationId: order.operationId, orderIds: [order.id] };
    });
  }

  outboundOrders(ids: number[]): Promise<OutboundOrder[]> {
    return this.prisma.order.findMany({
      where: { id: { in: ids }, syncStatus: 'SYNCING' },
      include: outboundOrderInclude,
    });
  }

  markOrderSynced(
    id: number,
    result: { id: string; status: string; dateCreated: Date | null; dateModified: Date | null },
  ) {
    const syncedAt = new Date();
    return this.prisma.order.updateMany({
      // También aplica a un pedido que ya existía en la tienda y se actualizó: `wooOrderId` se
      // reescribe con el mismo valor y `wooStatus` toma el estado que devolvió WooCommerce.
      where: { id, syncStatus: 'SYNCING' },
      data: {
        wooOrderId: BigInt(result.id),
        wooStatus: result.status,
        wooCreatedAt: result.dateCreated,
        wooUpdatedAt: result.dateModified,
        syncStatus: 'SYNCED',
        lastSyncAt: syncedAt,
        lastSyncErrorCode: null,
        lastSyncErrorMessage: null,
      },
    });
  }

  markOrderError(id: number, code: string, message: string) {
    return this.prisma.order.updateMany({
      where: { id, syncStatus: 'SYNCING' },
      data: {
        syncStatus: 'ERROR',
        lastSyncAt: new Date(),
        lastSyncErrorCode: code,
        lastSyncErrorMessage: message,
      },
    });
  }

  updateShipment(
    operationId: number,
    input: UpdateShipmentInput,
    createdByUserId: string,
  ): Promise<ShipmentUpdateResult> {
    return this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.orderOperation.findFirst({
        where: { id: operationId, deletedAt: null },
        select: {
          orders: { select: { store: true, wooOrderId: true } },
          // La única condición para despachar es tener la cotización creada en Siigo. El estado de
          // los pedidos en WooCommerce no importa: si todavía no existen, la sincronización queda
          // marcada y se reintenta cuando se creen.
          siigoQuotation: { select: { externalId: true } },
        },
      });
      if (!operation) return { outcome: 'NOT_FOUND' };
      if (!operation.siigoQuotation?.externalId) return { outcome: 'NOT_ALLOWED' };

      // Una vez que logística asignó transportadora y guía, esos datos quedan bloqueados: el
      // formulario solo permite cambiar estado y nota, y la API aplica la misma regla para que la
      // restricción no dependa de la interfaz. Los despachos sin guía —interno y local— también
      // quedan bloqueados en su transportadora: nacen para entregarse sin ella.
      const existingShipment = await transaction.shipment.findUnique({
        where: { operationId },
        select: { carrier: true, trackingNumber: true, status: true },
      });
      const carrierChanged = existingShipment
        ? (input.carrier ?? '').trim() !== (existingShipment.carrier ?? '').trim()
        : false;
      const guideChanged = existingShipment
        ? (input.trackingNumber ?? '') !== (existingShipment.trackingNumber ?? '')
        : false;
      const statusChanged = existingShipment
        ? (input.status ?? '').trim() !== (existingShipment.status ?? '').trim()
        : true;
      // Guardar de nuevo los mismos datos no debe dejar otro evento ni otro comentario: pasa cuando
      // logística pulsa «Actualizar envío» varias veces sin cambiar nada. Una nota nueva sí cuenta.
      const unchanged =
        existingShipment !== null &&
        !carrierChanged &&
        !guideChanged &&
        !statusChanged &&
        !input.note;
      if (existingShipment) {
        if (
          (isUntrackedDispatch(existingShipment.carrier) && carrierChanged) ||
          (existingShipment.carrier &&
            existingShipment.trackingNumber &&
            (carrierChanged || guideChanged))
        ) {
          return { outcome: 'LOCKED' };
        }
      }
      // El estado no retrocede: si el envío ya está en tránsito, no puede volver a Preparando o
      // Despachado. La regla vive en `@sevale/shared` para que la interfaz y la API coincidan. Un
      // despacho sin estado guardado no tiene nada que comparar.
      if (
        existingShipment?.status &&
        input.status &&
        !canSetShipmentStatus(existingShipment.status, input.status)
      ) {
        return { outcome: 'STATUS_REGRESSION' };
      }
      if (unchanged) {
        const current = await transaction.orderOperation.findUniqueOrThrow({
          where: { id: operationId },
          include: orderDetailInclude,
        });
        return { outcome: 'UPDATED', operation: current, changed: false };
      }

      const shipment = await transaction.shipment.upsert({
        where: { operationId },
        create: {
          operationId,
          carrier: input.carrier,
          trackingNumber: input.trackingNumber,
          status: input.status,
        },
        update: {
          carrier: input.carrier,
          trackingNumber: input.trackingNumber,
          status: input.status,
        },
      });
      await transaction.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          status: input.status,
          note: input.note,
          createdByUserId,
        },
      });
      // La conversación del pedido solo recibe el comentario automático al despachar con una
      // transportadora real; en otros estados queda únicamente la nota que haya escrito logística.
      // El autor no se escribe en el texto: queda en la relación con `User` y la interfaz muestra su
      // nombre.
      const shipmentComment = buildShipmentComment(input);
      if (shipmentComment) {
        await transaction.orderOperationComment.create({
          data: {
            operationId,
            userId: createdByUserId,
            comment: shipmentComment,
          },
        });
      }
      // Asignar el envío es una modificación de la operación, así que también firma la ficha.
      await transaction.orderOperation.update({
        where: { id: operationId },
        data: { updatedByUserId: createdByUserId, updatedByAt: new Date() },
      });
      if (isUntrackedDispatch(input.carrier)) {
        // Los despachos interno y local no viajan a WooCommerce: no hay guía ni estado de tienda
        // que publicar. El estado es interno al CRM. Se eliminan sincronizaciones previas por si el
        // envío venía de una transportadora real.
        await transaction.shipmentStoreSync.deleteMany({ where: { shipmentId: shipment.id } });
      } else if (input.carrier && input.trackingNumber && input.status) {
        // «Preparando» puede guardarse sin transportadora ni guía. La sincronización con las tiendas
        // espera a que existan los datos de despacho; si no, quedaría un error en la cola de envíos.
        for (const order of operation.orders) {
          const canSynchronize = order.wooOrderId !== null;
          await transaction.shipmentStoreSync.upsert({
            where: { shipmentId_store: { shipmentId: shipment.id, store: order.store } },
            create: {
              shipmentId: shipment.id,
              store: order.store,
              syncStatus: canSynchronize ? 'PENDING' : 'ERROR',
              lastSyncErrorCode: canSynchronize ? null : 'WOO_ORDER_NOT_CREATED',
              lastSyncErrorMessage: canSynchronize
                ? null
                : `El pedido de ${order.store === 'SERATUS' ? 'Seratus' : 'Pali'} todavía no existe en WooCommerce.`,
            },
            update: {
              syncStatus: canSynchronize ? 'PENDING' : 'ERROR',
              lastSyncErrorCode: canSynchronize ? null : 'WOO_ORDER_NOT_CREATED',
              lastSyncErrorMessage: canSynchronize
                ? null
                : `El pedido de ${order.store === 'SERATUS' ? 'Seratus' : 'Pali'} todavía no existe en WooCommerce.`,
            },
          });
        }
      }
      const updated = await transaction.orderOperation.findUniqueOrThrow({
        where: { id: operationId },
        include: orderDetailInclude,
      });
      // El correo al cliente ya no sale al cambiar de estado: logística decide cuándo desde la
      // acción «Notificar» del panel de Envíos.
      return { outcome: 'UPDATED', operation: updated, changed: true };
    });
  }

  /**
   * Marca el envío como notificado de forma atómica: dos peticiones simultáneas no envían dos
   * correos. Devuelve `false` si otra ya lo marcó.
   */
  async claimShipmentNotification(shipmentId: number, notifiedAt: Date): Promise<boolean> {
    const result = await this.prisma.shipment.updateMany({
      where: { id: shipmentId, notifiedAt: null },
      data: { notifiedAt },
    });
    return result.count === 1;
  }

  /** Si el correo no salió, la marca se retira para que logística pueda reintentar. */
  releaseShipmentNotification(shipmentId: number, notifiedAt: Date) {
    return this.prisma.shipment.updateMany({
      where: { id: shipmentId, notifiedAt },
      data: { notifiedAt: null },
    });
  }

  claimShipmentSyncs(shipmentId: number, retry: boolean): Promise<number[]> {
    return this.prisma.$transaction(async (transaction) => {
      const candidates = await transaction.shipmentStoreSync.findMany({
        where: {
          shipmentId,
          syncStatus: retry ? 'ERROR' : { in: ['PENDING', 'ERROR'] },
        },
        select: { id: true },
      });
      const claimedIds: number[] = [];
      for (const { id } of candidates) {
        const claimed = await transaction.shipmentStoreSync.updateMany({
          where: {
            id,
            syncStatus: retry ? 'ERROR' : { in: ['PENDING', 'ERROR'] },
          },
          data: {
            syncStatus: 'SYNCING',
            lastSyncErrorCode: null,
            lastSyncErrorMessage: null,
          },
        });
        if (claimed.count === 1) claimedIds.push(id);
      }
      return claimedIds;
    });
  }

  shipmentSyncJobs(ids: number[]): Promise<ShipmentSyncJob[]> {
    return this.prisma.shipmentStoreSync.findMany({
      where: { id: { in: ids }, syncStatus: 'SYNCING' },
      include: shipmentSyncJobInclude,
    });
  }

  markShipmentStoreSynced(id: number) {
    return this.prisma.shipmentStoreSync.updateMany({
      where: { id, syncStatus: 'SYNCING' },
      data: {
        syncStatus: 'SYNCED',
        lastSyncAt: new Date(),
        lastSyncErrorCode: null,
        lastSyncErrorMessage: null,
      },
    });
  }

  markShipmentStoreError(id: number, code: string, message: string) {
    return this.prisma.shipmentStoreSync.updateMany({
      where: { id, syncStatus: 'SYNCING' },
      data: {
        syncStatus: 'ERROR',
        lastSyncAt: new Date(),
        lastSyncErrorCode: code,
        lastSyncErrorMessage: message,
      },
    });
  }

  /**
   * Toma la cotización para sincronizarla. Si ya existe en Siigo pero el pedido cambió desde
   * entonces —la huella guardada no coincide con la actual—, se reclama para actualizarla en vez de
   * darla por buena: la cotización de Siigo seguiría con los productos anteriores.
   */
  claimSiigoQuotation(operationId: number, fingerprint: string): Promise<SiigoQuotationClaim> {
    return this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.orderOperation.findFirst({
        where: { id: operationId, deletedAt: null },
        select: { status: true, siigoQuotation: true },
      });
      if (!operation) return { outcome: 'NOT_FOUND' };
      if (operation.status === 'CANCELLED') return { outcome: 'NOT_ALLOWED' };
      if (operation.siigoQuotation?.status === 'SYNCING') return { outcome: 'IN_PROGRESS' };
      const update = Boolean(operation.siigoQuotation?.externalId);
      // Solo una cotización sincronizada con este mismo contenido está al día. Si el último intento
      // quedó con error, se vuelve a reclamar para reintentar la actualización sobre el mismo
      // documento, aunque el pedido no haya cambiado.
      if (
        update &&
        operation.siigoQuotation?.status === 'SYNCED' &&
        operation.siigoQuotation?.quotedFingerprint === fingerprint
      ) {
        return { outcome: 'ALREADY_SYNCED' };
      }

      const quotation = await transaction.siigoQuotation.upsert({
        where: { operationId },
        create: { operationId, status: 'SYNCING' },
        update: { status: 'SYNCING', errorCode: null, errorMessage: null },
      });
      return { outcome: 'CLAIMED', quotationId: quotation.id, update };
    });
  }

  siigoQuotationJob(id: number): Promise<SiigoQuotationJob | null> {
    return this.prisma.siigoQuotation.findFirst({
      where: { id, status: 'SYNCING' },
      include: siigoQuotationJobInclude,
    });
  }

  /** Operación con lo necesario para previsualizar la cotización, sin importar su estado. */
  quotationOperation(id: number): Promise<QuotationOperation | null> {
    return this.prisma.orderOperation.findFirst({
      where: { id, deletedAt: null },
      include: quotationOperationInclude,
    });
  }

  /**
   * Varias operaciones de una misma página con los mismos datos de cotización. Es una sola consulta
   * para no repetirla por fila cuando el panel necesita saber cuáles quedaron desactualizadas.
   */
  quotationOperations(ids: number[]): Promise<QuotationOperation[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.orderOperation.findMany({
      where: { id: { in: ids }, deletedAt: null },
      include: quotationOperationInclude,
    });
  }

  /** El vendedor de Siigo es el del usuario que dispara la cotización, no el del cliente. */
  async quotationSeller(userId: string): Promise<QuotationSeller | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true, sellerId: true },
    });
    return user ? { id: user.sellerId, name: user.name, email: user.email } : null;
  }

  markSiigoQuotationSynced(
    id: number,
    result: {
      id: string;
      number: string;
      name: string;
      publicUrl: string | null;
      sellerId: string;
      exchangeRate: number | null;
    },
    fingerprint: string,
  ) {
    return this.prisma.siigoQuotation.updateMany({
      where: { id, status: 'SYNCING' },
      data: {
        externalId: result.id,
        number: result.number,
        name: result.name,
        // Si la respuesta de una actualización no trae el enlace, se conserva el que ya había.
        ...(result.publicUrl === null ? {} : { url: result.publicUrl }),
        sellerId: result.sellerId,
        status: 'SYNCED',
        syncedAt: new Date(),
        // La huella se guarda con lo que efectivamente viajó: es contra ella que se compara el
        // pedido la próxima vez para decidir si hay que actualizar la cotización.
        quotedFingerprint: fingerprint,
        ...(result.exchangeRate === null ? {} : { exchangeRate: result.exchangeRate }),
        errorCode: null,
        errorMessage: null,
      },
    });
  }

  markSiigoQuotationError(id: number, code: string, message: string) {
    return this.prisma.siigoQuotation.updateMany({
      where: { id, status: 'SYNCING' },
      data: {
        status: 'ERROR',
        errorCode: code,
        errorMessage: message,
      },
    });
  }

  create(operationCode: string, createdByUserId: string, operation: PreparedOperation) {
    return this.prisma.orderOperation.create({
      data: {
        operationCode,
        source: 'CRM',
        status: 'PENDING',
        createdByUserId,
        ...operationData(operation),
        orders: { create: operation.orders.map(orderCreateData) },
      },
      include: orderDetailInclude,
    });
  }

  updatePending(
    id: number,
    operation: PreparedOperation,
    updatedByUserId: string,
  ): Promise<UpdateResult> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        select: { status: true, currency: true },
      });
      if (!current) return { outcome: 'NOT_FOUND' };
      if (current.status !== 'PENDING') return { outcome: 'NOT_EDITABLE' };
      // La moneda se fija al crear la operación: los pedidos ya enviados a WooCommerce y las
      // cotizaciones de Siigo quedan con importes en esa moneda y no se pueden reinterpretar.
      if (current.currency !== operation.currency) return { outcome: 'CURRENCY_LOCKED' };

      await transaction.orderOperation.update({
        where: { id },
        data: {
          ...operationData(operation),
          // El detalle muestra «Última modificación» con nombre y fecha: se guardan juntos para que
          // la fecha sea la de esta edición y no la de una sincronización posterior.
          updatedByUserId,
          updatedByAt: new Date(),
        },
      });

      const stores = operation.orders.map(({ store }) => store);
      await transaction.order.deleteMany({
        where: { operationId: id, store: { notIn: stores } },
      });

      for (const order of operation.orders) {
        const existing = await transaction.order.findUnique({
          where: { operationId_store: { operationId: id, store: order.store } },
          select: { id: true },
        });
        if (!existing) {
          await transaction.order.create({
            data: { operationId: id, ...orderCreateData(order) },
          });
          continue;
        }
        await transaction.orderItem.deleteMany({ where: { orderId: existing.id } });
        await transaction.orderCoupon.deleteMany({ where: { orderId: existing.id } });
        await transaction.order.update({
          where: { id: existing.id },
          data: {
            subtotal: order.subtotal,
            discountTotal: order.discountTotal,
            shippingTotal: order.shippingTotal,
            total: order.total,
            items: { create: order.items },
            coupons: { create: order.coupons },
          },
        });
      }

      const updated = await transaction.orderOperation.findUniqueOrThrow({
        where: { id },
        include: orderDetailInclude,
      });
      return { outcome: 'UPDATED', operation: updated };
    });
  }

  /**
   * Devuelve a pendiente un pedido de la tienda que llegó cancelado, fallido o reembolsado, para que
   * el comercial lo retome cuando el cliente decide continuar. La marca de reapertura es lo que
   * permite distinguirlo de un pedido que la tienda sigue teniendo cancelado.
   */
  reopen(id: number, reopenedByUserId: string): Promise<ReopenResult> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        select: {
          source: true,
          status: true,
          createdAt: true,
          orders: { select: { wooCreatedAt: true } },
        },
      });
      if (!current) return { outcome: 'NOT_FOUND' };
      // Solo tiene sentido reabrir lo que cerró la tienda: un pedido del CRM se cancela aquí y no
      // hay nada que retomar desde la tienda.
      if (current.source !== 'WOOCOMMERCE' || current.status !== 'CANCELLED') {
        return { outcome: 'NOT_REOPENABLE' };
      }
      // Los pedidos anteriores al corte ya son historia: no se retoman.
      const orderDate = current.orders.find(({ wooCreatedAt }) => wooCreatedAt)?.wooCreatedAt;
      if (!reopenableOrder(orderDate ?? current.createdAt)) return { outcome: 'CLOSED' };
      const reopened = await transaction.orderOperation.update({
        where: { id },
        data: {
          status: 'PENDING',
          reopenedAt: new Date(),
          reopenedByUserId,
          updatedByUserId: reopenedByUserId,
          updatedByAt: new Date(),
        },
        include: orderDetailInclude,
      });
      return { outcome: 'REOPENED', operation: reopened };
    });
  }

  /**
   * Devuelve a pendiente una operación completada creada en el CRM para que el administrador la
   * corrija y vuelva a sincronizarla. No toca los pedidos de tienda: conservan su `wooOrderId` y su
   * estado, porque al volver a completar se actualizan con `PUT` en vez de crearse de nuevo.
   */
  reopenCompleted(id: number, reopenedByUserId: string): Promise<ReopenCompletedResult> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        select: { source: true, status: true },
      });
      if (!current) return { outcome: 'NOT_FOUND' };
      if (current.source !== 'CRM' || current.status !== 'COMPLETED') {
        return { outcome: 'NOT_REOPENABLE' };
      }
      const reopened = await transaction.orderOperation.updateMany({
        where: { id, source: 'CRM', status: 'COMPLETED', deletedAt: null },
        data: {
          status: 'PENDING',
          updatedByUserId: reopenedByUserId,
          updatedByAt: new Date(),
        },
      });
      if (reopened.count === 0) return { outcome: 'NOT_REOPENABLE' };
      const operation = await transaction.orderOperation.findUniqueOrThrow({
        where: { id },
        include: orderDetailInclude,
      });
      return { outcome: 'REOPENED', operation };
    });
  }

  // --- Comentarios -------------------------------------------------------------------------

  findOperation(id: number) {
    return this.prisma.orderOperation.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        operationCode: true,
        // El aviso de una mención nombra la cotización, no el código interno de la operación.
        siigoQuotation: { select: { name: true } },
      },
    });
  }

  /** Usuarios que se pueden mencionar en un comentario. Solo activos y sin datos sensibles. */
  mentionableUsers() {
    return this.prisma.user.findMany({
      where: { active: true },
      select: { id: true, name: true, role: true },
      orderBy: [{ name: 'asc' }],
    });
  }

  /** Resuelve los ids mencionados a usuarios activos; un usuario dado de baja no recibe avisos. */
  activeUsersByIds(ids: string[]) {
    return this.prisma.user.findMany({
      where: { id: { in: ids }, active: true },
      select: { id: true, name: true },
    });
  }

  comments(operationId: number, page: number, pageSize: number) {
    const where: Prisma.OrderOperationCommentWhereInput = { operationId };
    return this.prisma.$transaction([
      this.prisma.orderOperationComment.findMany({
        where,
        // Cronológico, como el seguimiento de Convenios: arriba lo primero que se habló.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: orderOperationCommentInclude,
      }),
      this.prisma.orderOperationComment.count({ where }),
    ]);
  }

  createComment(operationId: number, userId: string, data: CreateOrderCommentInput) {
    return this.prisma.orderOperationComment.create({
      data: { operationId, userId, comment: data.comment },
      include: orderOperationCommentInclude,
    });
  }

  findComment(operationId: number, commentId: number) {
    return this.prisma.orderOperationComment.findFirst({
      where: { id: commentId, operationId },
      include: orderOperationCommentInclude,
    });
  }

  deleteComment(commentId: number) {
    return this.prisma.orderOperationComment.delete({
      where: { id: commentId },
      include: orderOperationCommentInclude,
    });
  }

  clearComments(operationId: number) {
    return this.prisma.orderOperationComment.deleteMany({ where: { operationId } });
  }

  async delete(id: number): Promise<DeleteResult> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.orderOperation.findFirst({
        where: { id, deletedAt: null },
        include: orderDetailInclude,
      });
      if (!current) return { outcome: 'NOT_FOUND' };
      const orderIds = current.orders.map(({ id: orderId }) => orderId);
      if (orderIds.length > 0) {
        await transaction.wooOrderDelivery.deleteMany({ where: { orderId: { in: orderIds } } });
      }
      await transaction.notification.deleteMany({ where: { orderOperationId: id } });
      await transaction.orderOperation.delete({ where: { id } });
      return { outcome: 'UPDATED', operation: current };
    });
  }
}
