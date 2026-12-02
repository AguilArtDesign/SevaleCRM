import { Injectable } from '@nestjs/common';
import type { NotificationListQuery } from '@sevale/validation';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';

@Injectable()
export class NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private visibleTo(
    userId: string,
    requiredPermissions: readonly string[],
  ): Prisma.NotificationWhereInput {
    return {
      OR: [
        // Una mención solo la ve la persona destinataria, aunque su rol no tenga el permiso del
        // área. Los avisos generales siguen visibles por permiso.
        { targetUserId: userId },
        {
          targetUserId: null,
          OR: [
            { requiredPermission: null },
            { requiredPermission: { in: [...requiredPermissions] } },
          ],
        },
      ],
    };
  }

  list(userId: string, query: NotificationListQuery, requiredPermissions: readonly string[]) {
    const statusFilter: Prisma.NotificationWhereInput =
      query.status === 'unread'
        ? { reads: { none: { userId } } }
        : query.status === 'read'
          ? { reads: { some: { userId } } }
          : {};
    const where: Prisma.NotificationWhereInput = {
      AND: [this.visibleTo(userId, requiredPermissions), statusFilter],
    };

    return this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          product: { select: { sku: true, productName: true, imageUrl: true, store: true } },
          // El avatar del aviso es el de quien hizo la acción, que es a quien nombra el mensaje. Se
          // toma de `createdBy` del pedido o del cliente según de qué hable el aviso, para que la
          // misma persona salga del mismo color aquí, en el sidebar y en Usuarios.
          customer: {
            select: {
              id: true,
              personType: true,
              firstName: true,
              lastName: true,
              displayName: true,
              createdBy: { select: { id: true, name: true, email: true } },
            },
          },
          orderOperation: {
            select: {
              operationCode: true,
              source: true,
              status: true,
              createdBy: { select: { id: true, name: true, email: true } },
              customer: {
                select: {
                  id: true,
                  personType: true,
                  firstName: true,
                  lastName: true,
                  displayName: true,
                },
              },
            },
          },
          actorUser: { select: { id: true, name: true, email: true } },
          reads: { where: { userId }, select: { readAt: true } },
        },
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({
        where: {
          AND: [this.visibleTo(userId, requiredPermissions), { reads: { none: { userId } } }],
        },
      }),
    ]);
  }

  findById(id: number, userId: string, requiredPermissions: readonly string[]) {
    return this.prisma.notification.findFirst({
      where: { id, ...this.visibleTo(userId, requiredPermissions) },
      select: { id: true },
    });
  }

  /**
   * Nombre de quien originó el aviso. Se copia en el mensaje al crear la notificación: un usuario se
   * borra físicamente y, sin la copia, el aviso perdería el nombre justo cuando hay que leerlo.
   */
  userName(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: { name: true } });
  }

  markRead(notificationId: number, userId: string) {
    return this.prisma.notificationRead.upsert({
      where: { notificationId_userId: { notificationId, userId } },
      create: { notificationId, userId },
      update: {},
    });
  }

  async markAllRead(userId: string, requiredPermissions: readonly string[]) {
    const unread = await this.prisma.notification.findMany({
      where: {
        AND: [this.visibleTo(userId, requiredPermissions), { reads: { none: { userId } } }],
      },
      select: { id: true },
    });
    if (unread.length === 0) return 0;
    const result = await this.prisma.notificationRead.createMany({
      data: unread.map(({ id }) => ({ notificationId: id, userId })),
      skipDuplicates: true,
    });
    return result.count;
  }

  create(data: Prisma.NotificationUncheckedCreateInput) {
    return this.prisma.notification.create({ data });
  }

  deleteCreatedBefore(cutoff: Date) {
    return this.prisma.notification.deleteMany({ where: { createdAt: { lt: cutoff } } });
  }
}
