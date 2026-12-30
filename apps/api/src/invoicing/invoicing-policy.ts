import { z } from 'zod';
import { addDays, localMidnight, validLocalDate } from '../time/time-policy';

export const businessDate = z.string().refine(validLocalDate, 'Expected a real YYYY-MM-DD date from1900–2200');
const unique = (values: readonly unknown[]) =>
  new Set(values.map((value) => JSON.stringify(value))).size === values.length;
export const customInput = z
  .object({
    unit: z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']),
    interval: z.number().int().min(1).max(365),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    monthDays: z
      .array(z.union([z.number().int().min(1).max(31), z.literal('LAST')]))
      .min(1)
      .max(32)
      .optional(),
    ordinalWeekdays: z
      .array(z.object({ ordinal: z.number().int().min(1).max(4), weekday: z.number().int().min(0).max(6) }).strict())
      .min(1)
      .max(28)
      .optional(),
    months: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (value.interval > { DAY: 365, WEEK: 52, MONTH: 60, YEAR: 5 }[value.unit])
      error('Interval exceeds supported unit limit');
    for (const values of [value.weekdays, value.monthDays, value.ordinalWeekdays, value.months])
      if (values && !unique(values)) error('Duplicate custom selector');
    if (value.unit === 'DAY' && (value.weekdays || value.monthDays || value.ordinalWeekdays || value.months))
      error('DAY accepts interval only');
    if (value.unit === 'WEEK' && (!value.weekdays || value.monthDays || value.ordinalWeekdays || value.months))
      error('WEEK requires weekdays only');
    if (
      ['MONTH', 'YEAR'].includes(value.unit) &&
      (value.weekdays ||
        !!value.monthDays === !!value.ordinalWeekdays ||
        (value.unit === 'YEAR' ? !value.months : !!value.months))
    )
      error('MONTH/YEAR require exactly one monthly selector; YEAR also requires months');
  });
export type Custom = z.infer<typeof customInput>;
export const planInput = z
  .object({
    version: z.number().int().min(0),
    mode: z.enum(['NONE', 'AFTER_VISIT', 'ON_CLOSE', 'MONTH_END', 'CUSTOM']),
    startDate: businessDate.optional(),
    endDate: businessDate.optional(),
    custom: customInput.optional(),
    includePast: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const calendar = ['MONTH_END', 'CUSTOM'].includes(value.mode);
    // A calendar plan may have no end date; it then keeps a year of reminders ahead.
    if (
      calendar
        ? !value.startDate
        : !!value.endDate || !!value.custom || (!!value.startDate && value.mode !== 'ON_CLOSE')
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Calendar modes require a start date (the end date is optional); ON_CLOSE alone permits an optional startDate',
      });
    if ((value.mode === 'CUSTOM') !== !!value.custom)
      ctx.addIssue({ code: 'custom', message: 'CUSTOM requires custom settings only' });
  });
export type PlanInput = z.infer<typeof planInput>;
export type CalendarWindow = {
  dueDate: string;
  coverageStartDate: string;
  coverageEndDate: string;
  periodStart: Date;
  periodEnd: Date;
  past: boolean;
};
export function coverageWindow(start: string, end: string, timeZone: string) {
  if (!validLocalDate(start) || !validLocalDate(end) || start >= end)
    throw new Error('Coverage dates must form a positive exclusive interval');
  const periodStart = localMidnight(start, timeZone),
    periodEnd = localMidnight(end, timeZone);
  if (periodEnd <= periodStart || periodEnd.getTime() - periodStart.getTime() > 366 * 86400000)
    throw new Error(
      'Service coverage must be positive and at most 366 elapsed days; split this cadence into shorter periods',
    );
  return { coverageStartDate: start, coverageEndDate: end, periodStart, periodEnd };
}
export function monthEnd(value: string) {
  const d = new Date(`${value}T00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}
/** How far ahead a plan with no end date keeps reminders: a year after today (or after its start, when later). */
export const OPEN_ENDED_HORIZON_DAYS = 365;
export const openEndedThrough = (startDate: string, today: string) =>
  addDays(startDate > today ? startDate : today, OPEN_ENDED_HORIZON_DAYS);
const fiveYearsAfter = (date: string) => {
  const anchor = new Date(`${date}T00:00Z`),
    finalYear = anchor.getUTCFullYear() + 5;
  const finalDay = Math.min(
    anchor.getUTCDate(),
    new Date(Date.UTC(finalYear, anchor.getUTCMonth() + 1, 0)).getUTCDate(),
  );
  return new Date(Date.UTC(finalYear, anchor.getUTCMonth(), finalDay));
};
/**
 * The reminder dates of a calendar rule within [startDate, endDate]. Rules keep their rhythm from startDate; `from`
 * (a plan with no end date being extended) only skips the dates before it, and the five-year and 366-date limits
 * then count from `from`, since such a plan runs for longer in steps.
 */
export function generateInvoicingDates(
  input: Pick<PlanInput, 'mode' | 'startDate' | 'endDate' | 'custom'>,
  from?: string,
): string[] {
  if (!['MONTH_END', 'CUSTOM'].includes(input.mode)) return [];
  const start = input.startDate!,
    end = input.endDate!;
  if (!validLocalDate(start) || !validLocalDate(end) || start > end || (from !== undefined && !validLocalDate(from)))
    throw new Error('Invalid inclusive calendar range');
  const scan = from && from > start ? from : start;
  const anchor = new Date(`${start}T00:00Z`),
    until = new Date(`${end}T00:00Z`);
  if (until > fiveYearsAfter(scan)) throw new Error('Invoicing schedule exceeds five calendar years');
  const dates: string[] = [],
    rule = input.custom;
  const anchorWeek = anchor.getTime() - anchor.getUTCDay() * 86400000;
  for (let instant = new Date(`${scan}T00:00Z`).getTime(); instant <= until.getTime(); instant += 86400000) {
    const d = new Date(instant),
      label = d.toISOString().slice(0, 10),
      day = d.getUTCDate(),
      weekday = d.getUTCDay();
    let match = input.mode === 'MONTH_END' && label === monthEnd(label);
    if (rule) {
      const days = Math.round((instant - anchor.getTime()) / 86400000),
        months = (d.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + d.getUTCMonth() - anchor.getUTCMonth();
      const monthly =
        !!rule.monthDays?.some((value) => (value === 'LAST' ? label === monthEnd(label) : value === day)) ||
        !!rule.ordinalWeekdays?.some(
          (value) => value.weekday === weekday && value.ordinal === Math.floor((day - 1) / 7) + 1,
        );
      match =
        rule.unit === 'DAY'
          ? days % rule.interval === 0
          : rule.unit === 'WEEK'
            ? Math.floor((instant - anchorWeek) / (7 * 86400000)) % rule.interval === 0 &&
              rule.weekdays!.includes(weekday)
            : rule.unit === 'MONTH'
              ? months % rule.interval === 0 && monthly
              : (d.getUTCFullYear() - anchor.getUTCFullYear()) % rule.interval === 0 &&
                rule.months!.includes(d.getUTCMonth() + 1) &&
                monthly;
    }
    if (match) dates.push(label);
    if (dates.length > 366) throw new Error('Invoicing schedule exceeds 366 occurrences');
  }
  if (!dates.length && from === undefined) throw new Error('No reminder dates match this finite range');
  return dates;
}
/** `extending`: scan from afterDate, and an empty result is not an error (nothing is due yet). */
export function generateInvoicingWindows(
  input: Pick<PlanInput, 'mode' | 'startDate' | 'endDate' | 'custom'>,
  timeZone: string,
  today: string,
  afterDate?: string,
  extending = false,
): CalendarWindow[] {
  let start = input.startDate!;
  if (afterDate && afterDate > start) start = afterDate;
  const windows: CalendarWindow[] = [];
  for (const dueDate of generateInvoicingDates(input, extending ? start : undefined)) {
    const end = addDays(dueDate, 1);
    if (end <= start) continue;
    windows.push({ dueDate, ...coverageWindow(start, end, timeZone), past: dueDate < today });
    start = end;
  }
  return windows;
}
