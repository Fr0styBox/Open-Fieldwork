import { addDays } from '../time/time-policy';
import { GroupBy, MAX_DAY_POINTS, MAX_WEEK_POINTS, weekStart } from '../time/timesheet-chart';

/**
 * Totals on a date axis by day or by week, and the same as running totals. It draws the overview's own three figures:
 * paid or deposited, refunded and invoiced, each on its entry date. Weeks start on the company's week start and are
 * labelled by their first day.
 */
export type TransactionChartRow = { date: string; kind: string; cents: number };
export type TransactionChartPoint = {
  start: string;
  paidCents: number;
  refundedCents: number;
  invoicedCents: number;
  cumulativePaidCents: number;
  cumulativeRefundedCents: number;
  cumulativeInvoicedCents: number;
};

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const seriesOf = (kind: string) => (kind === 'INVOICE' ? 'invoiced' : kind === 'REFUND' ? 'refunded' : 'paid');

export function transactionChart(
  rows: TransactionChartRow[],
  range: { from: string | null; to: string | null },
  requested: GroupBy,
  weekStartsOn: number,
) {
  const dates = rows.map((row) => row.date).sort();
  const from = range.from ?? dates[0] ?? null,
    to = range.to ?? dates.at(-1) ?? null;
  if (!from || !to) return { groupBy: requested, regrouped: false, omitted: 0, points: [] as TransactionChartPoint[] };
  // A long range by day becomes weeks, so the chart stays readable (as the timesheet chart).
  const groupBy: GroupBy = requested === 'day' && daysBetween(from, to) + 1 > MAX_DAY_POINTS ? 'week' : requested;
  const bucketOf = (date: string) => (groupBy === 'day' ? date : weekStart(date, weekStartsOn));
  const step = groupBy === 'day' ? 1 : 7;
  const sums = new Map<string, { paid: number; refunded: number; invoiced: number }>();
  for (let start = bucketOf(from); start <= to; start = addDays(start, step))
    sums.set(start, { paid: 0, refunded: 0, invoiced: 0 });
  for (const row of rows) {
    const bucket = sums.get(bucketOf(row.date));
    if (bucket) bucket[seriesOf(row.kind)] += row.cents;
  }
  let paid = 0,
    refunded = 0,
    invoiced = 0;
  const all = [...sums.entries()].map(([start, sum]) => {
    paid += sum.paid;
    refunded += sum.refunded;
    invoiced += sum.invoiced;
    return {
      start,
      paidCents: sum.paid,
      refundedCents: sum.refunded,
      invoicedCents: sum.invoiced,
      cumulativePaidCents: paid,
      cumulativeRefundedCents: refunded,
      cumulativeInvoicedCents: invoiced,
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
