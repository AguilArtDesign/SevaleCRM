import { Injectable } from '@nestjs/common';
import { resolveCustomerCountry } from '@sevale/shared';
import type { SmsRecipientListQuery } from '@sevale/validation';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';

export type SmsRecipientRecord = {
  id: number;
  displayName: string;
  phone: string;
  country: string | null;
  countryName: string | null;
};

/**
 * Contactos con teléfono para el panel de SMS. Prospectos y clientes comparten la misma respuesta
 * mínima (nombre, teléfono y país) para que el selector del panel pueda ofrecer ambos orígenes sin
 * traer el registro completo de cada uno.
 */
@Injectable()
export class SmsRecipientsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: SmsRecipientListQuery) {
    const skip = (query.page - 1) * query.pageSize;
    const [rows, total] =
      query.audience === 'prospects'
        ? await this.listProspects(query, skip)
        : await this.listCustomers(query, skip);

    return {
      data: rows.map((row): SmsRecipientRecord => ({
        id: row.id,
        displayName: row.displayName,
        phone: row.phone ?? '',
        country: row.country,
        countryName: row.country
          ? (resolveCustomerCountry(row.country)?.name ?? row.country)
          : null,
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  private listProspects(query: SmsRecipientListQuery, skip: number) {
    const where: Prisma.ProspectWhereInput = {
      status: { not: 'CONVERTED' },
      AND: [{ phone: { not: null } }, { phone: { not: '' } }],
      ...(query.country ? { country: query.country } : {}),
      ...(query.search
        ? {
            OR: [
              { displayName: { contains: query.search } },
              { company: { contains: query.search } },
              { documentNumber: { contains: query.search } },
              { email: { contains: query.search } },
              { phone: { contains: query.search } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction([
      this.prisma.prospect.findMany({
        where,
        select: { id: true, displayName: true, phone: true, country: true },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
        skip,
        take: query.pageSize,
      }),
      this.prisma.prospect.count({ where }),
    ]);
  }

  private listCustomers(query: SmsRecipientListQuery, skip: number) {
    const where: Prisma.CustomerWhereInput = {
      deletedAt: null,
      AND: [{ phone: { not: null } }, { phone: { not: '' } }],
      ...(query.country ? { country: query.country } : {}),
      ...(query.search
        ? {
            OR: [
              { displayName: { contains: query.search } },
              { company: { contains: query.search } },
              { documentNumber: { contains: query.search } },
              { email: { contains: query.search } },
              { phone: { contains: query.search } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        select: { id: true, displayName: true, phone: true, country: true },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
        skip,
        take: query.pageSize,
      }),
      this.prisma.customer.count({ where }),
    ]);
  }
}
