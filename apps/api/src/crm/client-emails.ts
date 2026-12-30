import { z } from 'zod';
import { id } from '../common/validation';

/**
 * Emails staff send to a client from the client list or profile.
 * - "Send Login Email": a fixed email with a client hub link (it cannot be customized).
 * - Row action "send a general email": a subject and message of the staff member's choosing, to the client's email
 *   and any of the client's contacts chosen.
 * Local development captures them in the test mailbox; nothing reaches real clients.
 */
const oneLine = (value: string) => !/[\r\n]/.test(value);
export const generalEmailInput = z
  .object({
    subject: z
      .string()
      .trim()
      .min(1, 'Enter a subject')
      .max(200, 'A subject is at most 200 characters')
      .refine(oneLine, 'A subject is one line'),
    message: z.string().trim().min(1, 'Enter a message').max(5000, 'A message is at most 5,000 characters'),
    /** Contacts to copy in; the client's own email is always included when there is one. */
    contactIds: z.array(id).max(50).optional(),
    includeClient: z.boolean().default(true),
  })
  .strict();
/** The address is recorded when staff ask, so the history shows it; the email is not sent if it has since changed. */
// senderId, the person who sent the email, for the Reply-To.
// requestedBy CLIENT when the client asked for the link on the company's sign-in page.
export const loginEmailPayload = z
  .object({
    clientId: id,
    email: z.string().email().max(320).optional(),
    senderId: id.optional(),
    requestedBy: z.literal('CLIENT').optional(),
  })
  .strict();
export const generalEmailPayload = z
  .object({
    clientId: id,
    subject: z.string().min(1).max(200).refine(oneLine),
    message: z.string().min(1).max(5000),
    recipients: z.array(z.string().email().max(254)).min(1).max(51),
    senderId: id.optional(),
  })
  .strict();

/** The addresses a general email goes to: the client's (when included) and the chosen contacts', each once. */
export function generalEmailRecipients(
  client: { email: string | null },
  contacts: { email: string | null }[],
  includeClient: boolean,
) {
  const all = [
    ...(includeClient && client.email ? [client.email] : []),
    ...contacts.map((contact) => contact.email).filter((email): email is string => !!email),
  ];
  const seen = new Set<string>();
  return all.filter((email) => {
    const key = email.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
