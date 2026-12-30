// Business hours, tax registration and regional formats. Pure helpers.
export const weekdays = [
  { key: 'mon', label: 'Monday', short: 'Mon' },
  { key: 'tue', label: 'Tuesday', short: 'Tue' },
  { key: 'wed', label: 'Wednesday', short: 'Wed' },
  { key: 'thu', label: 'Thursday', short: 'Thu' },
  { key: 'fri', label: 'Friday', short: 'Fri' },
  { key: 'sat', label: 'Saturday', short: 'Sat' },
  { key: 'sun', label: 'Sunday', short: 'Sun' },
] as const;
export type Weekday = (typeof weekdays)[number]['key'];
export type DayHours = { open: string; close: string } | null;
export type BusinessHours = Record<Weekday, DayHours>;
export type HoursRow = { open: boolean; from: string; to: string };

/** Editor rows from stored hours; without hours, weekdays start 08:00–17:00 and the weekend closed. */
export function hoursRows(hours: BusinessHours | null | undefined): Record<Weekday, HoursRow> {
  return Object.fromEntries(
    weekdays.map(({ key }) => {
      const day = hours ? hours[key] : key === 'sat' || key === 'sun' ? null : { open: '08:00', close: '17:00' };
      return [key, { open: !!day, from: day?.open ?? '08:00', to: day?.close ?? '17:00' }];
    }),
  ) as Record<Weekday, HoursRow>;
}

/** Stored hours from editor rows; refuses a day that does not open before it closes. */
export function hoursFromRows(rows: Record<Weekday, HoursRow>): BusinessHours {
  return Object.fromEntries(
    weekdays.map(({ key, label }) => {
      const row = rows[key];
      if (!row.open) return [key, null];
      if (!/^\d{2}:\d{2}$/.test(row.from) || !/^\d{2}:\d{2}$/.test(row.to) || row.from >= row.to)
        throw new Error(`${label} must open before it closes.`);
      return [key, { open: row.from, close: row.to }];
    }),
  ) as BusinessHours;
}

const clock = (value: string, timeFormat?: string | null) => {
  if (timeFormat !== '12') return value;
  const [hours, minutes] = value.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
};
/** Consecutive days with the same hours read together: "Mon–Thu 08:00–17:00", "Sun Closed". */
export function hoursSummary(hours: BusinessHours, timeFormat?: string | null) {
  const groups: { from: string; to: string; value: string }[] = [];
  for (const { key, short } of weekdays) {
    const day = hours[key];
    const value = day ? `${clock(day.open, timeFormat)}–${clock(day.close, timeFormat)}` : 'Closed';
    const last = groups[groups.length - 1];
    if (last && last.value === value) last.to = short;
    else groups.push({ from: short, to: short, value });
  }
  return groups.map((group) => `${group.from === group.to ? group.from : `${group.from}–${group.to}`} ${group.value}`);
}

/** Locale and hour cycle for the web's date and time helpers; null keeps the browser's own. */
export function regionalFormat(company: { dateFormat?: string | null; timeFormat?: string | null } | null | undefined) {
  return {
    locale:
      company?.dateFormat === 'MDY' || company?.dateFormat === 'MDY_NUMERIC'
        ? 'en-US'
        : company?.dateFormat === 'DMY' || company?.dateFormat === 'DMY_NUMERIC'
          ? 'en-GB'
          : company?.dateFormat === 'YMD'
            ? 'en-CA'
            : undefined,
    // Full dates in digits (01/31/2026, 31/01/2026, 2026-01-31).
    numericDates:
      company?.dateFormat === 'MDY_NUMERIC' || company?.dateFormat === 'DMY_NUMERIC' || company?.dateFormat === 'YMD'
        ? true
        : undefined,
    hourCycle:
      company?.timeFormat === '24' ? ('h23' as const) : company?.timeFormat === '12' ? ('h12' as const) : undefined,
  };
}

export const dateFormatOptions = [
  { value: '', label: 'Automatic (browser)' },
  { value: 'MDY', label: 'Month first · Oct 20, 2026' },
  { value: 'DMY', label: 'Day first · 20 Oct 2026' },
  { value: 'MDY_NUMERIC', label: 'Numeric, month first · 10/20/2026' },
  { value: 'DMY_NUMERIC', label: 'Numeric, day first · 20/10/2026' },
  { value: 'YMD', label: 'Year first · 2026-10-20' },
];
export const timeFormatOptions = [
  { value: '', label: 'Automatic (browser)' },
  { value: '12', label: '12-hour · 2:30 PM' },
  { value: '24', label: '24-hour · 14:30' },
];
