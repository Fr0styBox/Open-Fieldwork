import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * "Send me a copy" blind-copies the person sending a quote, invoice or job follow-up email. The send records who
 * asked (`copyToId`); the copy goes to that person's address when the email is sent, while they are still active, and
 * never to reminders or follow-ups of it (they are other messages). Contract: docs/features/email-recipients.md.
 */
export const copyEventTypes = new Set(['quote.send_requested', 'invoice.send_requested', 'job.follow_up']);

/** The payload field a send adds when the sender asked for a copy. */
export const copyPayload = (copyToSender: boolean | undefined, actorId: string) =>
  copyToSender ? { copyToId: actorId } : {};

/** The blind copy of an email when it is sent: the sender's current address, unless it already receives the email. */
export async function copyAddresses(
  db: Db,
  event: { companyId: string; type: string; payload: unknown },
  to: string[],
) {
  if (!copyEventTypes.has(event.type)) return [];
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (typeof payload.copyToId !== 'string') return [];
  const user = await db.user.findFirst({
    where: { id: payload.copyToId, companyId: event.companyId, active: true },
    select: { email: true },
  });
  if (!user) return [];
  const address = user.email.toLowerCase();
  return to.some((recipient) => recipient.toLowerCase() === address) ? [] : [user.email];
}
