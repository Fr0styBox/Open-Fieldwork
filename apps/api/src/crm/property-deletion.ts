import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';

type Tx = Prisma.TransactionClient;

/**
 * Properties. Open Fieldwork keeps business records rather than deleting a property with its quotes and jobs: a
 * property can be deleted only while no request, quote, job or invoice uses it (the `Property_delete_check` trigger
 * backs this up), and the deletion needs an explicit confirmation. Its contact links and property custom field values
 * go with it.
 */
export type PropertyRecords = {
  requests: number;
  quotes: number;
  jobs: number;
  invoices: number;
  /** Treatment records are kept. */ chemicalTreatments?: number;
};
const recordNames: Record<keyof PropertyRecords, [string, string]> = {
  requests: ['request', 'requests'],
  quotes: ['quote', 'quotes'],
  jobs: ['job', 'jobs'],
  invoices: ['invoice', 'invoices'],
  chemicalTreatments: ['chemical treatment record', 'chemical treatment records'],
};
export function propertyDeletionBlockers(records: PropertyRecords): string[] {
  return (Object.keys(recordNames) as (keyof PropertyRecords)[])
    .filter((key) => (records[key] ?? 0) > 0)
    .map((key) => `${records[key]} ${recordNames[key][records[key] === 1 ? 0 : 1]}`);
}
export function propertyDeletionRefusal(blockers: string[]) {
  const list =
    blockers.length > 1 ? `${blockers.slice(0, -1).join(', ')} and ${blockers[blockers.length - 1]}` : blockers[0];
  return `This property has ${list}, so it cannot be deleted. Its records keep the address; add a new property for new work instead.`;
}

/** What deleting the property would do: what blocks it, or what goes with it. */
export async function propertyDeletionImpact(tx: Tx, companyId: string, propertyId: string) {
  const property = await tx.property.findFirst({
    where: { id: propertyId, companyId },
    select: { id: true, name: true, address: true, clientId: true },
  });
  if (!property) throw new NotFoundException('Property not found');
  const [requests, quotes, jobs, invoices, combined, contacts, customFieldValues, chemicalTreatments] =
    await Promise.all([
      tx.serviceRequest.count({ where: { companyId, propertyId } }),
      tx.quote.count({ where: { companyId, propertyId } }),
      tx.job.count({ where: { companyId, propertyId } }),
      tx.invoice.count({ where: { companyId, propertyId } }),
      // A combined invoice names each covered property on its source memberships.
      tx.invoice.count({ where: { companyId, NOT: { propertyId }, sourceJobs: { some: { companyId, propertyId } } } }),
      tx.contactProperty.count({ where: { propertyId, contact: { companyId } } }),
      tx.customFieldValue.count({ where: { companyId, entityType: 'PROPERTY', entityId: propertyId } }),
      tx.chemicalTreatment.count({ where: { companyId, propertyId } }),
    ]);
  const blockers = propertyDeletionBlockers({
    requests,
    quotes,
    jobs,
    invoices: invoices + combined,
    chemicalTreatments,
  });
  return {
    property,
    deletable: !blockers.length,
    blockers,
    message: blockers.length ? propertyDeletionRefusal(blockers) : null,
    removes: { contacts, customFieldValues },
  };
}

export async function deleteProperty(tx: Tx, actor: Actor, propertyId: string) {
  const impact = await propertyDeletionImpact(tx, actor.companyId, propertyId);
  if (!impact.deletable)
    throw new ConflictException({ message: impact.message, code: 'PROPERTY_IN_USE', blockers: impact.blockers });
  await tx.contactProperty.deleteMany({ where: { propertyId } });
  await tx.customFieldValue.deleteMany({
    where: { companyId: actor.companyId, entityType: 'PROPERTY', entityId: propertyId },
  });
  await tx.property.delete({ where: { id: propertyId } });
  await record(tx, actor, 'property.deleted', 'property', propertyId, {
    name: impact.property.name,
    address: impact.property.address,
    clientId: impact.property.clientId,
    ...impact.removes,
  });
  return { id: propertyId, deleted: true, clientId: impact.property.clientId, ...impact.removes };
}
