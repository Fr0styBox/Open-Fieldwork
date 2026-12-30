/**
 * Email the assigned team before a timed start. The choices match the server's: none, at start, or 30 minutes, 1, 2,
 * 5 or 24 hours before.
 */
export const teamReminderChoices: { value: number | null; label: string }[] = [
  { value: null, label: 'No team reminder' },
  { value: 0, label: 'At start' },
  { value: 30, label: '30 minutes before' },
  { value: 60, label: '1 hour before' },
  { value: 120, label: '2 hours before' },
  { value: 300, label: '5 hours before' },
  { value: 1440, label: '24 hours before' },
];

/** The chosen reminder in minutes, or null for none. */
export function readTeamReminder(data: FormData): number | null {
  const raw = data.get('teamReminderMinutes');
  if (raw === null || raw === '') return null;
  const minutes = Number(raw);
  return teamReminderChoices.some((choice) => choice.value === minutes) ? minutes : null;
}

/** What to send: nothing when the field is not on the form (or, when editing, unchanged), else the chosen value. */
export function teamReminderBody(data: FormData, current?: number | null): { teamReminderMinutes?: number | null } {
  if (!data.has('teamReminderMinutes')) return {};
  const chosen = readTeamReminder(data);
  return current !== undefined && (current ?? null) === chosen ? {} : { teamReminderMinutes: chosen };
}

/** "Team reminder: 1 hour before", or null when there is none. */
export function teamReminderSummary(minutes: number | null | undefined) {
  const choice =
    minutes === null || minutes === undefined ? null : teamReminderChoices.find((item) => item.value === minutes);
  return choice ? `Team reminder: ${choice.label.toLowerCase()}` : null;
}
