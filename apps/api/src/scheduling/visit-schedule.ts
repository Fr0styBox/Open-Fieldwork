import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { date } from '../common/validation';
import { addDays, localDate, localMidnight, validLocalDate } from '../time/time-policy';

// Visits: a timed visit has a start and end; an anytime visit has a date but no time
// (stored as that local day, midnight to midnight); an unscheduled visit is a placeholder with neither, scheduled later.
export const visitSchedules = ['TIMED', 'ANYTIME', 'UNSCHEDULED'] as const;
export type VisitSchedule = (typeof visitSchedules)[number];
export type ScheduleInput = { schedule?: VisitSchedule; startAt?: string; endAt?: string; date?: string };
export type VisitTimes = { startAt: Date | null; endAt: Date | null; anytime: boolean };

export const visitScheduleFields = {
  schedule: z.enum(visitSchedules).optional(),
  startAt: date.optional(),
  endAt: date.optional(),
  date: z.string().refine(validLocalDate, 'Use a calendar date such as 2026-10-20').optional(),
};
/** One flow creates up to 20 visits, on consecutive or chosen dates. */
export const MAX_VISITS_PER_REQUEST = 20;

/** The kind of a stored visit. */
export function visitSchedule(visit: { startAt: Date | null; anytime: boolean }): VisitSchedule {
  return visit.startAt === null ? 'UNSCHEDULED' : visit.anytime ? 'ANYTIME' : 'TIMED';
}

/**
 * Stored times for requested schedule fields. Without `schedule`, a date means anytime and a start and end mean
 * timed. An anytime visit spans its local day in the company time zone.
 */
export function resolveVisitTimes(input: ScheduleInput, timeZone: string): VisitTimes {
  const kind = input.schedule ?? (input.date !== undefined ? 'ANYTIME' : 'TIMED');
  if (kind === 'TIMED') {
    if (!input.startAt || !input.endAt) throw new BadRequestException('A timed visit needs a start and an end');
    if (input.date !== undefined) throw new BadRequestException('A timed visit uses a start and end instead of a date');
    return { startAt: new Date(input.startAt), endAt: new Date(input.endAt), anytime: false };
  }
  if (input.startAt !== undefined || input.endAt !== undefined)
    throw new BadRequestException(
      kind === 'ANYTIME'
        ? 'An anytime visit has a date but no start or end time'
        : 'An unscheduled visit has no date or time',
    );
  if (kind === 'ANYTIME') {
    if (!input.date) throw new BadRequestException('An anytime visit needs a date');
    return {
      startAt: localMidnight(input.date, timeZone),
      endAt: localMidnight(addDays(input.date, 1), timeZone),
      anytime: true,
    };
  }
  if (input.date !== undefined) throw new BadRequestException('An unscheduled visit has no date or time');
  return { startAt: null, endAt: null, anytime: false };
}

/** Whether a visit edit changes its schedule. */
export const touchesSchedule = (input: ScheduleInput) =>
  input.schedule !== undefined || input.startAt !== undefined || input.endAt !== undefined || input.date !== undefined;

/**
 * New times for an edit. A timed visit may change only its start or only its end; any other change names the whole
 * schedule (a date for anytime, both times for timed, or `schedule: "UNSCHEDULED"`).
 */
export function editedVisitTimes(current: VisitTimes, input: ScheduleInput, timeZone: string): VisitTimes {
  if (!touchesSchedule(input)) return current;
  const timedEdit = (input.schedule ?? 'TIMED') === 'TIMED' && input.date === undefined;
  if (timedEdit && current.startAt && current.endAt && !current.anytime)
    return resolveVisitTimes(
      {
        schedule: 'TIMED',
        startAt: input.startAt ?? current.startAt.toISOString(),
        endAt: input.endAt ?? current.endAt.toISOString(),
      },
      timeZone,
    );
  return resolveVisitTimes(input, timeZone);
}

/** Visits with a date (timed or anytime). Unscheduled visits are never started, completed, reminded or billed. */
export const dated = <T extends { startAt: Date | null; endAt: Date | null }>(
  visit: T,
): visit is T & { startAt: Date; endAt: Date } => visit.startAt !== null && visit.endAt !== null;

/** Upcoming: a timed visit until it starts; an anytime visit until its day ends. */
export function upcoming(visit: { startAt: Date | null; endAt: Date | null; anytime: boolean }, now: Date) {
  if (!visit.startAt || !visit.endAt) return false;
  return (visit.anytime ? visit.endAt : visit.startAt).getTime() > now.getTime();
}

/** Readable schedule for audit history: an ISO pair, the local date of an anytime visit, or null when unscheduled. */
export function scheduleSnapshot(times: VisitTimes, timeZone: string) {
  if (!times.startAt || !times.endAt) return null;
  return times.anytime
    ? { anytime: localDate(times.startAt, timeZone) }
    : { startAt: times.startAt.toISOString(), endAt: times.endAt.toISOString() };
}

export const sameTimes = (a: VisitTimes, b: VisitTimes) =>
  a.anytime === b.anytime &&
  (a.startAt?.getTime() ?? null) === (b.startAt?.getTime() ?? null) &&
  (a.endAt?.getTime() ?? null) === (b.endAt?.getTime() ?? null);

/** Like `dated` for selections that only read the start. */
export const hasDate = <T extends { startAt: Date | null }>(visit: T): visit is T & { startAt: Date } =>
  visit.startAt !== null;

/** Minutes after local midnight (with seconds) of an instant in a time zone. */
export function localClock(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)!.value);
  return (get('hour') * 60 + get('minute')) * 60000 + get('second') * 1000 + instant.getUTCMilliseconds();
}
/** The instant a local date shows this local clock time; a time skipped by a daylight-saving change lands just after it. */
export function localInstant(date: string, clock: number, timeZone: string): Date {
  const guess = new Date(localMidnight(date, timeZone).getTime() + clock);
  const day = localDate(guess, timeZone);
  const drift = clock - localClock(guess, timeZone) + (day === date ? 0 : day < date ? 86400000 : -86400000);
  if (!drift) return guess;
  // Keep the correction only when it reaches that clock time on that date (a skipped time has none).
  const corrected = new Date(guess.getTime() + drift);
  return localDate(corrected, timeZone) === date && localClock(corrected, timeZone) === clock ? corrected : guess;
}
/**
 * A visit moved to another local date keeps its local start time and its length; an anytime visit stays
 * the whole of its new day.
 */
export function movedTimes(times: VisitTimes, date: string, timeZone: string): VisitTimes {
  if (!times.startAt || !times.endAt) throw new BadRequestException('Schedule this visit before moving it');
  if (times.anytime)
    return { startAt: localMidnight(date, timeZone), endAt: localMidnight(addDays(date, 1), timeZone), anytime: true };
  const startAt = localInstant(date, localClock(times.startAt, timeZone), timeZone);
  return {
    startAt,
    endAt: new Date(startAt.getTime() + (times.endAt.getTime() - times.startAt.getTime())),
    anytime: false,
  };
}
