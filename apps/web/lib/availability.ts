/**
 * Words for free times and for whether a chosen time fits each person. The API decides
 * (POST /schedule/find-a-time and /schedule/feasibility); this only presents its answers.
 */
export type DriveState = 'ON' | 'OFF' | 'NO_PROPERTY' | 'NO_PIN' | 'UNAVAILABLE' | 'PARTIAL';
export type Leg = { id: string; title: string; seconds: number | null; gapSeconds: number } | null;
export type SlotMember = {
  id: string;
  name: string;
  driveSeconds: number | null;
  previous: Leg;
  next: Leg;
  best: boolean;
};
export type FoundDay = {
  date: string;
  members: { id: string; name: string; hours: { startAt: string; endAt: string } | null }[];
  slots: { startAt: string; endAt: string; members: SlotMember[] }[];
};
export type FindAnswer = { timeZone: string; driveTimes: DriveState; days: FoundDay[] };
export type FitStatus = 'AVAILABLE' | 'UNAVAILABLE' | 'UNFEASIBLE';
export type MemberFit = {
  id: string;
  name: string;
  status: FitStatus;
  reason?: 'NO_HOURS' | 'OUTSIDE_HOURS' | 'CONFLICT' | 'DRIVE_FROM' | 'DRIVE_TO';
  conflict?: { id: string; title: string };
  previous: Leg;
  next: Leg;
  driveSeconds: number | null;
};

/** "about 43 min", "about 1 h 5 min"; rounded up to the minute, as a travel estimate. */
export function minutesText(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes < 60
    ? `about ${minutes} min`
    : `about ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}
const gapText = (seconds: number) => (seconds <= 0 ? 'no time' : `${Math.round(seconds / 60)} min`);

/** Why drive time is or is not part of the answer; null when it is. */
export function driveNote(state: DriveState, provider: 'google' | 'fake' | 'off' | undefined) {
  switch (state) {
    case 'ON':
      return provider === 'fake' ? 'Drive times are test estimates (made up, not real routes).' : null;
    case 'PARTIAL':
      return 'Drive times cover the 25 nearest-listed places only; others are left out.';
    case 'OFF':
      return 'Maps are not set up, so drive time is not counted.';
    case 'NO_PROPERTY':
      return 'Choose a job with a property to count drive time.';
    case 'NO_PIN':
      return 'This property has no pin yet, so drive time is not counted.';
    case 'UNAVAILABLE':
      return 'Drive times could not be worked out just now, so only the clock counts.';
  }
}

/** One person's fit for the chosen time, in a line; null when they are free with nothing to say. */
export function fitText(fit: MemberFit) {
  const leg = (label: 'from' | 'to', row: Leg) =>
    row && row.seconds !== null
      ? `${minutesText(row.seconds)} drive ${label} ${row.title}, ${gapText(row.gapSeconds)} between them`
      : null;
  if (fit.status === 'UNAVAILABLE') {
    if (fit.reason === 'CONFLICT')
      return `${fit.name}: unavailable, ${fit.conflict?.title ?? 'other work'} at this time`;
    if (fit.reason === 'NO_HOURS') return `${fit.name}: unavailable, no working hours this day`;
    return `${fit.name}: unavailable, outside their working hours`;
  }
  if (fit.status === 'UNFEASIBLE')
    return `${fit.name}: unfeasible, ${fit.reason === 'DRIVE_TO' ? leg('to', fit.next) : leg('from', fit.previous)}`;
  const legs = [leg('from', fit.previous), leg('to', fit.next)].filter(Boolean);
  return legs.length ? `${fit.name}: available, ${legs.join('; ')}` : null;
}

/** The range of drive times across the people free at a time ("12–43 min"), for a slot's corner. */
export function driveRange(members: SlotMember[]) {
  const known = members.map((row) => row.driveSeconds).filter((value): value is number => value !== null);
  if (!known.length) return null;
  const low = Math.ceil(Math.min(...known) / 60),
    high = Math.ceil(Math.max(...known) / 60);
  return low === high ? `${low} min drive` : `${low}–${high} min drive`;
}

/** The appointment's length from typed start and end ("YYYY-MM-DDTHH:mm"), in minutes; null when they do not make one. */
export function typedMinutes(start: string, end: string) {
  const typed = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (!typed.test(start) || !typed.test(end)) return null;
  const a = Date.parse(`${start}:00Z`),
    b = Date.parse(`${end}:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  return Math.round((b - a) / 60_000);
}
