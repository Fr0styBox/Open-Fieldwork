// The day and week views' time grid. Appointments sit at their local start and length;
// overlapping ones share the width ("Nested", the week view's default layout); business hours are white and other hours
// muted, and the grid fits the business hours (widened to any appointment outside them). Pure helpers.
import type { BusinessHours, Weekday } from './company-settings';

export const HOUR_HEIGHT = 48;
export const SNAP_MINUTES = 15;
const weekdayKeys: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Minutes after midnight of a "YYYY-MM-DDTHH:MM" local input, on the given day (an end on a later day is the day's end). */
export function minutesOn(input: string, day: string) {
  if (input.slice(0, 10) > day) return 1440;
  if (input.slice(0, 10) < day) return 0;
  return Number(input.slice(11, 13)) * 60 + Number(input.slice(14, 16));
}
const clock = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
/** The day's open and close in minutes, or null when closed (or no hours are set). */
export function openHours(hours: BusinessHours | null | undefined, day: string) {
  const today = hours?.[weekdayKeys[new Date(`${day}T00:00:00Z`).getUTCDay()]];
  return today ? { open: clock(today.open), close: clock(today.close) } : null;
}
/**
 * The whole hours the grid shows: the earliest opening to the latest closing of the days shown (08:00–17:00 without
 * business hours), widened to every timed appointment.
 */
export function gridHours(
  hours: BusinessHours | null | undefined,
  days: string[],
  blocks: { start: number; end: number }[],
) {
  const open = days
    .map((day) => openHours(hours, day))
    .filter((value): value is { open: number; close: number } => !!value);
  let from = open.length ? Math.min(...open.map((day) => day.open)) : 8 * 60,
    to = open.length ? Math.max(...open.map((day) => day.close)) : 17 * 60;
  for (const block of blocks) {
    from = Math.min(from, block.start);
    to = Math.max(to, block.end);
  }
  return {
    from: Math.max(0, Math.floor(from / 60)),
    to: Math.min(24, Math.max(Math.ceil(to / 60), Math.floor(from / 60) + 1)),
  };
}
/** Side-by-side columns for overlapping blocks: each block's column and how many columns its group of overlaps needs. */
export function layoutColumns<T extends { id: string; start: number; end: number }>(blocks: T[]) {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));
  const placed = new Map<string, { column: number; columns: number }>();
  let group: { id: string; column: number }[] = [],
    groupEnd = -1,
    ends: number[] = [];
  const close = () => {
    const columns = Math.max(1, ...group.map((item) => item.column + 1));
    for (const item of group) placed.set(item.id, { column: item.column, columns });
    group = [];
    ends = [];
  };
  for (const block of sorted) {
    if (group.length && block.start >= groupEnd) close();
    const end = Math.max(block.end, block.start + SNAP_MINUTES);
    let column = ends.findIndex((value) => value <= block.start);
    if (column < 0) {
      column = ends.length;
      ends.push(end);
    } else ends[column] = end;
    group.push({ id: block.id, column });
    groupEnd = Math.max(group.length > 1 ? groupEnd : -1, end);
  }
  if (group.length) close();
  return placed;
}
/** Where a block sits in the grid (pixels from the grid's first hour; at least a quarter hour tall). */
export function blockBox(start: number, end: number, fromHour: number) {
  const top = ((start - fromHour * 60) / 60) * HOUR_HEIGHT;
  return {
    top,
    height: Math.max(
      ((Math.max(end, start + SNAP_MINUTES) - start) / 60) * HOUR_HEIGHT,
      (SNAP_MINUTES / 60) * HOUR_HEIGHT,
    ),
  };
}
export const snap = (minutes: number, step = SNAP_MINUTES) => Math.round(minutes / step) * step;
/** The time a drop at `offset` pixels below the grid's first hour means, on the quarter hour, within the day. */
export function timeAt(offset: number, fromHour: number) {
  return Math.min(1440 - SNAP_MINUTES, Math.max(0, snap(fromHour * 60 + (offset / HOUR_HEIGHT) * 60)));
}
/** A visit dragged to a new start keeps its length (an anytime or unscheduled one takes an hour), ending by midnight. */
export function movedTo(start: number, length: number) {
  const span = Math.max(SNAP_MINUTES, length || 60);
  const begin = Math.min(start, 1440 - SNAP_MINUTES);
  return { start: begin, end: Math.min(1440, begin + span) };
}
/** A resized visit's end: dragged by `delta` pixels, on the quarter hour, at least a quarter hour after the start, by midnight. */
export function resizedEnd(start: number, end: number, delta: number) {
  return Math.min(1440, Math.max(start + SNAP_MINUTES, snap(end + (delta / HOUR_HEIGHT) * 60)));
}
/**
 * The end a key moves to. The arrows move it a quarter hour (down or right later, up or left earlier), Page Down and
 * Page Up an hour, Home to the shortest visit and End to midnight; never less than a quarter hour after the start.
 * Null for other keys.
 */
export function keyedEnd(start: number, end: number, key: string) {
  if (key === 'Home') return start + SNAP_MINUTES;
  if (key === 'End') return 1440;
  const step =
    key === 'ArrowDown' || key === 'ArrowRight'
      ? SNAP_MINUTES
      : key === 'ArrowUp' || key === 'ArrowLeft'
        ? -SNAP_MINUTES
        : key === 'PageDown'
          ? 60
          : key === 'PageUp'
            ? -60
            : null;
  if (step === null) return null;
  return Math.min(1440, Math.max(start + SNAP_MINUTES, snap(end) + step));
}
/** The local input for minutes on a day ("24:00" is the next day's midnight). */
export function inputAt(day: string, minutes: number) {
  if (minutes >= 1440) {
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return `${next.toISOString().slice(0, 10)}T00:00`;
  }
  return `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
/** "9 AM", "12 PM" or "13:00" for the hour labels. */
export const hourLabel = (hour: number, hourCycle?: 'h12' | 'h23') =>
  hourCycle === 'h23'
    ? `${String(hour).padStart(2, '0')}:00`
    : `${hour % 12 || 12} ${hour < 12 || hour === 24 ? 'AM' : 'PM'}`;

/** Each person's schedule settings, and the defaults until they save some. */
export type ScheduleSettings = {
  appointmentLayout: 'NESTED' | 'STACKED';
  completedStyle: 'GRAYED' | 'STRIKETHROUGH';
  dayOrientation: 'VERTICAL' | 'HORIZONTAL';
  showWeekends: boolean;
};
export const defaultScheduleSettings: ScheduleSettings = {
  appointmentLayout: 'NESTED',
  completedStyle: 'GRAYED',
  dayOrientation: 'VERTICAL',
  showWeekends: true,
};
export const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
/** The horizontal day view's width of an hour. */
export const HOUR_WIDTH = 96;
/** "Stacked": one column; an appointment overlapping an earlier one is indented by how deep it overlaps. */
export const stackedPlace = (column: number) => ({
  left: `${2 + column * 12}px`,
  width: `calc(100% - ${4 + column * 12}px)`,
});
/** Pixels along the horizontal timeline in the vertical grid's terms, so the same snapping applies. */
export const alongTimeline = (pixels: number) => (pixels * HOUR_HEIGHT) / HOUR_WIDTH;
