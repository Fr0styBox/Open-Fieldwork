import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { emailMessageInput } from '../communications/email-template-policy';
import { recipientChoiceInput } from '../communications/recipient-choice';
import { contactCoversProperties } from '../crm/contact-policy';

/**
 * An email to the client when a job is closed (when the company turns it on) or sent by a person, optionally asking
 * one survey question answered on a 0-10 scale. Pure rules; the contract is docs/features/job-follow-ups.md.
 */
export const DEFAULT_FOLLOW_UP_QUESTION = 'How likely are you to recommend us to a friend or colleague?';
/** The answer link works for 60 days after the email is sent. */
export const FOLLOW_UP_LINK_DAYS = 60;
export const FOLLOW_UP_COMMENT_MAX = 2000;

const question = z
  .string()
  .trim()
  .min(1, 'Write the survey question')
  .max(200, 'The question is at most 200 characters')
  .refine((value) => !/[\r\n]/.test(value), 'The question is one line');
export const followUpSettingsInput = z
  .object({ auto: z.boolean().optional(), survey: z.boolean().optional(), question: question.optional() })
  .strict()
  .refine(
    (value) => value.auto !== undefined || value.survey !== undefined || value.question !== undefined,
    'Nothing to change',
  );
/** A person's follow-up: with or without the survey, and the message changed for this email (else the template). */
/** `copyToSender`, a blind copy to the person sending it. */
/** `attachmentIds`, files from the notes on the job (and notes linked to it), at most ten. */
export const followUpSendInput = z
  .object({
    survey: z.boolean(),
    message: emailMessageInput.optional(),
    copyToSender: z.boolean().optional(),
    recipients: recipientChoiceInput.optional(),
    attachmentIds: z
      .array(z.string().min(1).max(100))
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length, 'Choose each file once')
      .optional(),
  })
  .strict();
/** The client's answer: a whole score from 0 to 10 and, if they like, a comment. */
export const followUpAnswerInput = z
  .object({
    score: z.number().int().min(0).max(10),
    comment: z
      .string()
      .trim()
      .max(FOLLOW_UP_COMMENT_MAX, `A comment is at most ${FOLLOW_UP_COMMENT_MAX} characters`)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

type Contact = {
  email: string | null;
  active: boolean;
  jobFollowUpsEnabled: boolean;
  properties: { propertyId: string }[];
};
/**
 * Who a follow-up goes to, as appointment reminders choose: the client's own address and the active contacts
 * covering the job's property, each unless they turned job follow-ups off.
 */
export function followUpRecipients(
  client: { email: string | null; jobFollowUpsEnabled: boolean; contacts: Contact[] },
  propertyId: string | null,
) {
  const valid = (email: string | null): email is string => !!email && z.string().email().safeParse(email).success;
  const emails = [
    ...(client.jobFollowUpsEnabled && valid(client.email) ? [client.email] : []),
    ...client.contacts
      .filter(
        (contact) =>
          contact.active &&
          contact.jobFollowUpsEnabled &&
          valid(contact.email) &&
          contactCoversProperties(contact, propertyId),
      )
      .map((contact) => contact.email as string),
  ];
  const unique = new Map<string, string>();
  for (const email of emails)
    if (!unique.has(email.trim().toLowerCase())) unique.set(email.trim().toLowerCase(), email.trim());
  return [...unique.values()];
}

/** Why nobody can receive a follow-up, or null. */
export function followUpBlocked(client: { email: string | null; jobFollowUpsEnabled: boolean }, recipients: string[]) {
  if (recipients.length) return null;
  if (client.email && !client.jobFollowUpsEnabled) return 'This client turned job follow-ups off.';
  return 'This client has no email address that can receive job follow-ups.';
}

/** A new answer link: the token goes in the email only; the database keeps its SHA-256 hash. */
export function followUpLink(now: Date) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: followUpTokenHash(token),
    expiresAt: new Date(now.getTime() + FOLLOW_UP_LINK_DAYS * 86_400_000),
  };
}
export const followUpTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const validFollowUpToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

/** The survey part of the email, below the message (plain text: the question and the page that takes the answer). */
export function surveyLines(surveyQuestion: string, url: string) {
  return [surveyQuestion, `Choose a score from 0 to 10: ${url}`];
}

/** "9/10", with the comment, for the job page and the activity record. */
export const answerLabel = (answer: { score: number; comment: string | null }) =>
  `${answer.score}/10${answer.comment ? `: ${answer.comment}` : ''}`;
