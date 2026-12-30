import { z } from 'zod';
import {
  businessHoursInput,
  weekdays,
  type BusinessHours,
  type DayHours,
  type Weekday,
} from '../operations/company-settings';
import { localClock, localInstant } from '../scheduling/visit-schedule';
import { addDays, localDate, localMidnight, validLocalDate } from '../time/time-policy';

/**
 * Assessment and job booking forms, the times they offer, who a booking goes to, and the postal-code service area.
 * Contract: docs/features/online-booking.md.
 */
export const BOOKING_INTERVALS = [30, 60, 120, 180, 240] as const;
export const BOOKING_BUFFERS = [0, 30, 60] as const;
/** Times are offered this many days ahead at most, and one availability request covers at most a fortnight. */
export const BOOKING_HORIZON_DAYS = 60;
export const AVAILABILITY_DAYS = 14;
export const MAX_SERVICE_AREA_CODES = 500;
/** Up to 100 bookable services per form; an appointment lasts at most 12 hours. */
export const MAX_FORM_SERVICES = 100;
export const MAX_BOOKING_MINUTES = 720;

const oneOf = (values: readonly number[], message: string) =>
  z
    .number()
    .int()
    .refine((value) => values.includes(value), message);
const duration = z
  .number()
  .int()
  .min(15, 'At least 15 minutes')
  .max(MAX_BOOKING_MINUTES, 'At most 12 hours')
  .refine((value) => value % 15 === 0, 'Use whole quarter hours');
const common = {
  interval: oneOf(BOOKING_INTERVALS, 'Offer times every 30 minutes or every 1, 2, 3 or 4 hours'),
  earliestDays: z.number().int().min(0).max(30, 'At most 30 business days away'),
  buffer: oneOf(BOOKING_BUFFERS, 'Leave 0, 30 or 60 minutes between appointments'),
  memberIds: z
    .array(z.string().min(1).max(100))
    .min(1, 'Choose at least one team member who can be booked')
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Each team member once'),
};
/**
 * A bookable service is a copy of a catalog item (or typed in) with its own duration and price; clients may choose a
 * quantity within its range when allowed, otherwise the quantity is 1.
 */
export const serviceInput = z
  .object({
    productId: z
      .string()
      .min(1)
      .max(100)
      .nullable()
      .optional()
      .transform((value) => value ?? null),
    name: z.string().trim().min(1, 'Name the service').max(200),
    description: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional()
      .transform((value) => value || null),
    minutes: duration,
    unitPriceCents: z.number().int().min(0, 'Prices cannot be negative').max(100000000),
    unitCostCents: z.number().int().min(0).max(100000000).optional().default(0),
    taxable: z.boolean().optional().default(true),
    allowQuantity: z.boolean().optional().default(false),
    minQuantity: z.number().int().min(1).max(99).optional().default(1),
    maxQuantity: z.number().int().min(1).max(99).optional().default(1),
  })
  .strict()
  .transform((value, context) => {
    if (!value.allowQuantity) return { ...value, minQuantity: 1, maxQuantity: 1 };
    if (value.maxQuantity < value.minQuantity)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxQuantity'],
        message: 'The most a client can book must be at least the fewest',
      });
    return value;
  });
export type ServiceInput = z.output<typeof serviceInput>;
export const bookingInput = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('ASSESSMENT'), minutes: duration, approval: z.boolean(), ...common }).strict(),
    // Approval applies to assessment booking forms only, so a job booking is confirmed at once.
    z
      .object({
        kind: z.literal('JOB'),
        services: z
          .array(serviceInput)
          .min(1, 'Add at least one bookable service')
          .max(MAX_FORM_SERVICES, `At most ${MAX_FORM_SERVICES} services`),
        ...common,
      })
      .strict(),
  ])
  .superRefine((value, context) => {
    if (value.kind !== 'JOB') return;
    const linked = value.services.map((service) => service.productId).filter(Boolean);
    if (new Set(linked).size !== linked.length)
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['services'], message: 'Add each catalog item once' });
  });
export type BookingInput = z.infer<typeof bookingInput>;
export type BookingRules = { minutes: number; interval: number; earliestDays: number; buffer: number };

/** The services a client picked, checked against the form; null with the problem when they do not fit. */
export type FormService = {
  id: string;
  name: string;
  minutes: number;
  unitPriceCents: number;
  unitCostCents: number;
  taxable: boolean;
  allowQuantity: boolean;
  minQuantity: number;
  maxQuantity: number;
};
export const serviceChoice = z
  .array(z.object({ id: z.string().min(1).max(100), quantity: z.number().int().min(1).max(99) }).strict())
  .max(MAX_FORM_SERVICES);
export function pickedServices(
  services: FormService[],
  picks: z.infer<typeof serviceChoice>,
): { problem: string } | { minutes: number; lines: (FormService & { quantity: number })[] } {
  if (!picks.length) return { problem: 'Choose at least one service' };
  if (new Set(picks.map((pick) => pick.id)).size !== picks.length) return { problem: 'Choose each service once' };
  const lines: (FormService & { quantity: number })[] = [];
  for (const pick of picks) {
    const service = services.find((row) => row.id === pick.id);
    if (!service) return { problem: 'That service is no longer offered' };
    if (pick.quantity < service.minQuantity || pick.quantity > service.maxQuantity)
      return {
        problem:
          service.minQuantity === service.maxQuantity
            ? `${service.name} is booked one at a time`
            : `Book ${service.minQuantity}–${service.maxQuantity} of ${service.name}`,
      };
    lines.push({ ...service, quantity: pick.quantity });
  }
  // The form's order, so the job's lines read like the form.
  lines.sort(
    (a, b) =>
      services.indexOf(services.find((row) => row.id === a.id)!) -
      services.indexOf(services.find((row) => row.id === b.id)!),
  );
  const minutes = lines.reduce((sum, line) => sum + line.minutes * line.quantity, 0);
  if (minutes > MAX_BOOKING_MINUTES) return { problem: 'Choose services that take 12 hours or less in total' };
  return { minutes, lines };
}
/** The job a booking creates is titled with its services: "Lawn mowing, Hedge trim" or "Lawn mowing and 3 more". */
export function bookedJobTitle(names: string[]) {
  const title = names.length <= 2 ? names.join(', ') : `${names[0]} and ${names.length - 1} more`;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

/** A member's own booking hours use the business-hours shape; null follows the business hours. */
export const memberHoursInput = z.object({ hours: businessHoursInput.nullable() }).strict();

/** Postal codes are compared upper case without spaces; `411*` covers every code that starts with 411. */
export const normalizePostalCode = (value: string) => value.toUpperCase().replace(/\s+/g, '');
const areaCode = /^[A-Z0-9-]{2,12}\*?$/;
export const serviceAreaInput = z
  .object({
    codes: z.array(z.string().max(40)).max(MAX_SERVICE_AREA_CODES, `At most ${MAX_SERVICE_AREA_CODES} postal codes`),
  })
  .strict()
  .transform(({ codes }, context) => {
    const normal = [...new Set(codes.map(normalizePostalCode).filter(Boolean))];
    const bad = normal.filter((code) => !areaCode.test(code));
    if (bad.length)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: `Use 2–12 letters, digits or dashes, optionally ending in * for every code starting with them: ${bad.slice(0, 5).join(', ')}`,
      });
    return normal.sort();
  });
export function inServiceArea(codes: string[], postalCode: string) {
  const code = normalizePostalCode(postalCode);
  return (
    code !== '' && codes.some((entry) => (entry.endsWith('*') ? code.startsWith(entry.slice(0, -1)) : code === entry))
  );
}

/** A member's stored booking hours: null follows the business hours; a week of closed days is never bookable. */
export function readMemberHours(value: unknown): BusinessHours | null {
  if (value === null || value === undefined) return null;
  const parsed = businessHoursInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export const weekdayOf = (date: string): Weekday => weekdays[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];
const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
export const clockOf = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
/** Business hours that open at least one day; otherwise nobody can be booked. */
export function readHours(value: unknown): BusinessHours | null {
  const parsed = businessHoursInput.safeParse(value);
  return parsed.success && weekdays.some((day) => parsed.data[day]) ? parsed.data : null;
}

/**
 * The first day a client may pick: today when `earliestDays` is 0, otherwise that many open business days after today
 *.
 */
export function earliestDate(today: string, earliestDays: number, hours: BusinessHours) {
  if (earliestDays === 0) return today;
  let date = today;
  for (let open = 0, step = 0; step < 400; step++) {
    date = addDays(date, 1);
    if (hours[weekdayOf(date)] && ++open === earliestDays) return date;
  }
  return null;
}
export const lastBookableDate = (today: string) => addDays(today, BOOKING_HORIZON_DAYS);

export type BookableMember = { id: string; name: string; hours: BusinessHours | null };
export type BusyTime = { userId: string; startAt: Date; endAt: Date };
export type Slot = { time: string; startAt: Date; endAt: Date; userIds: string[] };
export type DayContext = {
  timeZone: string;
  hours: BusinessHours;
  members: BookableMember[];
  busy: BusyTime[];
  rules: BookingRules;
  now: Date;
  earliest: string;
  last: string;
};

/**
 * The times one local date offers. They start when the business opens and repeat every interval while the whole
 * duration fits the business hours. A time is offered when a bookable member works then (their own hours, or the
 * business hours) and has no timed visit or assessment within the buffer of it. Today's times must still be ahead;
 * times a daylight-saving change skips are left out.
 */
export function daySlots(date: string, context: DayContext): Slot[] {
  if (date < context.earliest || date > context.last) return [];
  const day = weekdayOf(date);
  const open: DayHours = context.hours[day];
  if (!open) return [];
  const { minutes, interval, buffer } = context.rules;
  const slots: Slot[] = [];
  for (let start = minutesOf(open.open); start + minutes <= minutesOf(open.close); start += interval) {
    const startAt = localInstant(date, start * 60_000, context.timeZone);
    if (localDate(startAt, context.timeZone) !== date || localClock(startAt, context.timeZone) !== start * 60_000)
      continue;
    if (startAt <= context.now) continue;
    const endAt = new Date(startAt.getTime() + minutes * 60_000);
    const userIds = context.members
      .filter((member) => {
        const own = member.hours ? member.hours[day] : open;
        if (!own || minutesOf(own.open) > start || start + minutes > minutesOf(own.close)) return false;
        return !context.busy.some(
          (busy) =>
            busy.userId === member.id &&
            busy.startAt.getTime() - buffer * 60_000 < endAt.getTime() &&
            busy.endAt.getTime() + buffer * 60_000 > startAt.getTime(),
        );
      })
      .map((member) => member.id);
    if (userIds.length) slots.push({ time: clockOf(start), startAt, endAt, userIds });
  }
  return slots;
}

/**
 * Who a booking goes to: the free member with the fewest booked minutes that local day, then by name. Random
 * assignment is not used; a fair, repeatable choice is easier to check.
 */
export function chooseMember(slot: Slot, date: string, context: Pick<DayContext, 'timeZone' | 'members' | 'busy'>) {
  const from = localMidnight(date, context.timeZone).getTime(),
    to = localMidnight(addDays(date, 1), context.timeZone).getTime();
  const booked = (userId: string) =>
    context.busy
      .filter((busy) => busy.userId === userId)
      .reduce(
        (sum, busy) => sum + Math.max(0, Math.min(busy.endAt.getTime(), to) - Math.max(busy.startAt.getTime(), from)),
        0,
      );
  const free = context.members.filter((member) => slot.userIds.includes(member.id));
  free.sort((a, b) => booked(a.id) - booked(b.id) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return free[0];
}

/** A booking the client picked: a local date and a clock time, and on a job booking form the services and quantities. */
export const bookingChoice = z
  .object({
    date: z.string().refine(validLocalDate, 'Choose a date'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time'),
    services: serviceChoice.optional(),
  })
  .strict();

/** The local days an availability request covers, clipped to the bookable window. */
export function availabilityDays(from: string, days: number, earliest: string, last: string) {
  const out: string[] = [];
  for (let index = 0; index < Math.min(days, AVAILABILITY_DAYS); index++) {
    const date = addDays(from, index);
    if (date >= earliest && date <= last) out.push(date);
  }
  return out;
}

/** "Thursday, 22 October 2026 at 09:30 (Asia/Kolkata)": how a booked time reads in messages and on the confirmation. */
export function bookingLabel(startAt: Date, timeZone: string) {
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(startAt);
  return `${day} at ${clockOf(localClock(startAt, timeZone) / 60_000)} (${timeZone})`;
}
