import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { enqueue, record } from '../common/prisma';
import { billingRecipientsForProperties } from '../crm/contact-policy';
import { json } from '../invoicing/invoicing-hooks';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { invoiceDocumentInclude, invoicePropertyScope, invoiceScopeSelect, lockBillingJobs } from './billing-ledger';
import { releaseInvoiceDeposits } from './deposits';

type Tx = Prisma.TransactionClient;
type VoidReason = 'DUPLICATE' | 'CREATED_IN_ERROR' | 'CLIENT_REQUEST';
const clientSelect = (companyId: string) => ({
  name: true,
  email: true,
  contacts: {
    where: { companyId },
    select: {
      id: true,
      name: true,
      email: true,
      active: true,
      isBillingContact: true,
      properties: { select: { propertyId: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
});

/**
 * Void an unpaid invoice in the caller's serializable transaction. The ledger rows stay as history
 * (conservation triggers forbid deleting them); what changes is that the work they billed can be billed again:
 * claims are marked released, visit reservations move to release history, a single-job billing key is renamed and
 * reminders that the invoice resolved reopen. Payment reminders stop, and a previously issued invoice queues a
 * local void notice to its billing recipients.
 */
export async function voidInvoice(tx: Tx, actor: Actor, invoiceId: string, reason: VoidReason) {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: {
      id: true,
      status: true,
      jobId: true,
      billingKey: true,
      ...invoiceScopeSelect,
      sourceJobs: { select: { propertyId: true, jobId: true } },
      client: { select: clientSelect(actor.companyId) },
    },
  });
  const jobIds = [
    ...new Set([invoice.jobId, ...invoice.sourceJobs.map((row) => row.jobId)].filter((id): id is string => !!id)),
  ];
  await lockBillingJobs(tx, actor.companyId, jobIds);
  const now = new Date();
  // Applied deposits return to client credit. They are released while the invoice is still open, and its paid
  // amount (deposits only; recorded payments block void) returns to zero with the status change.
  const releasedDeposits = await releaseInvoiceDeposits(tx, actor.companyId, invoiceId, now);
  // Status first: the release guards accept released claims and history only for a voided invoice.
  const result = await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      status: 'VOID',
      voidedAt: now,
      voidReason: reason,
      paidCents: 0,
      depositCents: 0,
      ...(invoice.billingKey?.startsWith('single:') || invoice.billingKey?.startsWith('installment:')
        ? { billingKey: `void:${invoiceId}` }
        : {}),
    },
    include: invoiceDocumentInclude,
  });
  await tx.invoiceCharge.updateMany({
    where: { companyId: actor.companyId, invoiceId, releasedAt: null },
    data: { releasedAt: now },
  });
  const reservations = await tx.invoiceVisit.findMany({ where: { companyId: actor.companyId, invoiceId } });
  if (reservations.length) {
    await tx.invoiceVisitRelease.createMany({
      data: reservations.map((row) => ({
        companyId: actor.companyId,
        invoiceId,
        visitId: row.visitId,
        jobId: row.jobId,
        chargeId: row.chargeId,
        serviceDate: row.serviceDate,
        reservedAt: row.createdAt,
        releasedAt: now,
      })),
    });
    await tx.invoiceVisit.deleteMany({ where: { companyId: actor.companyId, invoiceId } });
  }
  // Reminders this invoice resolved, or resolved later after it billed part of their coverage, need billing again.
  const linked = await tx.invoicingReminderInvoice.findMany({
    where: { companyId: actor.companyId, invoiceId },
    select: { reminderId: true },
  });
  const resolved = await tx.invoicingReminder.findMany({
    where: {
      companyId: actor.companyId,
      state: 'INVOICED',
      OR: [{ invoiceId }, { id: { in: linked.map((row) => row.reminderId) } }],
    },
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
      reason: 'INVOICE_VOIDED',
      invoiceId,
    });
  }
  await cancelDocumentReminders(tx, actor.companyId, 'INVOICE', invoiceId, 'DOCUMENT_INELIGIBLE', now);
  let noticeOutboxId: string | null = null;
  if (
    invoice.status !== 'DRAFT' &&
    billingRecipientsForProperties(invoice.client, invoicePropertyScope(invoice)).length
  )
    noticeOutboxId = (await enqueue(tx, actor.companyId, 'invoice.void_notice', { invoiceId, senderId: actor.id })).id;
  await record(tx, actor, 'invoice.voided', 'invoice', invoiceId, {
    reason,
    statusBefore: invoice.status,
    releasedVisitIds: reservations.map((row) => row.visitId).sort(),
    reopenedReminderIds: resolved.map((row) => row.id),
    noticeOutboxId,
    releasedDeposits: releasedDeposits.map((row) => ({ depositId: row.depositId, amountCents: row.amountCents })),
  });
  return {
    result,
    releasedVisitIds: reservations.map((row) => row.visitId),
    reopenedReminderIds: resolved.map((row) => row.id),
    noticeOutboxId,
  };
}
