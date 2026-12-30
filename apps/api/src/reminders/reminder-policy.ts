import { z } from 'zod';
import {
  BillingClient,
  BillingContact,
  BillingRecipient,
  contactCoversProperties,
  PropertyScope,
} from '../crm/contact-policy';
import { addDays, localDate } from '../time/time-policy';

export type ReminderKind = 'QUOTE' | 'INVOICE';
export type Recipient = BillingRecipient;
export interface ReminderClient extends BillingClient {
  quoteFollowupsEnabled: boolean;
  invoiceRemindersEnabled: boolean;
  contacts: (BillingContact & { quoteFollowupsEnabled: boolean; invoiceRemindersEnabled: boolean })[];
}
/**
 * Follow-up variables. The first six are the base set; the client's first name, the document's title, the company
 * phone and the date sent are added, plus the days since it was sent for quotes, and the days overdue and the sent
 * date for invoices. The account balance and the client hub link are not offered: the first has its own definition
 * and the second would hand out portal access.
 */
export const sharedTokens = [
  'company_name',
  'client_name',
  'document_number',
  'document_total',
  'balance',
  'due_date',
  'client_first_name',
  'document_title',
  'company_phone',
  'current_date',
] as const;
export const quoteTokens = [...sharedTokens, 'days_since_sent'] as const;
export const invoiceTokens = [...sharedTokens, 'days_overdue', 'sent_date'] as const;
export const templateTokens = [...sharedTokens, 'days_since_sent', 'days_overdue', 'sent_date'] as const;
export type TemplateToken = (typeof templateTokens)[number];
const tokensOf = (kind: ReminderKind): readonly string[] => (kind === 'QUOTE' ? quoteTokens : invoiceTokens);
const template = (max: number, kind: ReminderKind) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .superRefine((value, ctx) => {
      const remainder = value.replace(/\{\{([a-z_]+)\}\}/g, (_, token: string) => {
        if (!tokensOf(kind).includes(token))
          ctx.addIssue({
            code: 'custom',
            message: templateTokens.includes(token as TemplateToken)
              ? `${token} is not available for ${kind === 'QUOTE' ? 'quote follow-ups' : 'invoice reminders'}`
              : `Unknown template token: ${token}`,
          });
        return '';
      });
      if (/[{}]/.test(remainder)) ctx.addIssue({ code: 'custom', message: 'Malformed template token' });
    });
const ruleFor = (kind: ReminderKind) =>
  z
    .object({
      slot: z.union([z.literal(1), z.literal(2)]),
      enabled: z.boolean(),
      daysAfter: z.number().int().min(0).max(90),
      subject: template(200, kind).refine((text) => !/[\r\n]/.test(text), 'Subject cannot contain newlines'),
      body: template(5000, kind),
    })
    .strict();
const rule = ruleFor('QUOTE');
const invoiceRule = ruleFor('INVOICE').extend({ localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) });
const slots = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(item)
    .length(2)
    .superRefine((items, ctx) => {
      const rules = items as { slot: number; enabled: boolean; daysAfter: number }[];
      if (new Set(rules.map((value) => value.slot)).size !== 2)
        ctx.addIssue({ code: 'custom', message: 'Provide distinct slots 1 and 2' });
      const enabled = rules.filter((value) => value.enabled);
      if (new Set(enabled.map((value) => value.daysAfter)).size !== enabled.length)
        ctx.addIssue({ code: 'custom', message: 'Enabled rules need different day offsets' });
    });
export const reminderRulesInput = z.object({ quoteRules: slots(rule), invoiceRules: slots(invoiceRule) }).strict();
export type QuoteRule = z.infer<typeof rule>;
export type InvoiceRule = z.infer<typeof invoiceRule>;
export type ReminderRules = { quoteRules: QuoteRule[]; invoiceRules: InvoiceRule[] };
export const defaultReminderRules = (): ReminderRules => ({
  quoteRules: [2, 5].map((daysAfter, index) => ({
    slot: (index + 1) as 1 | 2,
    enabled: false,
    daysAfter,
    subject: 'Follow-up for quote #{{document_number}}',
    body: 'Hello {{client_name}},\nWe are following up on quote #{{document_number}} for {{document_total}} from {{company_name}}. Please contact us with any questions.',
  })),
  invoiceRules: [0, 3].map((daysAfter, index) => ({
    slot: (index + 1) as 1 | 2,
    enabled: false,
    daysAfter,
    localTime: '08:00',
    subject: 'Reminder for invoice #{{document_number}}',
    body: 'Hello {{client_name}},\nInvoice #{{document_number}} from {{company_name}} was due {{due_date}}. The outstanding balance is {{balance}}. Please contact us for payment instructions.',
  })),
});
export const recipientSnapshotInput = z
  .array(
    z
      .object({
        source: z.enum(['PRIMARY', 'CONTACT']),
        contactId: z.string().optional(),
        name: z.string(),
        email: z.string().email().max(320),
      })
      .strict(),
  )
  .max(100);

export function eligibleReminderRecipients(
  original: Recipient[],
  client: ReminderClient,
  kind: ReminderKind,
  scope?: string | null | PropertyScope,
): Recipient[] {
  const key = kind === 'QUOTE' ? 'quoteFollowupsEnabled' : 'invoiceRemindersEnabled';
  const seen = new Set<string>();
  return original.filter((recipient) => {
    const contact =
      recipient.source === 'CONTACT' ? client.contacts.find((value) => value.id === recipient.contactId) : undefined;
    const currentEmail = recipient.source === 'PRIMARY' ? client.email : contact?.email;
    const identity = currentEmail?.trim().toLowerCase() === recipient.email.toLowerCase();
    const allowed =
      recipient.source === 'PRIMARY'
        ? client[key]
        : contact?.[key] && contact.active && contact.isBillingContact && contactCoversProperties(contact, scope);
    const normalized = recipient.email.toLowerCase();
    if (!identity || !allowed || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}
/** Whole days from one local date to a later one (0 when it is not later). */
export function daysSince(from: string, to: string) {
  const utc = (value: string) =>
    Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
  return Math.max(0, Math.round((utc(to) - utc(from)) / 86_400_000));
}
export function renderReminder(
  input: { subject: string; body: string },
  values: Record<TemplateToken, string>,
  kind: ReminderKind,
) {
  const parsed = z
    .object({ subject: template(200, kind).refine((value) => !/[\r\n]/.test(value)), body: template(5000, kind) })
    .strict()
    .parse(input);
  const substitute = (text: string) => text.replace(/\{\{([a-z_]+)\}\}/g, (_, token: TemplateToken) => values[token]);
  const subject = substitute(parsed.subject).replace(/[\r\n]/g, ' '),
    body = substitute(parsed.body);
  if (subject.length > 1000 || body.length > 20000) throw new Error('Rendered reminder exceeds supported length');
  return { subject, body };
}
function localWall(instant: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (name: string) => Number(parts.find((part) => part.type === name)!.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
}
export function resolveReminderLocalTime(date: string, clock: string, timeZone: string): Date {
  const desired = Date.parse(`${date}T${clock}:00.000Z`);
  if (!Number.isFinite(desired) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock))
    throw new Error('Invalid reminder clock');
  const offsets = new Set<number>();
  for (let hour = -36; hour <= 36; hour += 3) {
    const sample = desired + hour * 3600000;
    offsets.add(localWall(new Date(sample), timeZone) - sample);
  }
  // Scan local minutes only when a clock gap occurs (including skipped dates).
  for (let minute = 0; minute <= 48 * 60; minute++) {
    const wanted = desired + minute * 60000;
    const matches = [...offsets]
      .map((offset) => wanted - offset)
      .filter((instant) => localWall(new Date(instant), timeZone) === wanted);
    if (matches.length) return new Date(Math.min(...matches));
  }
  throw new Error('Unable to resolve reminder calendar time');
}
export function dueForRule(input: {
  kind: ReminderKind;
  anchorAt: Date;
  dueAt: Date | null;
  timeZone: string;
  rule: QuoteRule | InvoiceRule;
}): { dueAt: Date; dueLocal: string } | null {
  if (input.kind === 'INVOICE' && !input.dueAt) return null;
  const base = input.kind === 'QUOTE' ? input.anchorAt : input.dueAt!;
  const day = addDays(localDate(base, input.timeZone), input.rule.daysAfter);
  const clock =
    input.kind === 'INVOICE' && 'localTime' in input.rule
      ? input.rule.localTime
      : new Date(localWall(base, input.timeZone)).toISOString().slice(11, 16);
  const dueAt = resolveReminderLocalTime(day, clock, input.timeZone);
  const actualWall = new Date(localWall(dueAt, input.timeZone)).toISOString();
  return { dueAt, dueLocal: `${actualWall.slice(0, 10)} ${actualWall.slice(11, 16)}` };
}
export function newestDueOccurrence(items: { id: string; slot: number; dueAt: Date }[], now: Date) {
  const due = items
    .filter((item) => item.dueAt <= now)
    .sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime() || b.slot - a.slot || a.id.localeCompare(b.id));
  return { selectedId: due[0]?.id ?? null, skippedIds: due.slice(1).map((item) => item.id) };
}
