// Visits: timed visits have a start and end, anytime visits a date without a time,
// unscheduled visits neither ("Schedule later"). Pure helpers; formatting functions are passed in.
export type ScheduleKind = 'TIMED' | 'ANYTIME' | 'UNSCHEDULED';
export type VisitWhen = { startAt?: string | null; endAt?: string | null; anytime?: boolean };
export type ScheduleBody =
  | { schedule: 'TIMED'; startAt: string; endAt: string }
  | { schedule: 'ANYTIME'; date: string }
  | { schedule: 'UNSCHEDULED' };

export const MAX_VISITS_PER_FLOW = 20;
export const scheduleOptions: { kind: ScheduleKind; label: string; hint: string }[] = [
  { kind: 'TIMED', label: 'Set a time', hint: 'A start and end time on the calendar.' },
  { kind: 'ANYTIME', label: 'Anytime', hint: 'A date without a set time, for work that can happen any time that day.' },
  {
    kind: 'UNSCHEDULED',
    label: 'Schedule later',
    hint: 'A placeholder in the unscheduled list until you pick a date.',
  },
];

export const scheduleKind = (visit: VisitWhen): ScheduleKind =>
  !visit.startAt ? 'UNSCHEDULED' : visit.anytime ? 'ANYTIME' : 'TIMED';

/** Request fields for a schedule; timed values are ISO instants already converted from local inputs. */
export function scheduleBody(
  kind: ScheduleKind,
  values: { startAt?: string; endAt?: string; date?: string },
): ScheduleBody {
  if (kind === 'UNSCHEDULED') return { schedule: 'UNSCHEDULED' };
  if (kind === 'ANYTIME') {
    if (!values.date) throw new Error('Choose a date.');
    return { schedule: 'ANYTIME', date: values.date };
  }
  if (!values.startAt || !values.endAt) throw new Error('Choose a start and an end time.');
  if (Date.parse(values.endAt) <= Date.parse(values.startAt)) throw new Error('End time must be after start time.');
  return { schedule: 'TIMED', startAt: values.startAt, endAt: values.endAt };
}

/** Whether an edit changes the schedule: another kind, another anytime date, or other instants. */
export function scheduleChanged(visit: VisitWhen, body: ScheduleBody, dateKey: (iso: string) => string) {
  if (body.schedule !== scheduleKind(visit)) return true;
  if (body.schedule === 'UNSCHEDULED') return false;
  if (body.schedule === 'ANYTIME') return dateKey(visit.startAt!) !== body.date;
  return Date.parse(body.startAt) !== Date.parse(visit.startAt!) || Date.parse(body.endAt) !== Date.parse(visit.endAt!);
}

/** A client notice only makes sense for a new date or time that is still ahead (anytime: today or later). */
export function canNotifySchedule(body: ScheduleBody, now: number, todayKey: string) {
  if (body.schedule === 'UNSCHEDULED') return false;
  return body.schedule === 'ANYTIME' ? body.date >= todayKey : Date.parse(body.startAt) > now;
}

/** "Custom select": more dates for the same visit, sorted and unique, without the first date; 20 visits at most. */
export function extraDates(dates: string[], first: string) {
  const unique = [...new Set(dates.filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value !== first))].sort();
  if (unique.length + 1 > MAX_VISITS_PER_FLOW)
    throw new Error(`Schedule up to ${MAX_VISITS_PER_FLOW} visits at a time.`);
  return unique;
}

/**
 * One visit a day after the first date through the last, so the first visit plus these
 * cover every day of the range; 20 visits at most. A missing last day adds nothing.
 */
export function rangeDates(first: string, last: string) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(first) || !day.test(last)) return [];
  if (last < first) throw new Error('End the range on or after the first visit’s date.');
  const days: string[] = [];
  for (const cursor = new Date(`${first}T00:00:00Z`); ;) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const next = cursor.toISOString().slice(0, 10);
    if (next > last) break;
    days.push(next);
    if (days.length + 1 > MAX_VISITS_PER_FLOW)
      throw new Error(`A range covers up to ${MAX_VISITS_PER_FLOW} days; choose an earlier last day.`);
  }
  return days;
}

/**
 *
 * what a visit dropped on a day becomes. A timed visit keeps its local times, an anytime visit stays anytime, and an
 * unscheduled one starts as 9:00–10:00 that day for the person to adjust. Dropping on its own day changes nothing.
 */
export type VisitPreset = {
  kind: ScheduleKind;
  date?: string;
  startInput?: string;
  endInput?: string;
  /** What the time grid's drop or resize did, shown above the form. */ note?: string;
};
export function dropOnDay(
  visit: VisitWhen,
  day: string,
  current: { startInput?: string; endInput?: string; date?: string },
): VisitPreset | null {
  const kind = scheduleKind(visit);
  if (kind !== 'UNSCHEDULED' && current.date === day) return null;
  if (kind === 'ANYTIME') return { kind: 'ANYTIME', date: day };
  if (kind === 'TIMED' && current.startInput && current.endInput)
    return { kind: 'TIMED', date: day, ...shiftLocalInputs(current.startInput, current.endInput, day) };
  return { kind: 'TIMED', date: day, startInput: `${day}T09:00`, endInput: `${day}T10:00` };
}

/** The same local times on another date: datetime-local values (YYYY-MM-DDTHH:mm) keep their day offset. */
export function shiftLocalInputs(startInput: string, endInput: string, date: string) {
  const offset = Math.round(
    (Date.parse(`${endInput.slice(0, 10)}T00:00:00Z`) - Date.parse(`${startInput.slice(0, 10)}T00:00:00Z`)) / 86400000,
  );
  const endDate = new Date(`${date}T00:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + offset);
  return {
    startInput: `${date}${startInput.slice(10)}`,
    endInput: `${endDate.toISOString().slice(0, 10)}${endInput.slice(10)}`,
  };
}

/** How a visit reads in lists: its day and its time, "Anytime", or "Not scheduled yet". */
export function visitWhen(visit: VisitWhen, format: { day: (iso: string) => string; time: (iso: string) => string }) {
  const kind = scheduleKind(visit);
  if (kind === 'UNSCHEDULED') return { kind, day: 'Not scheduled yet', time: 'Schedule later' };
  return {
    kind,
    day: format.day(visit.startAt!),
    time: kind === 'ANYTIME' ? 'Anytime' : `${format.time(visit.startAt!)} – ${format.time(visit.endAt!)}`,
  };
}
