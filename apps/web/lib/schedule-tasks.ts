// Schedule tasks on the web. Pure helpers; the API decides and checks everything again.
export type TeamTask = {
  id: string;
  title: string;
  instructions: string | null;
  startAt: string;
  endAt: string;
  anytime: boolean;
  seriesId: string | null;
  teamReminderMinutes: number | null;
  completedAt: string | null;
  client: { id: string; name: string } | null;
  assignees: { id: string; name: string }[];
};
export type TaskRepeat = 'NONE' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
export const taskRepeats: [TaskRepeat, string][] = [
  ['NONE', 'Does not repeat'],
  ['WEEKLY', 'Every week'],
  ['BIWEEKLY', 'Every two weeks'],
  ['MONTHLY', 'Every month'],
];
type Person = { id?: string; role: string; permissions?: { schedule: string } | null } | null | undefined;

/** The request body for a new task (times are instants already; an all-day task sends its date). */
export function taskBody(fields: {
  title: string;
  instructions: string;
  clientId: string;
  allDay: boolean;
  date: string;
  startAt: string;
  endAt: string;
  assignedUserIds: string[];
  repeat: TaskRepeat;
  occurrences: number;
  emailTeam: boolean;
  teamReminderMinutes: number | null;
}) {
  return {
    title: fields.title.trim(),
    instructions: fields.instructions.trim() || null,
    clientId: fields.clientId || null,
    ...(fields.allDay ? { date: fields.date } : { startAt: fields.startAt, endAt: fields.endAt }),
    assignedUserIds: Array.from(new Set(fields.assignedUserIds)),
    ...(fields.repeat !== 'NONE' ? { repeat: { frequency: fields.repeat, occurrences: fields.occurrences } } : {}),
    ...(fields.emailTeam && fields.assignedUserIds.length ? { emailTeam: true } : {}),
    ...(!fields.allDay && fields.teamReminderMinutes !== null
      ? { teamReminderMinutes: fields.teamReminderMinutes }
      : {}),
  };
}

const everyones = (user: Person) =>
  !!user &&
  (user.role === 'ADMIN' ||
    (user.role === 'OFFICE' && (!user.permissions || ['EDIT_ALL', 'DELETE_ALL'].includes(user.permissions.schedule))));
const ownOnly = (user: Person) => !!user && user.role === 'OFFICE' && user.permissions?.schedule === 'EDIT_OWN';
const onlyMine = (user: Person, task: Pick<TeamTask, 'assignees'>) =>
  !!user?.id && task.assignees.length === 1 && task.assignees[0].id === user.id;
/** Adding tasks at all: everyone's schedule, or their own (assigned to themselves). Field users do not add tasks. */
export const mayAddTasks = (user: Person) => everyones(user) || ownOnly(user);
export const mayEditTask = (user: Person, task: Pick<TeamTask, 'assignees'>) =>
  everyones(user) || (ownOnly(user) && onlyMine(user, task));
export const mayDeleteTask = (user: Person, task: Pick<TeamTask, 'assignees'>) =>
  !!user &&
  (user.role === 'ADMIN' ||
    (user.role === 'OFFICE' && (!user.permissions || user.permissions.schedule === 'DELETE_ALL')) ||
    (ownOnly(user) && onlyMine(user, task)));
export const mayCompleteTask = (user: Person, task: Pick<TeamTask, 'assignees'>) =>
  !!user?.id && (task.assignees.some((person) => person.id === user.id) || everyones(user));
/** "Asha Rao, Ben Ode" or "Unassigned". */
export const assigneeNames = (task: Pick<TeamTask, 'assignees'>) =>
  task.assignees.map((person) => person.name).join(', ') || 'Unassigned';
