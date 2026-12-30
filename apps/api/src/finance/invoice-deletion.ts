import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { json } from '../invoicing/invoicing-hooks';
import { lockBillingJobs } from './billing-ledger';
import { deletableDraft } from './invoice-closure';

type Tx = Prisma.TransactionClient;

/**
 * A draft that was never issued can be deleted when it has nothing that must be kept; an issued invoice is voided
 * instead. These are the records that keep a draft from being deleted, each of them append-only or history elsewhere.
 */
export const draftBlockers = [
  'PAYMENTS',
  'REFUNDS',
  'DEPOSITS',
  'DELIVERIES',
  'PAYMENT_REMINDERS',
  'RELEASE_HISTORY',
  'EMAILS',
  'FILES',
] as const;
export type DraftBlocker = (typeof draftBlockers)[number];
const blockerLabels: Record<DraftBlocker, string> = {
  PAYMENTS: 'payments',
  REFUNDS: 'refunds',
  DEPOSITS: 'deposits',
  DELIVERIES: 'a delivery record',
  PAYMENT_REMINDERS: 'payment reminders',
  RELEASE_HISTORY: 'billing history',
  EMAILS: 'emails',
  FILES: 'files on its notes',
};

export const draftDeletionBlockers = (counts: Record<DraftBlocker, number>) =>
  draftBlockers.filter((blocker) => counts[blocker] > 0);

const list = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
export const draftDeletionRefusal = (blockers: DraftBlocker[]) =>
  `This draft has ${list(blockers.map((blocker) => blockerLabels[blocker]))}, which must be kept, so it cannot be deleted. Void it instead.`;

/**
 * Deletes a never-issued draft in the caller's serializable transaction, with its source jobs locked. What it billed
 * can be billed again: its charges, job allocations and visit reservations go with it (no release history is needed,
 * since it was never issued), and invoicing reminders it resolved reopen as they do when an invoice is voided. Its
 * lines, notes (without files) and custom field values go too. The number is not reused, and the audit entry keeps
 * what the draft was.
 */
export async function deleteDraftInvoice(tx: Tx, actor: Actor, invoiceId: string) {
  const companyId = actor.companyId;
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      issuedAt: true,
      clientId: true,
      jobId: true,
      totalCents: true,
      batchId: true,
      sourceJobs: { select: { jobId: true } },
    },
  });
  if (!deletableDraft(invoice))
    throw new ConflictException({
      code: 'INVOICE_NOT_DRAFT',
      message: 'Only a draft that was never sent can be deleted. Void a sent invoice instead.',
    });
  const jobIds = [
    ...new Set([invoice.jobId, ...invoice.sourceJobs.map((row) => row.jobId)].filter((id): id is string => !!id)),
  ].sort();
  await lockBillingJobs(tx, companyId, jobIds);
  const [payments, refunds, deposits, deliveries, reminders, releases, emails, files] = await Promise.all([
    tx.payment.count({ where: { companyId, invoiceId } }),
    tx.paymentRefund.count({ where: { companyId, invoiceId } }),
    tx.depositApplication.count({ where: { companyId, invoiceId } }),
    tx.invoiceDeliveryItem.count({ where: { companyId, invoiceId } }),
    tx.reminderEpisode.count({ where: { companyId, invoiceId } }),
    tx.invoiceVisitRelease.count({ where: { companyId, invoiceId } }),
    tx.outboxEvent.count({ where: { companyId, payload: { path: ['invoiceId'], equals: invoiceId } } }),
    tx.attachment.count({ where: { companyId, note: { invoiceId } } }),
  ]);
  const blockers = draftDeletionBlockers({
    PAYMENTS: payments,
    REFUNDS: refunds,
    DEPOSITS: deposits,
    DELIVERIES: deliveries,
    PAYMENT_REMINDERS: reminders,
    RELEASE_HISTORY: releases,
    EMAILS: emails,
    FILES: files,
  });
  if (blockers.length)
    throw new ConflictException({ code: 'INVOICE_HAS_RECORDS', message: draftDeletionRefusal(blockers), blockers });
  // Reminders this draft resolved, or resolved after it billed part of their coverage, need billing again.
  const linked = await tx.invoicingReminderInvoice.findMany({
    where: { companyId, invoiceId },
    select: { reminderId: true },
  });
  const resolved = await tx.invoicingReminder.findMany({
    where: { companyId, state: 'INVOICED', OR: [{ invoiceId }, { id: { in: linked.map((row) => row.reminderId) } }] },
    orderBy: { id: 'asc' },
  });
  for (const before of resolved) {
    const after = await tx.invoicingReminder.update({
      where: { id: before.id },
      data: {
        state: 'OPEN',
        invoiceId: null,
        resolvedAt: null,
        resolvedById: null,
        resolutionReason: null,
        version: { increment: 1 },
      },
    });
    await record(tx, actor, 'invoicing.reminder_reopened', 'invoicingReminder', before.id, {
      before: json(before),
      after: json(after),
      reason: 'INVOICE_DELETED',
      invoiceId,
    });
  }
  await tx.invoicingReminderInvoice.deleteMany({ where: { companyId, invoiceId } });
  const reservations = await tx.invoiceVisit.findMany({ where: { companyId, invoiceId }, select: { visitId: true } });
  await tx.invoiceVisit.deleteMany({ where: { companyId, invoiceId } });
  await tx.invoiceLineItem.deleteMany({ where: { invoiceId } });
  await tx.invoiceCharge.deleteMany({ where: { companyId, invoiceId } });
  await tx.invoiceJob.deleteMany({ where: { companyId, invoiceId } });
  const notes = await tx.note.deleteMany({ where: { companyId, invoiceId } });
  await tx.customFieldValue.deleteMany({ where: { companyId, entityType: 'INVOICE', entityId: invoiceId } });
  await tx.invoice.delete({ where: { id: invoiceId } });
  const releasedVisitIds = reservations.map((row) => row.visitId).sort();
  await record(tx, actor, 'invoice.deleted', 'invoice', invoiceId, {
    number: invoice.number,
    title: invoice.title,
    clientId: invoice.clientId,
    jobIds,
    totalCents: invoice.totalCents,
    batchId: invoice.batchId,
    releasedVisitIds,
    reopenedReminderIds: resolved.map((row) => row.id),
    notesRemoved: notes.count,
  });
  return {
    deleted: true as const,
    id: invoiceId,
    number: invoice.number,
    releasedVisitIds,
    reopenedReminderIds: resolved.map((row) => row.id),
  };
}
