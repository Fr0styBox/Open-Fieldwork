/**
 * (Track breaks: choose how long the break is, or no reminder; a reminder with two minutes left; the timer shows when
 * the break runs over): the break's countdown on screen. Device push reminders are not built yet; the web app reminds
 * while it is open, and with the browser's notification when the person allows it.
 */
export const breakLengths = [10, 15, 20, 30, 45, 60] as const;
export const REMIND_BEFORE_SECONDS = 120;

export type BreakState =
  { kind: 'none' } | { kind: 'left'; seconds: number; remind: boolean } | { kind: 'over'; seconds: number };

/** A running break's time left (with whether the reminder is due) or how far it has run over. */
export function breakState(
  entry: { categoryCode?: string | null; breakMinutes?: number | null } | null,
  elapsedSeconds: number,
): BreakState {
  if (!entry || entry.categoryCode !== 'BREAK' || !entry.breakMinutes) return { kind: 'none' };
  const left = Math.round(entry.breakMinutes * 60 - elapsedSeconds);
  if (left <= 0) return { kind: 'over', seconds: -left };
  return { kind: 'left', seconds: left, remind: left <= REMIND_BEFORE_SECONDS };
}

/** "12 min left", "1 min left", "Over by 3 min". */
export function breakText(state: BreakState) {
  if (state.kind === 'none') return '';
  const minutes = Math.max(1, Math.ceil(state.seconds / 60));
  return state.kind === 'left' ? `${minutes} min left` : `Over by ${minutes} min`;
}

export const breakLengthLabel = (minutes: number) =>
  minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`;
