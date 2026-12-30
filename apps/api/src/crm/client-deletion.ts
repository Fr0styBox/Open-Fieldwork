import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';

type Tx = Prisma.TransactionClient;

/**
 * Open Fieldwork keeps business records rather than deleting a client with its work, as for jobs, visits and
 * properties: a client can be deleted only while no request, quote, job, invoice, payment, deposit, chemical
 * treatment record, emailed statement, emailed message or file belongs to them (the database's restricting foreign
 * keys back this up). Their properties, contacts, tags, portal links, custom field values and internal notes go with
 * them, and the deletion needs an explicit confirmation.
 */
export type ClientRecords = {
  requests: number;
  quotes: number;
  jobs: number;
  invoices: number;
  payments: number;
  deposits: number;
  initialBalances?: number;
  chemicalTreatments: number;
  statements: number;
  messages?: number;
  files?: number;
  acceptances?: number;
};
const recordNames: Record<keyof ClientRecords, [string, string]> = {
  requests: ['request', 'requests'],
  quotes: ['quote', 'quotes'],
  jobs: ['job', 'jobs'],
  invoices: ['invoice', 'invoices'],
  payments: ['payment', 'payments'],
  deposits: ['deposit', 'deposits'],
  initialBalances: ['initial balance', 'initial balances'],
  chemicalTreatments: ['chemical treatment record', 'chemical treatment records'],
  statements: ['emailed statement', 'emailed statements'],
  messages: ['emailed message', 'emailed messages'],
  files: ['file', 'files'],
  // A client's acceptance of the Client Hub Terms is a kept legal record.
  acceptances: ['client hub terms acceptance', 'client hub terms acceptances'],
};
export function clientDeletionBlockers(records: ClientRecords): string[] {
  return (Object.keys(recordNames) as (keyof ClientRecords)[])
    .filter((key) => (records[key] ?? 0) > 0)
    .map((key) => `${records[key]} ${recordNames[key][records[key] === 1 ? 0 : 1]}`);
}
export function clientDeletionRefusal(blockers: string[]) {
  const list =
    blockers.length > 1 ? `${blockers.slice(0, -1).join(', ')} and ${blockers[blockers.length - 1]}` : blockers[0];
  return `This client has ${list}, so they cannot be deleted. Archive them instead to keep their history.`;
}

/** What deleting the client would do: what blocks it, or what goes with it. */
export async function clientDeletionImpact(tx: Tx, companyId: string, clientId: string) {
  const client = await tx.client.findFirst({
    where: { id: clientId, companyId },
    select: { id: true, name: true, archived: true },
  });
  if (!client) throw new NotFoundException('Client not found');
  const properties = (await tx.property.findMany({ where: { companyId, clientId }, select: { id: true } })).map(
    (property) => property.id,
  );
  const [
    requests,
    quotes,
    jobs,
    invoices,
    payments,
    deposits,
    initialBalances,
    chemicalTreatments,
    statements,
    messages,
    files,
    acceptances,
    contacts,
    tags,
    portalLinks,
    customFieldValues,
    notes,
    tasks,
  ] = await Promise.all([
    tx.serviceRequest.count({ where: { companyId, clientId } }),
    tx.quote.count({ where: { companyId, clientId } }),
    tx.job.count({ where: { companyId, clientId } }),
    tx.invoice.count({ where: { companyId, clientId } }),
    tx.clientPayment.count({ where: { companyId, clientId } }),
    tx.deposit.count({ where: { companyId, clientId } }),
    // An initial balance is account history too, removed or not.
    tx.clientInitialBalance.count({ where: { companyId, clientId } }),
    tx.chemicalTreatment.count({ where: { companyId, clientId } }),
    // A statement has no record of its own; the queued email is the trace that it was sent.
    tx.outboxEvent.count({
      where: { companyId, type: 'client.statement_requested', payload: { path: ['clientId'], equals: clientId } },
    }),
    // Emails sent from the client profile (general and client hub login emails) are its communication history.
    tx.outboxEvent.count({
      where: {
        companyId,
        type: { in: ['client.general_email', 'portal.login_email'] },
        payload: { path: ['clientId'], equals: clientId },
      },
    }),
    // Files on the client's notes count as the client's files.
    tx.attachment.count({ where: { companyId, OR: [{ clientId }, { note: { clientId } }] } }),
    tx.legalAcknowledgment.count({ where: { companyId, clientId } }),
    tx.clientContact.count({ where: { companyId, clientId } }),
    tx.clientTag.count({ where: { clientId } }),
    tx.portalAccess.count({ where: { companyId, clientId } }),
    tx.customFieldValue.count({
      where: {
        companyId,
        OR: [
          { entityType: 'CLIENT', entityId: clientId },
          { entityType: 'PROPERTY', entityId: { in: properties } },
        ],
      },
    }),
    tx.note.count({ where: { companyId, clientId } }),
    // Schedule tasks for the client go with them (the database removes them with the client).
    tx.scheduleTask.count({ where: { companyId, clientId } }),
  ]);
  const blockers = clientDeletionBlockers({
    requests,
    quotes,
    jobs,
    invoices,
    payments,
    deposits,
    initialBalances,
    chemicalTreatments,
    statements,
    messages,
    files,
    acceptances,
  });
  return {
    client,
    deletable: !blockers.length,
    blockers,
    message: blockers.length ? clientDeletionRefusal(blockers) : null,
    removes: { properties: properties.length, contacts, tags, portalLinks, customFieldValues, notes, tasks },
    propertyIds: properties,
  };
}

export async function deleteClient(tx: Tx, actor: Actor, clientId: string) {
  const impact = await clientDeletionImpact(tx, actor.companyId, clientId);
  if (!impact.deletable)
    throw new ConflictException({ message: impact.message, code: 'CLIENT_HAS_RECORDS', blockers: impact.blockers });
  const { companyId } = actor,
    propertyIds = impact.propertyIds;
  await tx.contactProperty.deleteMany({ where: { propertyId: { in: propertyIds } } });
  await tx.clientContact.deleteMany({ where: { companyId, clientId } });
  await tx.customFieldValue.deleteMany({
    where: {
      companyId,
      OR: [
        { entityType: 'CLIENT', entityId: clientId },
        { entityType: 'PROPERTY', entityId: { in: propertyIds } },
      ],
    },
  });
  await tx.property.deleteMany({ where: { companyId, clientId } });
  await tx.portalAccess.deleteMany({ where: { companyId, clientId } });
  await tx.note.deleteMany({ where: { companyId, clientId } });
  await tx.client.delete({ where: { id: clientId } });
  await record(tx, actor, 'client.deleted', 'client', clientId, { name: impact.client.name, ...impact.removes });
  return { id: clientId, deleted: true, name: impact.client.name, ...impact.removes };
}
