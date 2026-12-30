export type Frequency = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
type CalendarParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
};

function localParts(instant: Date, timeZone: string): CalendarParts {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (name: string) => Number(values.find((value) => value.type === name)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
    millisecond: instant.getUTCMilliseconds(),
  };
}
function wallTime(parts: CalendarParts) {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond);
}
function zonedInstant(parts: CalendarParts, timeZone: string): Date {
  const desired = wallTime(parts);
  const offsets = new Set<number>();
  // Sample both sides of a transition: UTC offsets can include half- and quarter-hours.
  for (let hour = -36; hour <= 36; hour += 6) {
    const sample = new Date(desired + hour * 3600000);
    offsets.add(wallTime(localParts(sample, timeZone)) - sample.getTime());
  }
  const candidates = [...offsets]
    .map((offset) => new Date(desired - offset))
    .filter((instant) => wallTime(localParts(instant, timeZone)) === desired);
  if (candidates.length !== 1) {
    const localLabel = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
    throw new Error(
      `${localLabel} in ${timeZone} is ${candidates.length === 0 ? 'nonexistent' : 'ambiguous'} because the clock changes. Choose a different series start time.`,
    );
  }
  return candidates[0];
}

/** The instant a series visit starts on a local date at an "HH:MM" clock time (a skipped or repeated clock time fails). */
export function seriesInstant(date: string, clock: string, timeZone: string) {
  const [year, month, day] = date.split('-').map(Number),
    [hour, minute] = clock.split(':').map(Number);
  return zonedInstant({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timeZone);
}
/** The local "HH:MM" of an instant. */
export function localClockTime(instant: Date, timeZone: string) {
  const parts = localParts(instant, timeZone);
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

export function generateOccurrences(
  startAt: Date,
  endAt: Date,
  frequency: Frequency,
  occurrences: number,
  timeZone: string,
) {
  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())) throw new Error('Invalid dates');
  if (!Number.isInteger(occurrences) || occurrences < 2 || occurrences > 52)
    throw new Error('Choose between 2 and 52 occurrences');
  const duration = endAt.getTime() - startAt.getTime();
  if (duration <= 0 || duration > 7 * 86400000)
    throw new Error('Visit duration must be positive and at most seven days');
  const initial = localParts(startAt, timeZone);
  return Array.from({ length: occurrences }, (_, index) => {
    let start: Date;
    if (index === 0) start = startAt;
    else if (frequency === 'MONTHLY') {
      const first = new Date(Date.UTC(initial.year, initial.month - 1 + index, 1));
      const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
      start = zonedInstant(
        {
          ...initial,
          year: first.getUTCFullYear(),
          month: first.getUTCMonth() + 1,
          day: Math.min(initial.day, lastDay),
        },
        timeZone,
      );
    } else {
      const next = new Date(
        Date.UTC(initial.year, initial.month - 1, initial.day + index * (frequency === 'BIWEEKLY' ? 14 : 7)),
      );
      start = zonedInstant(
        {
          ...initial,
          year: next.getUTCFullYear(),
          month: next.getUTCMonth() + 1,
          day: next.getUTCDate(),
        },
        timeZone,
      );
    }
    return { startAt: start, endAt: new Date(start.getTime() + duration) };
  });
}
