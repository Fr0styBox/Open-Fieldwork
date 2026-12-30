import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { ensureReminderSettings, reconcileReminderEpisode } from '../reminders/reminder-hooks';

type Tx = Prisma.TransactionClient;

/**
 * An authorized, audited administrative closure of the collection follow-up on an issued or partly paid invoice with
 * a balance. Financial settlement stays separate: the invoice keeps its status, balance, payments, receivables and
 * reports (Paid needs real payments or credits; Bad debt and Void are their own actions). While closed, automated
 * collection reminders are suppressed; reopening resumes them for future dates only. Genuine later payments are
 * recorded as usual.
 */
export const closeFollowUpInput = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
export const reopenFollowUpInput = z.object({ reason: z.string().trim().min(1).max(500).optional() }).strict();
type Collectible = { status: string; totalCents: number; paidCents: number };
/** Collection follow-up exists for an issued or partly paid invoice with a balance. */
export const hasCollectionFollowUp = (invoice: Collectible) =>
  ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) && invoice.totalCents > invoice.paidCents;
export const canCloseFollowUp = (invoice: Collectible, open: boolean) => hasCollectionFollowUp(invoice) && !open;

const person = { select: { id: true, name: true } } as const;
const closureSelect = {
  id: true,
  reason: true,
  closedAt: true,
  closedBy: person,
  reopenedAt: true,
  reopenedBy: person,
  reopenReason: true,
} as const;

/**
 * The invoice's closures (oldest first), the open one if any, whether a balance is still being collected
 * (`collectible`; a closure stays open on record if the invoice is later paid, voided or written off) and what an
 * editor may do now.
 */
export async function collectionFollowUp(tx: Tx, companyId: string, invoice: Collectible & { id: string }) {
  const history = await tx.invoiceCollectionClosure.findMany({
    where: { companyId, invoiceId: invoice.id },
    select: closureSelect,
    orderBy: [{ closedAt: 'asc' }, { id: 'asc' }],
  });
  const open = history.find((row) => !row.reopenedAt) ?? null;
  return {
    closed: !!open,
    current: open,
    history,
    collectible: hasCollectionFollowUp(invoice),
    capabilities: { canClose: canCloseFollowUp(invoice, !!open), canReopen: !!open },
  };
}

/** The invoice's live reminder episodes are worked out again: a closure cancels their unsent reminders, a reopen reschedules future ones. */
async function reconcileInvoiceReminders(tx: Tx, companyId: string, invoiceId: string, now: Date) {
  const episodes = await tx.reminderEpisode.findMany({ where: { companyId, invoiceId, supersededAt: null } });
  if (!episodes.length) return;
  const settings = await ensureReminderSettings(tx, companyId);
  for (const episode of episodes) await reconcileReminderEpisode(tx, episode, settings, now);
}

async function lockInvoice(tx: Tx, companyId: string, invoiceId: string) {
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Invoice" WHERE id = ${invoiceId} AND "companyId" = ${companyId} FOR UPDATE`;
  if (!row) throw new NotFoundException('Invoice not found');
  return tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { id: true, status: true, totalCents: true, paidCents: true },
  });
}

export async function closeCollectionFollowUp(
  tx: Tx,
  actor: Actor,
  invoiceId: string,
  input: z.infer<typeof closeFollowUpInput>,
  now = new Date(),
) {
  const invoice = await lockInvoice(tx, actor.companyId, invoiceId);
  const open = await tx.invoiceCollectionClosure.findFirst({
    where: { companyId: actor.companyId, invoiceId, reopenedAt: null },
    select: { id: true },
  });
  if (open)
    throw new ConflictException({
      code: 'FOLLOW_UP_ALREADY_CLOSED',
      message: 'Collection follow-up is already closed for this invoice',
    });
  if (!hasCollectionFollowUp(invoice))
    throw new ConflictException({
      code: 'NO_COLLECTION_FOLLOW_UP',
      message: 'Only an issued or partly paid invoice with a balance has collection follow-up to close',
    });
  const closure = await tx.invoiceCollectionClosure.create({
    data: { companyId: actor.companyId, invoiceId, reason: input.reason, closedAt: now, closedById: actor.id },
    select: { id: true },
  });
  await reconcileInvoiceReminders(tx, actor.companyId, invoiceId, now);
  await record(tx, actor, 'invoice.collection_follow_up_closed', 'invoice', invoiceId, {
    closureId: closure.id,
    reason: input.reason,
    status: invoice.status,
    balanceCents: invoice.totalCents - invoice.paidCents,
  });
  return collectionFollowUp(tx, actor.companyId, invoice);
}

export async function reopenCollectionFollowUp(
  tx: Tx,
  actor: Actor,
  invoiceId: string,
  input: z.infer<typeof reopenFollowUpInput>,
  now = new Date(),
) {
  const invoice = await lockInvoice(tx, actor.companyId, invoiceId);
  const open = await tx.invoiceCollectionClosure.findFirst({
    where: { companyId: actor.companyId, invoiceId, reopenedAt: null },
    select: { id: true },
  });
  if (!open)
    throw new ConflictException({
      code: 'FOLLOW_UP_NOT_CLOSED',
      message: 'Collection follow-up is not closed for this invoice',
    });
  await tx.invoiceCollectionClosure.update({
    where: { id: open.id },
    data: { reopenedAt: now, reopenedById: actor.id, reopenReason: input.reason ?? null },
  });
  await reconcileInvoiceReminders(tx, actor.companyId, invoiceId, now);
  await record(tx, actor, 'invoice.collection_follow_up_reopened', 'invoice', invoiceId, {
    closureId: open.id,
    ...(input.reason ? { reason: input.reason } : {}),
    status: invoice.status,
    balanceCents: invoice.totalCents - invoice.paidCents,
  });
  return collectionFollowUp(tx, actor.companyId, invoice);
}
