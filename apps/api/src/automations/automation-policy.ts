import { z } from 'zod';
import { localInstant } from '../scheduling/visit-schedule';
import { addDays, localDate } from '../time/time-policy';

/** Rules of a trigger, up to six conditions and one action. Contract: docs/features/automations.md. */
export const MAX_CONDITIONS = 6;
export const MAX_DAYS = 90;
export const MORNING_HOUR = 8;
export const EVENING_HOUR = 19;
export const quoteStatuses = ['AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'] as const;
export const invoiceStatuses = ['DUE', 'PAID'] as const;

const statusCondition = z
  .object({ type: z.literal('STATUS'), op: z.enum(['IS', 'IS_NOT']), value: z.string().min(1).max(40) })
  .strict();
const tagCondition = z
  .object({ type: z.literal('CLIENT_TAG'), op: z.enum(['INCLUDES', 'EXCLUDES']), tagId: z.string().min(1).max(100) })
  .strict();
const lineCondition = z
  .object({ type: z.literal('LINE_ITEM'), op: z.enum(['INCLUDES', 'EXCLUDES']), productId: z.string().min(1).max(100) })
  .strict();
export const conditionInput = z.discriminatedUnion('type', [statusCondition, tagCondition, lineCondition]);
const text = (max: number) => z.string().trim().min(1).max(max);
export const actionInput = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('NOTIFY'),
      subject: text(200).refine((value) => !/[\r\n]/.test(value), 'Keep the subject on one line'),
      message: text(5000),
    })
    .strict(),
  z.object({ type: z.literal('ADD_TAG'), tagId: z.string().min(1).max(100) }).strict(),
  z.object({ type: z.literal('ARCHIVE_QUOTE') }).strict(),
]);
export const ruleInput = z
  .object({
    title: text(120),
    entity: z.enum(['QUOTE', 'INVOICE']),
    event: z.enum(['SENT', 'APPROVED', 'DUE', 'PAID']),
    timing: z.enum(['DAYS_AFTER', 'MORNING', 'EVENING']),
    days: z.number().int().min(1).max(MAX_DAYS).nullable().optional(),
    conditions: z.array(conditionInput).max(MAX_CONDITIONS),
    action: actionInput,
  })
  .strict()
  .superRefine((rule, context) => {
    const issue = (message: string, path: string) =>
      context.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
    if (rule.entity === 'QUOTE' && !['SENT', 'APPROVED'].includes(rule.event))
      issue('Quote rules run when quotes are sent or approved', 'event');
    if (rule.entity === 'INVOICE' && !['DUE', 'PAID'].includes(rule.event))
      issue('Invoice rules run when invoices are due or paid', 'event');
    if (rule.timing === 'DAYS_AFTER' && !rule.days) issue(`Choose 1–${MAX_DAYS} days`, 'days');
    if (rule.timing !== 'DAYS_AFTER' && rule.days) issue("Days apply only to 'days after'", 'days');
    const statuses: readonly string[] = rule.entity === 'QUOTE' ? quoteStatuses : invoiceStatuses;
    rule.conditions.forEach((condition, index) => {
      if (condition.type === 'STATUS' && !statuses.includes(condition.value))
        issue(
          `Status ${condition.value} does not apply to ${rule.entity === 'QUOTE' ? 'quotes' : 'invoices'}`,
          `conditions.${index}`,
        );
    });
    if (rule.action.type === 'ARCHIVE_QUOTE' && rule.entity !== 'QUOTE') issue('Only quotes can be archived', 'action');
  });
export type RuleInput = z.infer<typeof ruleInput>;
export type Condition = z.infer<typeof conditionInput>;

/**
 * When a rule fires for an event. Days after: 08:00 company time on the date that many days after the event's local
 * date. Morning or evening: the first 08:00 or 19:00 at or after the event (so a quote sent at 21:00 is followed up
 * the next evening). A due date is a company-local date; it counts from its own morning.
 */
export function triggerAt(event: Date, timing: RuleInput['timing'], days: number | null | undefined, timeZone: string) {
  // The wall-clock hour on that local date, also across daylight-saving changes.
  const at = (date: string, hour: number) => localInstant(date, hour * 3_600_000, timeZone);
  const day = localDate(event, timeZone);
  if (timing === 'DAYS_AFTER') return at(addDays(day, days ?? 0), MORNING_HOUR);
  const hour = timing === 'MORNING' ? MORNING_HOUR : EVENING_HOUR;
  const same = at(day, hour);
  return same >= event ? same : at(addDays(day, 1), hour);
}

/** Invoice "Due" is issued or partly paid; "Paid" is paid. */
export const invoiceStatusOf = (status: string) =>
  status === 'PAID' ? 'PAID' : status === 'ISSUED' || status === 'PARTIALLY_PAID' ? 'DUE' : status;

export type Facts = { status: string; tagIds: Set<string>; lineNames: Set<string> };
/** Whether every condition holds; line items match a product by name, ignoring case (line items keep names, not products). */
export function conditionsHold(conditions: (Condition & { productName?: string })[], facts: Facts) {
  return conditions.every((condition) => {
    if (condition.type === 'STATUS') return (facts.status === condition.value) === (condition.op === 'IS');
    if (condition.type === 'CLIENT_TAG') return facts.tagIds.has(condition.tagId) === (condition.op === 'INCLUDES');
    const has = !!condition.productName && facts.lineNames.has(condition.productName.trim().toLowerCase());
    return has === (condition.op === 'INCLUDES');
  });
}

/** "3 days after quotes are sent", "The morning invoices are due". */
export function triggerLabel(rule: Pick<RuleInput, 'entity' | 'event' | 'timing' | 'days'>) {
  const noun = rule.entity === 'QUOTE' ? 'quotes' : 'invoices';
  const verb = { SENT: 'are sent', APPROVED: 'are approved', DUE: 'are due', PAID: 'are paid' }[rule.event];
  if (rule.timing === 'DAYS_AFTER') return `${rule.days} ${rule.days === 1 ? 'day' : 'days'} after ${noun} ${verb}`;
  return `The ${rule.timing === 'MORNING' ? 'morning' : 'evening'} ${noun} ${verb}`;
}
