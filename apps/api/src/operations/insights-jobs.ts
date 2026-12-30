import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { parse } from '../common/validation';
import { oneOffShare } from '../scheduling/visits-report';
import { teamProductivityReport } from '../scheduling/team-productivity-report';
import { oneOffJobsReport, profitPercent } from '../work/jobs-report';
import { profitAlertView } from './profit-alerts-policy';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { companyClock, monthFrom, trendBps } from './insights';

type Tx = Prisma.TransactionClient;

/**
 * Jobs. Work is valued before tax and discounts: a one-off job's line items split over its scheduled visits (as the
 * visits report splits them), a per-visit recurring job's visit by its own line items, and a fixed-price recurring
 * job's contract line items on each open or invoiced invoicing reminder date. Recurring jobs without a billing setup
 * carry no value. Cancelled visits never happen.
 */
const lineSum = (lines: { totalCents: number }[]) => lines.reduce((sum, line) => sum + line.totalCents, 0);

const valueSelect = {
  id: true,
  startAt: true,
  status: true,
  jobId: true,
  lineItems: { select: { totalCents: true } },
  job: {
    select: {
      id: true,
      recurringRule: true,
      billingBasis: true,
      lineItems: { select: { totalCents: true } },
      visits: {
        where: { startAt: { not: null }, status: { not: 'CANCELLED' } },
        orderBy: [{ startAt: 'asc' as const }, { id: 'asc' as const }],
        select: { id: true },
      },
    },
  },
} satisfies Prisma.VisitSelect;
type ValuedVisit = Prisma.VisitGetPayload<{ select: typeof valueSelect }>;

/** A dated visit's value: its one-off share, its own price on a per-visit recurring job, else nothing. */
export function visitValue(visit: Pick<ValuedVisit, 'id' | 'lineItems' | 'job'>) {
  if (!visit.job.recurringRule) {
    const position = visit.job.visits.findIndex((other) => other.id === visit.id);
    return position < 0 ? 0 : oneOffShare(lineSum(visit.job.lineItems), visit.job.visits.length, position);
  }
  return visit.job.billingBasis === 'PER_VISIT' ? lineSum(visit.lineItems) : 0;
}

export type Work = {
  day: string;
  cents: number;
  recurring: boolean;
  jobId: string;
  visit: boolean;
  completed: boolean;
  singleVisit: boolean;
  jobCents: number;
};
async function valuedWork(tx: Tx, companyId: string, from: Date, to: Date, timeZone: string): Promise<Work[]> {
  const [visits, reminders] = await Promise.all([
    tx.visit.findMany({
      where: { companyId, startAt: { gte: from, lt: to }, status: { not: 'CANCELLED' } },
      select: valueSelect,
    }),
    tx.invoicingReminder.findMany({
      where: {
        companyId,
        job: { billingBasis: 'FIXED_PERIOD', recurringRule: { not: null } },
        dueDate: { gte: localDate(from, timeZone), lt: localDate(to, timeZone) },
        state: { in: ['OPEN', 'INVOICED'] },
      },
      select: { dueDate: true, jobId: true, job: { select: { lineItems: { select: { totalCents: true } } } } },
    }),
  ]);
  return [
    ...visits.map((visit) => ({
      day: localDate(visit.startAt!, timeZone),
      cents: visitValue(visit),
      recurring: !!visit.job.recurringRule,
      jobId: visit.jobId,
      visit: true,
      completed: visit.status === 'COMPLETED',
      singleVisit: visit.job.visits.length === 1,
      jobCents: lineSum(visit.job.lineItems),
    })),
    ...reminders.map((reminder) => ({
      day: reminder.dueDate,
      cents: lineSum(reminder.job.lineItems),
      recurring: true,
      jobId: reminder.jobId,
      visit: false,
      completed: true,
      singleVisit: false,
      jobCents: lineSum(reminder.job.lineItems),
    })),
  ];
}

export const scheduledRanges = ['NEXT_14_DAYS', 'NEXT_4_WEEKS', 'NEXT_4_MONTHS'] as const;
export const scheduledQuery = z.object({ range: z.enum(scheduledRanges).default('NEXT_4_WEEKS') }).strict();

/** Daily for 14 days or weekly for 4 weeks from the start of this week, or monthly for 4 months from this month. */
export function scheduledBuckets(range: (typeof scheduledRanges)[number], today: string, weekStartsOn: number) {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const weekStart = addDays(today, -((weekday - weekStartsOn + 7) % 7));
  if (range === 'NEXT_14_DAYS')
    return Array.from({ length: 14 }, (_, index) => {
      const start = addDays(weekStart, index);
      return { start, end: addDays(start, 1) };
    });
  if (range === 'NEXT_4_WEEKS')
    return Array.from({ length: 4 }, (_, index) => {
      const start = addDays(weekStart, index * 7);
      return { start, end: addDays(start, 7) };
    });
  return Array.from({ length: 4 }, (_, index) => ({
    start: monthFrom(today, index),
    end: monthFrom(today, index + 1),
  }));
}

const total = (rows: { cents: number }[]) => rows.reduce((sum, row) => sum + row.cents, 0);
const average = (values: number[]) =>
  values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

/** Average job values from valued work: one-off jobs with a single visit, and recurring jobs, each counted once. */
export function jobAverages(rows: Work[]) {
  const jobs = (keep: (row: Work) => boolean) => [
    ...new Map(rows.filter(keep).map((row) => [row.jobId, row.jobCents])).values(),
  ];
  const oneOffJobs = jobs((row) => !row.recurring && row.singleVisit),
    recurringJobs = jobs((row) => row.recurring);
  return {
    oneOff: { averageCents: average(oneOffJobs), jobs: oneOffJobs.length },
    recurring: { averageCents: average(recurringJobs), jobs: recurringJobs.length },
  };
}

/** Scheduled job value by day, week or month, against the average weekly value of the four weeks before this week. */
export async function insightsScheduledValue(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(scheduledQuery, query);
  const clock = await companyClock(tx, companyId, now);
  const buckets = scheduledBuckets(input.range, clock.today, clock.weekStartsOn);
  const at = (day: string) => localMidnight(day, clock.timeZone);
  const work = await valuedWork(
    tx,
    companyId,
    at(buckets[0].start),
    at(buckets[buckets.length - 1].end),
    clock.timeZone,
  );
  const weekStart = scheduledBuckets('NEXT_4_WEEKS', clock.today, clock.weekStartsOn)[0].start;
  const before = await valuedWork(tx, companyId, at(addDays(weekStart, -28)), at(weekStart), clock.timeZone);
  const values = buckets.map((bucket) => total(work.filter((row) => row.day >= bucket.start && row.day < bucket.end)));
  return {
    range: input.range,
    unit: input.range === 'NEXT_14_DAYS' ? 'DAY' : input.range === 'NEXT_4_WEEKS' ? 'WEEK' : 'MONTH',
    today: clock.today,
    timeZone: clock.timeZone,
    currency: clock.currency,
    buckets: buckets.map((bucket, index) => ({
      start: bucket.start,
      end: addDays(bucket.end, -1),
      cents: values[index],
    })),
    totalCents: values.reduce((sum, cents) => sum + cents, 0),
    averageWeeklyCents: Math.round(total(before) / 4),
  };
}

type Average = {
  averageCents: number | null;
  jobs: number;
  previousAverageCents: number | null;
  trendBps: number | null;
};

/**
 * Recurring vs one-off visits and average job value (the last 30 days; averages against the 30 before), the monthly
 * recurring job value (last calendar month against the one before) and the top performing team members.
 */
export async function insightsJobs(tx: Tx, companyId: string, now = new Date()) {
  const clock = await companyClock(tx, companyId, now);
  const at = (day: string) => localMidnight(day, clock.timeZone);
  const recentFrom = addDays(clock.today, -29),
    earlierFrom = addDays(clock.today, -59),
    tomorrow = addDays(clock.today, 1);
  const [recent, earlier] = await Promise.all([
    valuedWork(tx, companyId, at(recentFrom), at(tomorrow), clock.timeZone),
    valuedWork(tx, companyId, at(earlierFrom), at(recentFrom), clock.timeZone),
  ]);
  // Recurring vs one-off: visits by their start date, counted and valued.
  const visits = recent.filter((row) => row.visit);
  const kind = (recurring: boolean) => {
    const rows = visits.filter((row) => row.recurring === recurring);
    return { visits: rows.length, cents: total(rows) };
  };
  const oneOff = kind(false),
    recurring = kind(true);
  // Average job value (a recurring job counts at its contract value).
  const now30 = jobAverages(recent),
    before30 = jobAverages(earlier);
  const withTrend = (key: 'oneOff' | 'recurring'): Average => ({
    ...now30[key],
    previousAverageCents: before30[key].averageCents,
    trendBps:
      now30[key].averageCents === null || before30[key].averageCents === null
        ? null
        : trendBps(now30[key].averageCents!, before30[key].averageCents!),
  });
  // Monthly recurring job value: recurring work completed in the last calendar month (completed per-visit visits and
  // fixed-price invoicing reminders), against the month before.
  const lastMonth = monthFrom(clock.today, -1),
    thisMonth = monthFrom(clock.today, 0),
    monthBefore = monthFrom(clock.today, -2);
  const recurringDone = async (from: string, to: string) =>
    total(
      (await valuedWork(tx, companyId, at(from), at(to), clock.timeZone)).filter(
        (row) => row.recurring && row.completed,
      ),
    );
  const [lastMonthCents, monthBeforeCents] = await Promise.all([
    recurringDone(lastMonth, thisMonth),
    recurringDone(monthBefore, lastMonth),
  ]);
  // The team productivity report for the last 30 days, shown with at least three active users.
  const [activeUsers, productivity] = await Promise.all([
    tx.user.count({ where: { companyId, active: true } }),
    teamProductivityReport(tx, companyId, { from: recentFrom, to: clock.today }),
  ]);
  const top =
    activeUsers >= 3
      ? productivity.rows
          .filter((row) => row.visits > 0)
          .sort((a, b) => b.jobRevenueCents - a.jobRevenueCents || b.visits - a.visits || a.name.localeCompare(b.name))
          .slice(0, 3)
          .map((row) => ({ userId: row.userId, name: row.name, cents: row.jobRevenueCents, visits: row.visits }))
      : [];
  return {
    today: clock.today,
    timeZone: clock.timeZone,
    currency: clock.currency,
    from: recentFrom,
    recurringVsOneOff: {
      oneOff,
      recurring,
      recurringShareBps:
        oneOff.visits + recurring.visits
          ? Math.round((recurring.visits * 10_000) / (oneOff.visits + recurring.visits))
          : null,
    },
    averageJobValue: { oneOff: withTrend('oneOff'), recurring: withTrend('recurring') },
    monthlyRecurringValue: {
      month: lastMonth,
      cents: lastMonthCents,
      previousMonth: monthBefore,
      previousCents: monthBeforeCents,
      trendBps: trendBps(lastMonthCents, monthBeforeCents),
    },
    topPerformers: { activeUsers, shown: activeUsers >= 3, rows: top },
  };
}

export const profitQuery = z.object({ view: z.enum(['COMPLETED', 'ACTIVE']).default('COMPLETED') }).strict();

/**
 * Profit and loss, recent one-off jobs (completed jobs with their profit percentage, or active jobs with their costs
 * so far): the five latest from the last year, from the one-off jobs report. A completed job below the profit margin
 * alert is marked. The caller checks job costing.
 */
export async function insightsProfit(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(profitQuery, query);
  const clock = await companyClock(tx, companyId, now);
  const from = addDays(clock.today, -364);
  const report = await oneOffJobsReport(
    tx,
    companyId,
    { dateField: input.view === 'COMPLETED' ? 'CLOSED' : 'CREATED', from, to: clock.today },
    { costing: true },
    now,
  );
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { profitAlertBps: true } });
  const rows = report.rows
    .filter((row) => (input.view === 'COMPLETED' ? row.status !== 'ACTIVE' : row.status === 'ACTIVE'))
    .sort(
      (a, b) =>
        (input.view === 'COMPLETED'
          ? (b.closedDate ?? '').localeCompare(a.closedDate ?? '')
          : b.createdDate.localeCompare(a.createdDate)) || b.jobNumber - a.jobNumber,
    )
    .slice(0, 5)
    .map((row) => {
      const cost = row.costing!;
      const marginBps = cost.revenueCents > 0 ? Math.round((cost.profitCents * 10_000) / cost.revenueCents) : null;
      return {
        jobId: row.id,
        jobNumber: row.jobNumber,
        title: row.title,
        clientName: row.clientName,
        date: input.view === 'COMPLETED' ? row.closedDate : row.createdDate,
        revenueCents: cost.revenueCents,
        costCents: cost.totalCostCents,
        profitCents: cost.profitCents,
        profitPercent: input.view === 'COMPLETED' ? profitPercent(cost.profitCents, cost.revenueCents) : null,
        alert: input.view === 'COMPLETED' ? profitAlertView(false, marginBps, company.profitAlertBps) : null,
      };
    });
  return {
    view: input.view,
    from,
    today: clock.today,
    currency: clock.currency,
    profitAlertBps: company.profitAlertBps,
    rows,
  };
}
