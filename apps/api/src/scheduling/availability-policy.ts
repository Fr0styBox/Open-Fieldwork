import type { BusinessHours } from '../operations/company-settings';
import { weekdayOf } from '../intake/booking-policy';
import { localDate } from '../time/time-policy';
import { localClock, localInstant } from './visit-schedule';

/**
 * Find a Time, team member availability and how drive time is calculated (see
 * docs/features/visit-scheduling.md): when a team member can take an appointment.
 * - Available: within their working hours, clear of their other timed work, and long enough for the appointment.
 * - Unavailable: outside their hours or overlapping other work.
 * - Unfeasible: free, but the drive from the appointment just before (or to the one just after) does not fit the gap.
 * Drive time is only between consecutive appointments, never from or to a base at the start or end of the day.
 * An appointment without a pin, or a drive the provider could not work out, leaves that leg unknown rather than refused.
 */
export type Booked = {
  id: string;
  kind: 'VISIT' | 'ASSESSMENT' | 'TASK' | 'EVENT';
  title: string;
  start: number;
  end: number;
  place: string | null;
};
export type MemberDay = { id: string; name: string; hours: { start: number; end: number } | null; booked: Booked[] };
/** Seconds of driving from a place to the target, and from the target to a place; null when unknown. */
export type Drives = { from: (place: string) => number | null; to: (place: string) => number | null };
export type Leg = { id: string; title: string; seconds: number | null; gapSeconds: number };
export type Fit =
  | { status: 'AVAILABLE'; previous: Leg | null; next: Leg | null }
  | {
      status: 'UNAVAILABLE';
      reason: 'NO_HOURS' | 'OUTSIDE_HOURS' | 'CONFLICT';
      conflict?: { id: string; title: string };
    }
  | { status: 'UNFEASIBLE'; reason: 'DRIVE_FROM' | 'DRIVE_TO'; previous: Leg | null; next: Leg | null };

export const FIND_STEPS = [15, 30, 60] as const;
export const MAX_FIND_MINUTES = 720;

/** A member's working hours on a local date as instants: their own hours, or the business hours; null when neither is open. */
export function workingHours(
  date: string,
  timeZone: string,
  own: BusinessHours | null,
  business: BusinessHours | null,
) {
  const day = (own ?? business)?.[weekdayOf(date)];
  if (!day) return null;
  const at = (clock: string) =>
    localInstant(date, (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))) * 60_000, timeZone).getTime();
  const start = at(day.open),
    end = at(day.close);
  return end > start ? { start, end } : null;
}

/** Whether this member can take the appointment from `start` to `end`, and the drives around it. */
export function fitFor(member: MemberDay, start: number, end: number, drives?: Drives | null): Fit {
  if (!member.hours) return { status: 'UNAVAILABLE', reason: 'NO_HOURS' };
  if (start < member.hours.start || end > member.hours.end) return { status: 'UNAVAILABLE', reason: 'OUTSIDE_HOURS' };
  const conflict = member.booked.find((row) => row.start < end && row.end > start);
  if (conflict)
    return { status: 'UNAVAILABLE', reason: 'CONFLICT', conflict: { id: conflict.id, title: conflict.title } };
  const before = member.booked
    .filter((row) => row.end <= start)
    .sort((a, b) => b.end - a.end || a.id.localeCompare(b.id))[0];
  const after = member.booked
    .filter((row) => row.start >= end)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))[0];
  const leg = (row: Booked | undefined, seconds: number | null, gap: number): Leg | null =>
    row ? { id: row.id, title: row.title, seconds, gapSeconds: Math.round(gap / 1000) } : null;
  const previous = leg(
    before,
    before?.place && drives ? drives.from(before.place) : null,
    before ? start - before.end : 0,
  );
  const next = leg(after, after?.place && drives ? drives.to(after.place) : null, after ? after.start - end : 0);
  if (previous && previous.seconds !== null && previous.seconds > previous.gapSeconds)
    return { status: 'UNFEASIBLE', reason: 'DRIVE_FROM', previous, next };
  if (next && next.seconds !== null && next.seconds > next.gapSeconds)
    return { status: 'UNFEASIBLE', reason: 'DRIVE_TO', previous, next };
  return { status: 'AVAILABLE', previous, next };
}

/** Start times on a local date: from the earliest working hour, every `step` minutes, in the company's time zone. */
export function startTimes(
  date: string,
  timeZone: string,
  members: MemberDay[],
  minutes: number,
  step: number,
  notBefore: number,
) {
  const open = members.flatMap((member) => (member.hours ? [member.hours] : []));
  if (!open.length) return [];
  const first = Math.min(...open.map((hours) => hours.start)),
    last = Math.max(...open.map((hours) => hours.end));
  const times: number[] = [];
  for (let at = first; at + minutes * 60_000 <= last; at += step * 60_000) {
    // Daylight saving can make local steps uneven; keep only times that are on the date and on the step.
    if (localDate(new Date(at), timeZone) !== date || (localClock(new Date(at), timeZone) / 60_000) % step !== 0)
      continue;
    if (at >= notBefore) times.push(at);
  }
  return times;
}

export type FoundSlot = {
  start: number;
  end: number;
  members: { id: string; driveSeconds: number | null; fit: Fit }[];
};
/**
 * The times at which the chosen people (all of them), or else anyone, can take the appointment, each with who is free
 * and their drive (to and from the neighbouring appointments). Sorted by time; the shortest drive is the best choice.
 */
export function findSlots(
  members: MemberDay[],
  times: number[],
  minutes: number,
  drives: Drives | null,
  required: string[],
) {
  const slots: FoundSlot[] = [];
  for (const start of times) {
    const end = start + minutes * 60_000;
    const fits = members.map((member) => ({ id: member.id, fit: fitFor(member, start, end, drives) }));
    const free = fits.filter((row) => row.fit.status === 'AVAILABLE');
    if (required.length ? !required.every((id) => free.some((row) => row.id === id)) : !free.length) continue;
    const shown = required.length ? free.filter((row) => required.includes(row.id)) : free;
    slots.push({
      start,
      end,
      members: shown.map((row) => ({ id: row.id, fit: row.fit, driveSeconds: driveTotal(row.fit) })),
    });
  }
  return slots;
}

/** Total known drive for a fit (from the previous appointment plus to the next); null when neither leg is known. */
export function driveTotal(fit: Fit) {
  if (fit.status === 'UNAVAILABLE') return null;
  const legs = [fit.previous?.seconds, fit.next?.seconds].filter((value): value is number => typeof value === 'number');
  return legs.length ? legs.reduce((sum, value) => sum + value, 0) : null;
}
