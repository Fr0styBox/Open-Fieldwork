/**
 * Two lines of hours, Created and Approved, by day or week; Cumulative shows the running totals. The API groups the
 * hours; this lays them out for a small SVG chart.
 */
export type TimesheetChartPoint = {
  start: string;
  createdHours: number;
  approvedHours: number;
  cumulativeCreatedHours: number;
  cumulativeApprovedHours: number;
};
export type TimesheetChartData = {
  groupBy: 'day' | 'week';
  regrouped: boolean;
  omitted: number;
  points: TimesheetChartPoint[];
};
export type ChartView = 'list' | 'growth' | 'cumulative';

/** A round top for the hours axis (at least 1): 1, 2, 5 or 10 times a power of ten. */
export function niceMax(value: number) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((step) => step * power).find((top) => top >= value) ?? 10 * power;
}

/** The two series for a view, as SVG polyline points in a `width` × `height` box, with the axis top. */
export function chartLines(
  points: TimesheetChartPoint[],
  view: Exclude<ChartView, 'list'>,
  width: number,
  height: number,
) {
  const created = points.map((point) => (view === 'cumulative' ? point.cumulativeCreatedHours : point.createdHours));
  const approved = points.map((point) => (view === 'cumulative' ? point.cumulativeApprovedHours : point.approvedHours));
  const top = niceMax(Math.max(0, ...created, ...approved));
  const x = (index: number) => (points.length <= 1 ? width / 2 : (index * width) / (points.length - 1));
  const y = (value: number) => height - (value / top) * height;
  const line = (values: number[]) => values.map((value, index) => `${round(x(index))},${round(y(value))}`).join(' ');
  return { top, created: line(created), approved: line(approved), createdValues: created, approvedValues: approved };
}
const round = (value: number) => Math.round(value * 10) / 10;

/** Up to `count` evenly spaced labels along the axis (indexes into the points). */
export function labelIndexes(length: number, count = 7) {
  if (length <= count) return [...Array(length).keys()];
  const step = (length - 1) / (count - 1);
  return [...new Set([...Array(count).keys()].map((index) => Math.round(index * step)))];
}

/** In words, for screen readers: the hours over the range, and for Growth the busiest day or week. */
export function chartDescription(chart: TimesheetChartData, view: Exclude<ChartView, 'list'>) {
  if (!chart.points.length) return 'No finished time in this period.';
  const per = chart.groupBy === 'week' ? 'week' : 'day';
  const created = chart.points.reduce((sum, point) => sum + point.createdHours, 0),
    approved = chart.points.reduce((sum, point) => sum + point.approvedHours, 0);
  const most = chart.points.reduce(
    (best, point) => (point.createdHours > best.createdHours ? point : best),
    chart.points[0],
  );
  const total = `${fixed(created)} hours created and ${fixed(approved)} approved over ${chart.points.length} ${per === 'week' ? 'weeks' : 'days'}`;
  return view === 'cumulative'
    ? `Running totals: ${total}.`
    : `${total}; the busiest ${per} began ${most.start} with ${fixed(most.createdHours)} hours.`;
}
const fixed = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
