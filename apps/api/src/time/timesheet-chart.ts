import { addDays } from './time-policy';

/**
 * Hours on a date axis as two lines, "Created" and "Approved", by day or by week, and the same as running totals.
 * Created is the hours of every finished entry on the day it started, and Approved the hours of those approved or
 * paid (by the same day). Weeks start on the company's week start and are labelled by their first day.
 */
export type ChartRow = { date: string; seconds: number; approved: boolean };
export type GroupBy = 'day' | 'week';
export type ChartPoint = {
  start: string;
  createdHours: number;
  approvedHours: number;
  cumulativeCreatedHours: number;
  cumulativeApprovedHours: number;
};
/** Day points beyond this become weeks; week points beyond this keep the latest (earlier ones still count in the running totals). */
export const MAX_DAY_POINTS = 400;
export const MAX_WEEK_POINTS = 520;

const hours = (seconds: number) => Math.round((seconds / 3600) * 100) / 100;
const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** The first day of the week holding `date`, for a week starting on `weekStartsOn` (0 Sunday … 6 Saturday). */
export const weekStart = (date: string, weekStartsOn: number) =>
  addDays(date, -((dayOfWeek(date) - weekStartsOn + 7) % 7));

export function timesheetChart(
  rows: ChartRow[],
  range: { from: string | null; to: string | null },
  requested: GroupBy,
  weekStartsOn: number,
) {
  const dates = rows.map((row) => row.date).sort();
  const from = range.from ?? dates[0] ?? null,
    to = range.to ?? dates.at(-1) ?? null;
  if (!from || !to) return { groupBy: requested, regrouped: false, omitted: 0, points: [] as ChartPoint[] };
  // A long range by day becomes weeks, so the chart stays readable.
  const groupBy: GroupBy = requested === 'day' && daysBetween(from, to) + 1 > MAX_DAY_POINTS ? 'week' : requested;
  const bucketOf = (date: string) => (groupBy === 'day' ? date : weekStart(date, weekStartsOn));
  const step = groupBy === 'day' ? 1 : 7;
  const sums = new Map<string, { created: number; approved: number }>();
  for (let start = bucketOf(from); start <= to; start = addDays(start, step))
    sums.set(start, { created: 0, approved: 0 });
  for (const row of rows) {
    const bucket = sums.get(bucketOf(row.date));
    if (!bucket) continue;
    bucket.created += row.seconds;
    if (row.approved) bucket.approved += row.seconds;
  }
  let created = 0,
    approved = 0;
  const all = [...sums.entries()].map(([start, sum]) => {
    created += sum.created;
    approved += sum.approved;
    return {
      start,
      createdHours: hours(sum.created),
      approvedHours: hours(sum.approved),
      cumulativeCreatedHours: hours(created),
      cumulativeApprovedHours: hours(approved),
    };
  });
  const keep = groupBy === 'week' ? MAX_WEEK_POINTS : MAX_DAY_POINTS;
  return {
    groupBy,
    regrouped: groupBy !== requested,
    omitted: Math.max(0, all.length - keep),
    points: all.slice(-keep),
  };
}
