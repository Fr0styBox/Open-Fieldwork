import { replyChoiceInput } from '../communications/email-reply-to';
import { z } from 'zod';
import { emailMessageInput, emailTemplateInput } from '../communications/email-template-policy';
import { recipientChoiceInput } from '../communications/recipient-choice';
import { id } from '../common/validation';

/**
 * Batch invoice delivery is a separate step after creation: choose email or standard mail, then select draft,
 * awaiting-payment or past-due invoices. Printing never issues drafts, and a resend keeps the existing reminder
 * episode.
 */
export const deliveryLimits = { invoices: 100, recipients: 100, groupItems: 100, candidates: 1000 } as const;
export const labelFormats = ['AVERY_5160', 'AVERY_7160', 'ENVELOPE_10'] as const;
export type LabelFormat = (typeof labelFormats)[number];
export type DeliveryMethod = 'EMAIL' | 'PRINT';
export type DeliveryGroup = 'DRAFT' | 'AWAITING_PAYMENT' | 'PAST_DUE';
export type PlannedOutcome = 'ISSUE_AND_EMAIL' | 'EMAIL' | 'PRINT' | 'SKIP';
export type SkipReason =
  'NOT_DELIVERABLE_STATUS' | 'NO_EMAIL_RECIPIENTS' | 'TOO_MANY_RECIPIENTS' | 'DRAFT_NOT_PRINTABLE';

/** Past due compares the due instant with the start of today in company time, matching reminder due-date rules. */
export function deliveryGroup(
  invoice: { status: string; totalCents: number; paidCents: number; dueAt: Date | null },
  todayStart: Date,
): DeliveryGroup | null {
  if (invoice.status === 'DRAFT') return 'DRAFT';
  if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || invoice.totalCents <= invoice.paidCents) return null;
  return invoice.dueAt && invoice.dueAt < todayStart ? 'PAST_DUE' : 'AWAITING_PAYMENT';
}

export function planDelivery(
  method: DeliveryMethod,
  group: DeliveryGroup | null,
  recipientCount: number,
): { outcome: PlannedOutcome; reason: SkipReason | null } {
  const skip = (reason: SkipReason) => ({ outcome: 'SKIP' as const, reason });
  if (!group) return skip('NOT_DELIVERABLE_STATUS');
  if (method === 'PRINT') return group === 'DRAFT' ? skip('DRAFT_NOT_PRINTABLE') : { outcome: 'PRINT', reason: null };
  if (!recipientCount) return skip('NO_EMAIL_RECIPIENTS');
  if (recipientCount > deliveryLimits.recipients) return skip('TOO_MANY_RECIPIENTS');
  return group === 'DRAFT' ? { outcome: 'ISSUE_AND_EMAIL', reason: null } : { outcome: 'EMAIL', reason: null };
}

/** A mailing label is the client's name plus a non-empty free-text billing address; otherwise no label is printed. */
export function labelLines(client: { name: string; billingAddress: string | null }) {
  const address = (client.billingAddress ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return address.length ? [client.name.trim(), ...address] : null;
}

const invoiceIds = z
  .array(id)
  .min(1)
  .max(deliveryLimits.invoices)
  .refine((ids) => new Set(ids).size === ids.length, 'An invoice may appear once');
export const deliveryInputSchema = z.discriminatedUnion('method', [
  // Note files, when one invoice is emailed (documents/email-attachments.ts). Left out
  // when unused, so earlier deliveries keep the same retry fingerprint.
  z
    .object({
      method: z.literal('EMAIL'),
      attachPdf: z.boolean().default(false),
      attachmentIds: z
        .array(id)
        .max(10)
        .refine((ids) => new Set(ids).size === ids.length, 'Choose each file once')
        .optional(), // The invoice email template for this run, variables
      // and all; each invoice fills its own when its email is composed. `message` stays the filled text of a one-invoice send.
      message: emailMessageInput.optional(),
      template: emailTemplateInput('INVOICE').optional(),
      replyTo: replyChoiceInput.optional(),
      copyToSender: z.boolean().optional(),
      recipients: recipientChoiceInput.optional(),
      invoiceIds,
    })
    .strict(),
  z.object({ method: z.literal('PRINT'), labelFormat: z.enum(labelFormats), invoiceIds }).strict(),
]);
export type DeliveryInput = z.infer<typeof deliveryInputSchema>;
export const deliveryCreateSchema = z
  .object({
    input: deliveryInputSchema,
    previewToken: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: z.string().trim().min(8).max(150),
  })
  .strict();
export const deliveryOptionsSchema = z
  .object({ method: z.enum(['EMAIL', 'PRINT']), search: z.string().trim().max(200).optional() })
  .strict();
