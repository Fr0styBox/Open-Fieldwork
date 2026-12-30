// The repeat choices of a recurring job,
// the form's state and what it sends. Pure helpers; the API generates the visits and owns every rule.
export type Repeat =
  | { every: 'DAY'; interval: number }
  | { every: 'WEEK'; interval: number; weekdays: number[] }
  | { every: 'MONTH'; interval: number; monthDays: (number | 'LAST')[] }
  | { every: 'MONTH'; interval: number; monthWeekdays: { week: number; weekday: number }[] }
  | { every: 'YEAR'; interval: number }
  /** As needed: no visits now; they are added when needed. */
  | { every: 'AS_NEEDED' };
export type EndUnit = 'DAYS' | 'WEEKS' | 'MONTHS' | 'YEARS';
export type Ends = { after: number; unit: EndUnit } | { on: string };
export type SeriesPattern = {
  startDate: string;
  startTime: string | null;
  endTime: string | null;
  repeat: Repeat;
  ends?: Ends;
};
/** A series stored before recurrence rules were saved with it. */
export type LegacyRecurrence = {
  frequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
  occurrences: number;
  timeZone: string;
  startAt?: string;
  endAt?: string;
};
export type StoredRecurrence =
  | (SeriesPattern & { version: 2; assignedUserIds?: string[]; timeZone: string; changedFrom?: string })
  | LegacyRecurrence;
/** `GET /jobs/:id/recurrence`: the series in today's terms (the change form starts from it). */
export type SeriesView = {
  series: (SeriesPattern & { assignedUserIds?: string[] }) | null;
  description: string | null;
};
export type SeriesPreview = {
  description: string;
  from?: string;
  visits: number;
  tooMany: boolean;
  first: string | null;
  last: string | null;
  replaces: number;
  kept: { date: string; reasons: string[] }[];
};

export const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
export const MAX_SERIES_VISITS = 366;

const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const weekday = (date: string) => parse(date).getUTCDay();
const dayOfMonth = (date: string) => parse(date).getUTCDate();
const isLastDay = (date: string) => {
  const next = parse(date);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.getUTCDate() === 1;
};
export const ordinal = (value: number) =>
  `${value}${value % 100 >= 11 && value % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][value % 10] ?? 'th')}`;
const list = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

/** "Weekly on Sundays", "Every 2 weeks on Mondays and Wednesdays", "Monthly on the 1st and 3rd Friday" (as the API says it). */
export function describeRepeat(repeat: Repeat) {
  if (repeat.every === 'AS_NEEDED') return 'As needed';
  const every = (unit: string, plain: string) => (repeat.interval === 1 ? plain : `Every ${repeat.interval} ${unit}s`);
  if (repeat.every === 'DAY') return every('day', 'Daily');
  if (repeat.every === 'YEAR') return every('year', 'Yearly');
  if (repeat.every === 'WEEK')
    return `${every('week', 'Weekly')} on ${list([...repeat.weekdays].sort((a, b) => a - b).map((day) => `${weekdayNames[day]}s`))}`;
  if ('monthDays' in repeat)
    return `${every('month', 'Monthly')} on the ${list([...repeat.monthDays].sort((a, b) => (a === 'LAST' ? 32 : a) - (b === 'LAST' ? 32 : b)).map((day) => (day === 'LAST' ? 'last day' : ordinal(day))))}`;
  const byDay = new Map<number, number[]>();
  for (const { week, weekday: day } of repeat.monthWeekdays) byDay.set(day, [...(byDay.get(day) ?? []), week]);
  return `${every('month', 'Monthly')} on the ${list([...byDay.entries()].sort(([a], [b]) => a - b).map(([day, weeks]) => `${list(weeks.sort((a, b) => a - b).map(ordinal))} ${weekdayNames[day]}`))}`;
}
const unitWord = (unit: EndUnit, count: number) =>
  `${count} ${unit.toLowerCase().slice(0, -1)}${count === 1 ? '' : 's'}`;
/** The Visits card's line: "Weekly on Sundays · until Apr 11, 2027" or, for an older series, "Weekly · 4 visits". */
export function describeRecurrence(rule: StoredRecurrence, formatDay: (date: string) => string) {
  if ('frequency' in rule)
    return `${{ WEEKLY: 'Weekly', BIWEEKLY: 'Every 2 weeks', MONTHLY: 'Monthly' }[rule.frequency]} · ${rule.occurrences} visits`;
  if (rule.repeat.every === 'AS_NEEDED' || !rule.ends) return 'As needed · visits added when needed';
  return `${describeRepeat(rule.repeat)} · ${'on' in rule.ends ? `until ${formatDay(rule.ends.on)}` : `for ${unitWord(rule.ends.unit, rule.ends.after)}`}${rule.startTime ? '' : ' · anytime'}`;
}

export type PresetKey = 'DAILY' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'AS_NEEDED' | 'CUSTOM';
/** The Repeats choices for a start date: "Daily", "Weekly on Sundays", "Every 2 weeks on Sundays", "Monthly on the 18th". */
export function presets(startDate: string): { key: Exclude<PresetKey, 'CUSTOM'>; label: string; repeat: Repeat }[] {
  const day = weekday(startDate);
  // A start on a month's last day offers "Monthly on the last day", so short months are not skipped.
  const monthly: Repeat =
    isLastDay(startDate) && dayOfMonth(startDate) > 28
      ? { every: 'MONTH', interval: 1, monthDays: ['LAST'] }
      : { every: 'MONTH', interval: 1, monthDays: [dayOfMonth(startDate)] };
  return [
    { key: 'DAILY', label: 'Daily', repeat: { every: 'DAY', interval: 1 } },
    {
      key: 'WEEKLY',
      label: `Weekly on ${weekdayNames[day]}s`,
      repeat: { every: 'WEEK', interval: 1, weekdays: [day] },
    },
    {
      key: 'BIWEEKLY',
      label: `Every 2 weeks on ${weekdayNames[day]}s`,
      repeat: { every: 'WEEK', interval: 2, weekdays: [day] },
    },
    { key: 'MONTHLY', label: describeRepeat(monthly), repeat: monthly },
    { key: 'AS_NEEDED', label: 'As needed – add visits yourself', repeat: { every: 'AS_NEEDED' } },
  ];
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function presetOf(repeat: Repeat, startDate: string): PresetKey {
  return presets(startDate).find((preset) => same(preset.repeat, repeat))?.key ?? 'CUSTOM';
}

export type CustomState = {
  every: Exclude<Repeat['every'], 'AS_NEEDED'>;
  interval: number;
  weekdays: number[];
  monthMode: 'DAYS' | 'WEEKDAYS';
  monthDays: (number | 'LAST')[];
  monthWeekdays: { week: number; weekday: number }[];
};
/** The custom schedule dialog's state for a repeat (each part filled from the start date when the repeat has none). */
export function customFrom(repeat: Repeat, startDate: string): CustomState {
  const state: CustomState = {
    every: repeat.every === 'AS_NEEDED' ? 'WEEK' : repeat.every,
    interval: 'interval' in repeat ? repeat.interval : 1,
    weekdays: [weekday(startDate)],
    monthMode: 'DAYS',
    monthDays: [dayOfMonth(startDate)],
    monthWeekdays: [{ week: Math.min(4, Math.ceil(dayOfMonth(startDate) / 7)), weekday: weekday(startDate) }],
  };
  if ('weekdays' in repeat) state.weekdays = [...repeat.weekdays];
  if ('monthDays' in repeat) state.monthDays = [...repeat.monthDays];
  if ('monthWeekdays' in repeat) {
    state.monthMode = 'WEEKDAYS';
    state.monthWeekdays = repeat.monthWeekdays.map((item) => ({ ...item }));
  }
  return state;
}
export function repeatFromCustom(state: CustomState): Repeat {
  const interval = Math.max(1, Math.floor(state.interval) || 1);
  if (state.every === 'WEEK') return { every: 'WEEK', interval, weekdays: [...state.weekdays].sort((a, b) => a - b) };
  if (state.every === 'MONTH')
    return state.monthMode === 'WEEKDAYS'
      ? {
          every: 'MONTH',
          interval,
          monthWeekdays: [...state.monthWeekdays].sort((a, b) => a.week - b.week || a.weekday - b.weekday),
        }
      : {
          every: 'MONTH',
          interval,
          monthDays: [...state.monthDays].sort((a, b) => (a === 'LAST' ? 32 : a) - (b === 'LAST' ? 32 : b)),
        };
  return { every: state.every, interval };
}
/** Adds a value to a list or takes it out (by value, so `{week, weekday}` pairs work too). */
export function toggle<T>(values: T[], value: T): T[] {
  return values.some((item) => same(item, value)) ? values.filter((item) => !same(item, value)) : [...values, value];
}

export type SeriesForm = {
  startDate: string;
  anytime: boolean;
  startTime: string;
  endTime: string;
  preset: PresetKey;
  custom: CustomState;
  endsMode: 'AFTER' | 'ON';
  after: number;
  unit: EndUnit;
  on: string;
};
/** The form for a series (or a new one starting `startDate`, weekly, from 09:00 to 10:00, ending after 6 months). */
export function formFrom(pattern: SeriesPattern | null, startDate: string): SeriesForm {
  const start = pattern?.startDate ?? startDate,
    repeat = pattern?.repeat ?? presets(start)[1].repeat,
    ends = pattern?.ends ?? { after: 6, unit: 'MONTHS' as const };
  return {
    startDate: start,
    anytime: pattern ? pattern.startTime === null : false,
    startTime: pattern?.startTime ?? '09:00',
    endTime: pattern?.endTime ?? '10:00',
    preset: presetOf(repeat, start),
    custom: customFrom(repeat, start),
    endsMode: 'on' in ends ? 'ON' : 'AFTER',
    after: 'after' in ends ? ends.after : 6,
    unit: 'after' in ends ? ends.unit : 'MONTHS',
    on: 'on' in ends ? ends.on : start,
  };
}
/** What the form sends (the API checks it). A preset follows the start date. */
export function patternFrom(form: SeriesForm): SeriesPattern {
  // "As needed": no visits, so no times and no end.
  if (form.preset === 'AS_NEEDED')
    return { startDate: form.startDate, startTime: null, endTime: null, repeat: { every: 'AS_NEEDED' } };
  const repeat =
    form.preset === 'CUSTOM'
      ? repeatFromCustom(form.custom)
      : presets(form.startDate).find((preset) => preset.key === form.preset)!.repeat;
  return {
    startDate: form.startDate,
    startTime: form.anytime ? null : form.startTime,
    endTime: form.anytime ? null : form.endTime,
    repeat,
    ends:
      form.endsMode === 'ON' ? { on: form.on } : { after: Math.max(1, Math.floor(form.after) || 1), unit: form.unit },
  };
}
/** "26 visits · Oct 18, 2026 – Apr 11, 2027" (the quick reference), or why there is nothing to show. */
export function previewLine(preview: SeriesPreview, formatDay: (date: string) => string) {
  if (preview.tooMany) return `More than ${MAX_SERIES_VISITS} visits; choose an earlier end`;
  if (!preview.visits)
    return preview.description === 'As needed' ? 'No visits now; add them to the job when needed' : 'No visits';
  const count = `${preview.visits} ${preview.visits === 1 ? 'visit' : 'visits'}`;
  return preview.first === preview.last
    ? `${count} · ${formatDay(preview.first!)}`
    : `${count} · ${formatDay(preview.first!)} – ${formatDay(preview.last!)}`;
}
/** The warning before visits are regenerated. */
export function replaceWarning(preview: SeriesPreview, formatDay: (date: string) => string) {
  if (!preview.replaces) return '';
  const kept = preview.kept.length
    ? ` ${preview.kept.length} ${preview.kept.length === 1 ? 'visit is' : 'visits are'} kept: ${preview.kept.map((item) => `${formatDay(item.date)} (${item.reasons.join(', ')})`).join('; ')}.`
    : '';
  return `This replaces ${preview.replaces} upcoming ${preview.replaces === 1 ? 'visit' : 'visits'}${preview.from ? ` from ${formatDay(preview.from)}` : ''}. Changes made to them on their own (time, team, prices) are lost.${kept}`;
}
const presetRepeat = (key: PresetKey, startDate: string) =>
  presets(startDate).find((preset) => preset.key === key)?.repeat ?? presets(startDate)[1].repeat;
/** Choosing in Repeats; the custom schedule opens on the repeat chosen before it. */
export function choosePreset(form: SeriesForm, key: PresetKey): SeriesForm {
  return {
    ...form,
    preset: key,
    custom:
      key === 'CUSTOM' && form.preset !== 'CUSTOM'
        ? customFrom(presetRepeat(form.preset, form.startDate), form.startDate)
        : form.custom,
  };
}
/** A new start date; a preset moves with it (its custom schedule is refilled from it), a custom schedule stays. */
export function withStartDate(form: SeriesForm, startDate: string): SeriesForm {
  return {
    ...form,
    startDate,
    custom:
      form.preset === 'CUSTOM' || !startDate
        ? form.custom
        : customFrom(presetRepeat(form.preset, startDate), startDate),
  };
}
