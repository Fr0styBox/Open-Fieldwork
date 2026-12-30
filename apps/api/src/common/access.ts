import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { record } from './prisma';
import { requirePermission } from './permissions';
export interface Actor {
  id: string;
  companyId: string;
  name: string;
  email: string;
  role: Role;
  hourlyCostCents: number;
  /** Stored office settings; read through effectivePermissions. */
  permissions?: unknown;
}
export async function clientProperty(
  tx: Prisma.TransactionClient,
  companyId: string,
  clientId: string,
  propertyId?: string,
  reactivateForNewWork?: Actor,
) {
  const client = await tx.client.findFirst({
    where: { id: clientId, companyId },
  });
  if (!client) throw new NotFoundException('Client not found');
  if (
    propertyId &&
    !(await tx.property.findFirst({
      where: { id: propertyId, clientId, companyId },
    }))
  )
    throw new BadRequestException('Property does not belong to this client');
  if (client.archived) {
    if (!reactivateForNewWork || reactivateForNewWork.companyId !== companyId)
      throw new ConflictException('Client is archived; reactivate before this operation');
    await tx.client.update({
      where: { id: clientId },
      data: { archived: false, archivedAt: null },
    });
    await record(tx, reactivateForNewWork, 'client.reactivated', 'client', clientId, { reason: 'NEW_WORK' });
  }
}
export async function accessibleJob(tx: Prisma.TransactionClient, actor: Actor, jobId: string) {
  // An office user with jobs off reaches no job, its files, forms or visits.
  requirePermission(actor, { area: 'jobs', level: 'VIEW' });
  const job = await tx.job.findFirst({
    where: {
      id: jobId,
      companyId: actor.companyId,
      ...(actor.role === 'FIELD' ? { visits: { some: { assignments: { some: { userId: actor.id } } } } } : {}),
    },
  });
  if (!job) throw new NotFoundException('Job not found');
  return job;
}
export function office(actor: Actor) {
  if (actor.role === 'FIELD') throw new ForbiddenException('Office permission required');
}
export function admin(actor: Actor) {
  if (actor.role !== 'ADMIN') throw new ForbiddenException('Administrator permission required');
}
export function fieldVisit<
  T extends {
    taxBps: unknown;
    pricingCapturedAt: unknown;
    pricingCustomized: unknown;
  },
>(visit: T) {
  const { taxBps: _tax, pricingCapturedAt: _captured, pricingCustomized: _customized, ...safe } = visit;
  return safe;
}
type JobOfVisit = {
  id: string;
  number: number;
  title: string;
  status: unknown;
  bookedAt: Date | null;
  client: { id: string; name: string };
  property: {
    id: string;
    name: string;
    address: string;
    city: string | null;
    postalCode: string | null;
    latitude?: number | null;
    longitude?: number | null;
    locationSource?: string | null;
  } | null;
};
/**
 * A visit as a user with client access at NAME_ADDRESS sees it: the assigned work, the client's name and the service
 * address. Prices, the client's contact details and the property's access notes and tax are left out field by field,
 * whatever the query included.
 */
export function nameAndAddressVisit<
  T extends { taxBps: unknown; pricingCapturedAt: unknown; pricingCustomized: unknown; job: JobOfVisit },
>(visit: T) {
  const { job, ...rest } = fieldVisit(visit);
  // The service address's pin is part of the address (the schedule's map drawer).
  const property = job.property && {
    id: job.property.id,
    name: job.property.name,
    address: job.property.address,
    city: job.property.city,
    postalCode: job.property.postalCode,
    latitude: job.property.latitude ?? null,
    longitude: job.property.longitude ?? null,
    locationSource: job.property.locationSource ?? null,
  };
  return {
    ...rest,
    job: {
      id: job.id,
      number: job.number,
      title: job.title,
      status: job.status,
      bookedAt: job.bookedAt,
      client: { id: job.client.id, name: job.client.name },
      property,
    },
  };
}
export const safeUser = {
  id: true,
  companyId: true,
  name: true,
  email: true,
  role: true,
  active: true,
  hourlyCostCents: true,
  createdAt: true,
} as const;
export const documentInclude = {
  client: true,
  property: true,
  lineItems: { orderBy: { position: 'asc' as const } },
};
export async function nextNumber(tx: Prisma.TransactionClient, companyId: string, type: 'quote' | 'job' | 'invoice') {
  const company = await tx.company.update({
    where: { id: companyId },
    data:
      type === 'quote'
        ? { nextQuote: { increment: 1 } }
        : type === 'job'
          ? { nextJob: { increment: 1 } }
          : { nextInvoice: { increment: 1 } },
  });
  return type === 'quote' ? company.nextQuote - 1 : type === 'job' ? company.nextJob - 1 : company.nextInvoice - 1;
}
