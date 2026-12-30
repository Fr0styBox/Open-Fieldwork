/**
 * The report's chart of the value issued and the payments collected by week, with each payment in its invoice's
 * issued week. The API sums the weeks; these helpers only present them.
 */
export type InvoiceWeek = { start: string; count: number; issuedCents: number; collectedCents: number };
export type InvoiceWeekly = { weekStartsOn: number; weeks: InvoiceWeek[]; omittedWeeks: number };

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A week's first day as "Oct 12". */
export const weekLabel = (start: string) => `${months[Number(start.slice(5, 7)) - 1]} ${Number(start.slice(8, 10))}`;

/** About eight evenly spaced axis labels, counted back from the latest week so it is always labelled. */
export function labelledWeek(index: number, count: number) {
  const step = Math.max(1, Math.ceil(count / 8));
  return (count - 1 - index) % step === 0;
}

/** Each charted week with invoices, for screen readers (empty weeks are left out of the description). */
export function weeklyDescription(weekly: InvoiceWeekly, format: (cents: number) => string) {
  const busy = weekly.weeks.filter((week) => week.count > 0);
  if (!busy.length) return 'No invoices were issued in these weeks.';
  return busy
    .map(
      (week) =>
        `Week of ${weekLabel(week.start)}: ${format(week.issuedCents)} issued, ${format(week.collectedCents)} collected`,
    )
    .join('; ');
}
