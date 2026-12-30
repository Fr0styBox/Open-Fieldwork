// How the Move dates dialog works. Pure helpers; the API decides.
export type MoveRow = { visitId: string; from: string; to: string };

const day = (value: string) => Date.parse(`${value}T00:00:00Z`);
export const validDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(day(value)) &&
  new Date(day(value)).toISOString().slice(0, 10) === value;

/** Whole days from one local date to another. */
export const dayDifference = (from: string, to: string) => Math.round((day(to) - day(from)) / 86400000);

/** A local date moved by whole days. */
export function shiftDate(value: string, days: number) {
  const date = new Date(day(value));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Only scheduled visits with a date can be moved; started, finished and unscheduled ones cannot. */
export const movable = (visit: { status: string; startAt: string | null }) =>
  visit.status === 'SCHEDULED' && !!visit.startAt;

/** After the first visit's date changes, every selected visit can move by the same number of days. */
export const shiftAll = (rows: MoveRow[], days: number): MoveRow[] =>
  rows.map((row) => ({ ...row, to: shiftDate(row.from, days) }));

/** "3 days later", "1 day earlier". */
export const offsetLabel = (days: number) =>
  `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ${days >= 0 ? 'later' : 'earlier'}`;

/** What stops the move: an empty or past date, or nothing changed. */
export function moveProblems(rows: MoveRow[], today: string): string[] {
  if (rows.some((row) => !validDate(row.to))) return ['Pick a date for each visit.'];
  if (rows.some((row) => row.to !== row.from && row.to < today)) return ['Visits move to today or a later day.'];
  if (rows.every((row) => row.to === row.from)) return ['Change at least one date.'];
  return [];
}

/** The request body: only the visits whose date changed. */
export const movePayload = (rows: MoveRow[]) => ({
  moves: rows.filter((row) => row.to !== row.from).map((row) => ({ visitId: row.visitId, date: row.to })),
});
