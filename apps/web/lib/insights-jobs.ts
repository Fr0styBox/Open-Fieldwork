// The Jobs and Profit and loss sections. Pure helpers; the API values the work.
export type ScheduledRange = 'NEXT_14_DAYS' | 'NEXT_4_WEEKS' | 'NEXT_4_MONTHS';
export type ScheduledValue = {
  range: ScheduledRange;
  unit: 'DAY' | 'WEEK' | 'MONTH';
  today: string;
  buckets: { start: string; end: string; cents: number }[];
  totalCents: number;
  averageWeeklyCents: number;
};
export type JobAverage = {
  averageCents: number | null;
  jobs: number;
  previousAverageCents: number | null;
  trendBps: number | null;
};
export type JobsInsight = {
  today: string;
  from: string;
  recurringVsOneOff: {
    oneOff: { visits: number; cents: number };
    recurring: { visits: number; cents: number };
    recurringShareBps: number | null;
  };
  averageJobValue: { oneOff: JobAverage; recurring: JobAverage };
  monthlyRecurringValue: {
    month: string;
    cents: number;
    previousMonth: string;
    previousCents: number;
    trendBps: number | null;
  };
  topPerformers: {
    activeUsers: number;
    shown: boolean;
    rows: { userId: string; name: string; cents: number; visits: number }[];
  };
};
export type ProfitRow = {
  jobId: string;
  jobNumber: number;
  title: string;
  clientName: string;
  date: string | null;
  revenueCents: number;
  costCents: number;
  profitCents: number;
  profitPercent: number | null;
  alert: { thresholdBps: number; below: boolean; label: string | null } | null;
};
export type ProfitInsight = { view: 'COMPLETED' | 'ACTIVE'; profitAlertBps: number | null; rows: ProfitRow[] };

export const scheduledRanges: [ScheduledRange, string][] = [
  ['NEXT_14_DAYS', 'Next 14 days'],
  ['NEXT_4_WEEKS', 'Next 4 weeks'],
  ['NEXT_4_MONTHS', 'Next 4 months'],
];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (day: string) => `${months[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;

/** A scheduled bucket's label: "Mon 19" style days, "Oct 19–25" weeks, or "Nov" months. */
export function scheduledLabel(bucket: { start: string; end: string }, unit: ScheduledValue['unit']) {
  if (unit === 'MONTH') return months[Number(bucket.start.slice(5, 7)) - 1];
  if (unit === 'DAY') return short(bucket.start);
  return bucket.start.slice(5, 7) === bucket.end.slice(5, 7)
    ? `${short(bucket.start)}–${Number(bucket.end.slice(8, 10))}`
    : `${short(bucket.start)} – ${short(bucket.end)}`;
}

/** "Oct 2026" for a month's first day. */
export const monthLabel = (day: string) => `${months[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

/** The profit cell: "32.5%" for completed jobs, or nothing (active jobs show their costs so far). */
export const profitText = (row: ProfitRow) => (row.profitPercent === null ? '' : `${row.profitPercent}%`);
