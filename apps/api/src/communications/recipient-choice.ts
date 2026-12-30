import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * Who one quote, invoice or job follow-up email goes to. The sender may leave out any of the people it would go to
 * (the client and the billing contacts for its property; for a follow-up, those who have not turned follow-ups off)
 * and add up to ten other addresses, such as the client's other emails. Reminders and follow-ups of the email go only
 * to the people it was sent to, never to the added addresses (as CC and BCC never were; docs/features/reminders.md).
 * Contract: docs/features/email-recipients.md.
 */
export const MAX_OTHER_ADDRESSES = 10;
const address = z.string().trim().email('Enter email addresses like name@example.com').max(254);
export const recipientChoiceInput = z
  .object({
    /** Addresses of the usual recipients to leave out of this email. */
    leaveOut: z.array(address).max(100).optional(),
    /** Other addresses for this email only. */
    others: z.array(address).max(MAX_OTHER_ADDRESSES, `Add at most ${MAX_OTHER_ADDRESSES} other addresses`).optional(),
  })
  .strict();
export type RecipientChoice = z.infer<typeof recipientChoiceInput>;

/**
 * Applies a choice to an email's usual recipients: who stays, the other addresses (each once), and who was left out.
 * Leaving out someone who is not a recipient, or adding someone who already is, is refused; so is leaving nobody.
 */
export function chooseRecipients<T extends { email: string }>(usual: T[], choice?: RecipientChoice | null) {
  if (!choice) return { kept: usual, others: [] as string[], leaveOut: [] as string[] };
  const usualKeys = new Set(usual.map((recipient) => recipient.email.trim().toLowerCase()));
  const leaveOut = [...new Set((choice.leaveOut ?? []).map((email) => email.toLowerCase()))];
  for (const email of leaveOut)
    if (!usualKeys.has(email)) throw new BadRequestException(`${email} is not one of this email's recipients`);
  const others: string[] = [],
    seen = new Set<string>();
  for (const email of choice.others ?? []) {
    const key = email.toLowerCase();
    if (usualKeys.has(key)) throw new BadRequestException(`${email} already receives this email`);
    if (!seen.has(key)) {
      seen.add(key);
      others.push(email);
    }
  }
  const kept = usual.filter((recipient) => !leaveOut.includes(recipient.email.trim().toLowerCase()));
  if (leaveOut.length && !kept.length && !others.length) throw new BadRequestException('Choose at least one recipient');
  return { kept, others, leaveOut };
}

/** What a send keeps on its queued email: who was left out and the other addresses, only when chosen. */
export const recipientPayload = (chosen: { leaveOut: string[]; others: string[] }) => ({
  ...(chosen.leaveOut.length ? { leaveOut: chosen.leaveOut } : {}),
  ...(chosen.others.length ? { otherTo: chosen.others } : {}),
});

const stringList = (value: unknown) =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
/** The added addresses a queued email carries. */
export const otherAddresses = (payload: unknown) => stringList((payload as Record<string, unknown> | null)?.otherTo);

/**
 * When the email is sent: the usual recipients (`leaveOut` applied when they are worked out now rather than pinned
 * when it was queued), then the other addresses, each once.
 */
export function sendAddresses(usual: string[], payload: unknown, applyLeaveOut: boolean) {
  const leaveOut = new Set(
    applyLeaveOut
      ? stringList((payload as Record<string, unknown> | null)?.leaveOut).map((email) => email.toLowerCase())
      : [],
  );
  const result: string[] = [],
    seen = new Set<string>();
  for (const email of [...usual.filter((entry) => !leaveOut.has(entry.toLowerCase())), ...otherAddresses(payload)]) {
    const key = email.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(email);
    }
  }
  return result;
}
