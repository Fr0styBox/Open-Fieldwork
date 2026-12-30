// The month grid. Pure date-key arithmetic (no time zones).
const DAY = 86_400_000;
const parse = (key: string) => {
  const [year, month, day] = key.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
};
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The whole weeks that cover the month of `anchorKey` (YYYY-MM-DD), starting on `weekStartsOn` (0 Sunday … 6
 * Saturday): the first day shown, the day after the last one, and each day with whether it belongs to the month.
 */
export function monthGrid(anchorKey: string, weekStartsOn: number) {
  const anchor = new Date(parse(anchorKey));
  const first = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1);
  const last = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0);
  const start = first - ((new Date(first).getUTCDay() - weekStartsOn + 7) % 7) * DAY;
  const end = last + (7 - ((new Date(last).getUTCDay() - weekStartsOn + 7) % 7)) * DAY;
  const days = Array.from({ length: Math.round((end - start) / DAY) }, (_, index) => {
    const ms = start + index * DAY;
    return { key: format(ms), inMonth: new Date(ms).getUTCMonth() === anchor.getUTCMonth() };
  });
  return { start: format(start), end: format(end), days };
}

/** The anchor moved by whole months, kept on the first of the month so short months never skip. */
export function shiftMonth(anchorKey: string, months: number) {
  const anchor = new Date(parse(anchorKey));
  return format(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + months, 1));
}

/** How many entries a month cell lists before "+N more". */
export const MONTH_CELL_LIMIT = 3;
export const moreLabel = (count: number) => (count > MONTH_CELL_LIMIT ? `+${count - MONTH_CELL_LIMIT} more` : null);
