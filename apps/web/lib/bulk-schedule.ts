// Pure helpers for choosing several appointments on the
// schedule and moving them to one day or the unscheduled list and/or giving them a new team.
export type Selection = { visits: string[]; assessments: string[] };
export type BulkChoice = { move: 'keep' | 'date' | 'unscheduled'; date: string; reassign: boolean; userIds: string[] };
export type BulkResult = { visits: string[]; assessments: string[]; unchanged: number };
export const MAX_BULK_APPOINTMENTS = 100;
export const emptySelection: Selection = { visits: [], assessments: [] };
export const noChoice: BulkChoice = { move: 'keep', date: '', reassign: false, userIds: [] };

/** Adds the appointment, or takes it out when it was already chosen. */
export function toggleSelection(selection: Selection, kind: 'visit' | 'assessment', id: string): Selection {
  const key = kind === 'visit' ? 'visits' : 'assessments';
  const list = selection[key];
  return { ...selection, [key]: list.includes(id) ? list.filter((item) => item !== id) : [...list, id] };
}
export const selectedCount = (selection: Selection) => selection.visits.length + selection.assessments.length;
export const isSelected = (selection: Selection, kind: 'visit' | 'assessment', id: string) =>
  (kind === 'visit' ? selection.visits : selection.assessments).includes(id);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** "2 visits and 1 assessment selected", or what to do first. */
export function selectionLabel(selection: Selection) {
  const parts = [
    selection.visits.length ? plural(selection.visits.length, 'visit', 'visits') : '',
    selection.assessments.length ? plural(selection.assessments.length, 'assessment', 'assessments') : '',
  ].filter(Boolean);
  return parts.length ? `${parts.join(' and ')} selected` : 'Choose scheduled visits and assessments on the schedule';
}

/** The request for the chosen appointments and changes, or the reason it cannot be sent yet. */
export function bulkRequest(selection: Selection, choice: BulkChoice, today: string) {
  const count = selectedCount(selection);
  if (!count) return { error: 'Choose at least one appointment.' } as const;
  if (count > MAX_BULK_APPOINTMENTS) return { error: `Choose at most ${MAX_BULK_APPOINTMENTS} appointments.` } as const;
  if (choice.move === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(choice.date))
    return { error: 'Choose the day to move them to.' } as const;
  if (choice.move === 'date' && choice.date < today)
    return { error: 'Appointments move to today or a later day.' } as const;
  if (choice.move === 'keep' && !choice.reassign) return { error: 'Choose a new day or a new team.' } as const;
  if (choice.reassign && !choice.userIds.length) return { error: 'Choose at least one team member.' } as const;
  return {
    body: {
      visitIds: selection.visits,
      assessmentIds: selection.assessments,
      ...(choice.move === 'date'
        ? { date: choice.date }
        : choice.move === 'unscheduled'
          ? { unschedule: true as const }
          : {}),
      ...(choice.reassign ? { assignedUserIds: choice.userIds } : {}),
    },
  } as const;
}

/** What the schedule says after the change. */
export function bulkDoneMessage(result: BulkResult) {
  const changed = result.visits.length + result.assessments.length;
  if (!changed) return 'Nothing changed: the appointments already had that day and team.';
  const done = `Updated ${plural(changed, 'appointment', 'appointments')}.`;
  return result.unchanged
    ? `${done} ${plural(result.unchanged, 'other was', 'others were')} already up to date.`
    : done;
}
