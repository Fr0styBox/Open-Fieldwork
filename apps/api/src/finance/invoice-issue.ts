import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { enqueue, record } from '../common/prisma';
import { captureReminderEpisode } from '../reminders/reminder-hooks';
import { invoiceDocumentInclude } from './billing-ledger';
import { sentStatus } from './deposit-policy';
import { termDueFields } from './payment-terms';

type Tx = Prisma.TransactionClient;

/**
 * Queue an invoice email. The first real send captures the reminder episode (original recipients and reminder
 * slots), so payment reminders follow an accepted original. Later re-sends keep the current episode: re-creating it
 * would re-schedule already past-due reminders. `payload` adds fields such as a PDF attachment request.
 */
export async function queueInvoiceSend(
  tx: Tx,
  companyId: string,
  invoiceId: string,
  requestedAt: Date,
  startEpisode: boolean,
  payload?: Prisma.InputJsonObject,
) {
  if (!startEpisode) return enqueue(tx, companyId, 'invoice.send_requested', { invoiceId, ...payload });
  const event = await enqueue(tx, companyId, 'invoice.send_requested', { invoiceId });
  const leaveOut = Array.isArray(payload?.leaveOut)
    ? payload.leaveOut.filter((email): email is string => typeof email === 'string')
    : [];
  const episode = await captureReminderEpisode(tx, companyId, 'INVOICE', invoiceId, event.id, requestedAt, leaveOut);
  if (payload)
    await tx.outboxEvent.update({
      where: { id: event.id },
      data: { payload: { invoiceId, episodeId: episode.id, ...payload } },
    });
  return event;
}

/**
 * DRAFT → ISSUED (PAID at a zero total) with its original send, in the caller's transaction. Shared by the
 * single-invoice route and batch delivery so both issue identically.
 */
export async function issueDraftInvoice(
  tx: Tx,
  actor: Actor,
  invoice: { id: string; totalCents: number; paidCents: number },
  audit?: Prisma.InputJsonObject,
  payload?: Prisma.InputJsonObject,
) {
  // A zero total, or deposits applied to the draft, settle it on sending. Without a due date, the client's
  // payment term sets one.
  const sentAt = new Date();
  const result = await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      status: sentStatus(invoice.totalCents, invoice.paidCents),
      issuedAt: sentAt,
      ...(await termDueFields(tx, actor.companyId, invoice.id, sentAt)),
    },
    include: invoiceDocumentInclude,
  });
  await record(tx, actor, 'invoice.issued', 'invoice', invoice.id, audit);
  const event = await queueInvoiceSend(tx, actor.companyId, invoice.id, result.issuedAt!, true, {
    senderId: actor.id,
    ...(payload ?? {}),
  });
  return { result, event };
}

/**
 * "Mark as sent": the draft is recorded as sent without delivering anything. No message is queued
 * and no reminder episode exists until the invoice is first emailed, because reminders follow an accepted original.
 */
export async function markDraftSent(
  tx: Tx,
  actor: Actor,
  invoice: { id: string; totalCents: number; paidCents: number },
) {
  const sentAt = new Date();
  const result = await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      status: sentStatus(invoice.totalCents, invoice.paidCents),
      issuedAt: sentAt,
      ...(await termDueFields(tx, actor.companyId, invoice.id, sentAt)),
    },
    include: invoiceDocumentInclude,
  });
  await record(tx, actor, 'invoice.issued', 'invoice', invoice.id, { delivery: 'MARKED_SENT' });
  return result;
}
