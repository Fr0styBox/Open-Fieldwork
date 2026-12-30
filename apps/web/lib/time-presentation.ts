/** Calendar navigation uses date-only values; API timestamps use the company zone. */
export function shiftDate(day: string, amount: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function dateLabel(day: string, options?: Intl.DateTimeFormatOptions) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...options,
    timeZone: 'UTC',
  });
}

export function durationLabel(seconds: number, showSeconds = false) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return showSeconds
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
    : `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/** Interpolate a server snapshot for display only. The API determines saved duration. */
export function elapsedSinceSnapshot(serverSeconds: number, receivedAt: number, now: number) {
  return Math.max(0, Math.floor(serverSeconds + Math.max(0, now - receivedAt) / 1000));
}

/** Browsers may omit :00 seconds from datetime-local values. Keep an unchanged instant exact. */
export function timestampFromInput(
  input: string,
  previousInput: string | undefined,
  previousTimestamp: string | undefined,
  toIso: (input: string) => string,
) {
  const normalize = (value: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value);
  if (previousTimestamp && previousInput && normalize(input) === normalize(previousInput)) return previousTimestamp;
  return toIso(input);
}

/** Form feedback only; the API validates interval, overlap and authorization rules. */
export function validEntryRange(startedAt: string, endedAt: string, source: 'MANUAL' | 'TIMER' = 'MANUAL') {
  const start = Date.parse(startedAt),
    end = Date.parse(endedAt);
  return Number.isFinite(start) && Number.isFinite(end) && (end > start || (source === 'TIMER' && end === start));
}
