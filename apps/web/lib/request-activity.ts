// How the request activity feed reads. Pure helpers; formatting functions are passed in.
export type ActivityValue = string | string[] | { anytime: string } | { startAt: string; endAt: string } | null;
export type ActivityChange = { field: string; before: ActivityValue; after: ActivityValue };
export type ActivityType = 'created' | 'updated' | 'deleted';
export type ActivityEntry = {
  id: string;
  at: string;
  action: string;
  subject: 'request' | 'assessment' | 'note';
  type: ActivityType;
  summary: string;
  actor: { id: string; name: string } | null;
  by: string;
  changes: ActivityChange[];
  notes: string[];
};
export type ActivityFeed = { actors: { id: string; name: string }[]; items: ActivityEntry[] };
export type ActivityFilters = { actorId?: string; type?: string; from?: string; to?: string };
/** `day` formats a YYYY-MM-DD date; `dateTime` formats an instant (date and time); `time` only its time. */
export type ActivityFormat = {
  day: (value: string) => string;
  dateTime: (value: string) => string;
  time: (value: string) => string;
};

export const activityTypeLabels: Record<ActivityType, string> = {
  created: 'Created',
  updated: 'Updated',
  deleted: 'Deleted',
};
export const requestStatusLabels: Record<string, string> = {
  NEW: 'New',
  ASSESSMENT: 'Assessment scheduled',
  ASSESSMENT_COMPLETED: 'Assessment completed',
  CONVERTED: 'Converted',
  ARCHIVED: 'Archived',
};
export const assessmentStatusLabels: Record<string, string> = {
  SCHEDULED: 'Scheduled',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};
const fieldLabels: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  property: 'Property',
  requestedAt: 'Requested service date',
  requestStatus: 'Request status',
  schedule: 'Schedule',
  assignees: 'Team',
  instructions: 'Instructions',
  teamReminder: 'Team reminder',
  quote: 'Quote',
  job: 'Job',
  note: 'Note',
  noteLinked: 'Related work',
  notePinned: 'Pin',
};

/** The field's name in the feed; an assessment's own status reads "Assessment status". */
export function changeLabel(change: Pick<ActivityChange, 'field'>, subject: ActivityEntry['subject']) {
  if (change.field === 'status') return subject === 'assessment' ? 'Assessment status' : 'Status';
  return fieldLabels[change.field] ?? change.field.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

/** True for a side with no value (it reads None, Not scheduled or Unassigned). */
export const isEmptyValue = (value: ActivityValue | undefined): value is null | undefined | '' | [] =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);

/** One side of a change as text; an empty side reads None (Not scheduled for a schedule, Unassigned for a team). */
export function activityValue(
  change: Pick<ActivityChange, 'field'>,
  subject: ActivityEntry['subject'],
  value: ActivityValue,
  format: ActivityFormat,
): string {
  if (isEmptyValue(value))
    return change.field === 'schedule' ? 'Not scheduled' : change.field === 'assignees' ? 'Unassigned' : 'None';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object')
    return 'anytime' in value
      ? `${format.day(value.anytime)} · Anytime`
      : `${format.dateTime(value.startAt)} – ${format.time(value.endAt)}`;
  if (change.field === 'requestStatus' || (change.field === 'status' && subject === 'request'))
    return requestStatusLabels[value] ?? value;
  if (change.field === 'status') return assessmentStatusLabels[value] ?? value;
  if (change.field === 'requestedAt') return format.day(value);
  return value;
}

/** The feed's query string; empty filters are left out. */
export function activityQuery(filters: ActivityFilters) {
  const params = Object.entries(filters)
    .filter(([, value]) => !!value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`);
  return params.length ? `?${params.join('&')}` : '';
}

/** A date range must run forwards; returns the problem, or null. */
export function rangeProblem(filters: ActivityFilters) {
  return filters.from && filters.to && filters.from > filters.to ? 'The start date is after the end date.' : null;
}
