/**
 * The monthly conversion rate and the values sent and converted each month. The API sums the months; these helpers
 * only present them.
 */
export type QuoteMonth = {
  month: string;
  sentCount: number;
  sentCents: number;
  convertedCount: number;
  convertedCents: number;
  ratePercent: number | null;
};
export type QuoteMonthly = { months: QuoteMonth[]; omittedMonths: number };

const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Oct", or "Oct 2026" with the year. */
export const monthLabel = (month: string, withYear = false) =>
  `${names[Number(month.slice(5, 7)) - 1]}${withYear ? ` ${month.slice(0, 4)}` : ''}`;
/** The axis shows the year on January and on the first month. */
export const axisMonth = (month: string, index: number) => monthLabel(month, index === 0 || month.endsWith('-01'));
/** A month's rate as "40%", or "No quotes sent" when none was sent (conversions alone give no rate). */
export const rateLabel = (row: QuoteMonth) =>
  row.ratePercent === null ? 'No quotes sent' : `${row.ratePercent}% converted`;

/** Each charted month with activity, for screen readers. */
export function monthlyDescription(monthly: QuoteMonthly, format: (cents: number) => string) {
  const busy = monthly.months.filter((row) => row.sentCount || row.convertedCount);
  if (!busy.length) return 'No quotes were sent or converted in these months.';
  return busy
    .map(
      (row) =>
        `${monthLabel(row.month, true)}: ${row.sentCount} sent (${format(row.sentCents)}), ${row.convertedCount} converted (${format(row.convertedCents)}), ${rateLabel(row)}`,
    )
    .join('; ');
}
