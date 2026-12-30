import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma';
import type { LocalMailMessage } from './local-mail.adapter';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * A copy of each client email as it was sent, kept once the local adapter accepts it, for the client's Communication
 * tab and the Job Follow-Up Emails report. Staff notices are not kept. Link codes (client hub and survey links) are
 * removed: the copy is for reading, and the working link stays the client's. Emails sent before migration 091 have no
 * copy. Contract: docs/features/sent-emails.md.
 */
export const copiedTypes = new Set([
  'quote.send_requested',
  'quote.approval_confirmation',
  'invoice.send_requested',
  'invoice.void_notice',
  'payment.receipt_requested',
  'automation.notify',
  'client_payment.receipt_requested',
  'client.statement_requested',
  'portal.login_email',
  'client.general_email',
  'job.signature_copy',
  'request.booking_confirmed',
  'request.booking_declined',
  'request.received_confirmation',
  'reminder.send_requested',
  'appointment.reminder',
  'checklist.email_requested',
  'chemical_treatment.email_requested',
  'deposit.receipt_requested',
  'job.follow_up',
]);

/** "…/portal#token=[link code removed]": any run of 32 or more link characters inside a web address. */
export const withoutLinkCodes = (text: string) =>
  text.replace(/(https?:\/\/\S*?)[A-Za-z0-9_-]{32,}/g, '$1[link code removed]');

/** The copy kept of a sent email, within the stored limits (SentEmail_shape_check). */
export function sentCopy(
  event: { id: string; companyId: string },
  message: Omit<LocalMailMessage, 'eventId'>,
  copies: string[],
) {
  return {
    outboxId: event.id,
    companyId: event.companyId,
    subject: message.subject.slice(0, 300) || '(no subject)',
    body: withoutLinkCodes(message.text).slice(0, 20000),
    recipients: message.to.slice(0, 120),
    copies: copies.slice(0, 5),
    attachments: (message.attachments ?? [])
      .slice(0, 20)
      .map((file) => ({ fileName: file.filename, contentType: file.contentType, size: file.content.length })),
  };
}

/** Keeps the copy of a client email just sent (once; a retry finds it kept). */
export async function keepSentCopy(
  db: Db,
  event: { id: string; companyId: string; type: string },
  message: Omit<LocalMailMessage, 'eventId'>,
  copies: string[],
) {
  if (!copiedTypes.has(event.type) || !message.to.length) return false;
  await db.sentEmail.createMany({ data: [sentCopy(event, message, copies)], skipDuplicates: true });
  return true;
}

/** A kept copy as the Communication tab shows it. */
export const presentCopy = (copy: {
  subject: string;
  body: string;
  recipients: unknown;
  copies: unknown;
  attachments: unknown;
  sentAt: Date;
}) => ({
  subject: copy.subject,
  body: copy.body,
  sentAt: copy.sentAt,
  recipients: Array.isArray(copy.recipients)
    ? copy.recipients.filter((entry): entry is string => typeof entry === 'string')
    : [],
  copies: Array.isArray(copy.copies) ? copy.copies.filter((entry): entry is string => typeof entry === 'string') : [],
  attachments: Array.isArray(copy.attachments)
    ? (copy.attachments as { fileName?: unknown; contentType?: unknown; size?: unknown }[]).map((file) => ({
        fileName: String(file.fileName ?? ''),
        contentType: String(file.contentType ?? ''),
        size: Number(file.size ?? 0),
      }))
    : [],
});
