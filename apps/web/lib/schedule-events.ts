// Events for the whole team on the schedule. Pure helpers; the API checks everything again.
export type TeamEvent = {
  id: string;
  title: string;
  details: string | null;
  startAt: string;
  endAt: string;
  anytime: boolean;
  createdById: string;
};
type Person = { id?: string; role: string; permissions?: { schedule: string } | null } | null | undefined;

const everyones = (user: Person) =>
  !!user &&
  (user.role === 'ADMIN' ||
    (user.role === 'OFFICE' && (!user.permissions || ['EDIT_ALL', 'DELETE_ALL'].includes(user.permissions.schedule))));
/** "Edit their own schedule" or more adds events; field users see them only. */
export const mayAddEvents = (user: Person) =>
  everyones(user) || (!!user && user.role === 'OFFICE' && user.permissions?.schedule === 'EDIT_OWN');
export const mayChangeEvent = (user: Person, event: Pick<TeamEvent, 'createdById'>) =>
  everyones(user) || (mayAddEvents(user) && !!user?.id && event.createdById === user.id);
/** An event whose time has passed is shown greyed out with a check mark. */
export const eventPassed = (event: Pick<TeamEvent, 'endAt'>, now: Date) =>
  new Date(event.endAt).getTime() <= now.getTime();

/** The request body for an event (times are instants already; all day sends its date). */
export function eventBody(fields: {
  title: string;
  details: string;
  allDay: boolean;
  date: string;
  startAt: string;
  endAt: string;
}) {
  return {
    title: fields.title.trim(),
    details: fields.details.trim() || null,
    ...(fields.allDay ? { date: fields.date } : { startAt: fields.startAt, endAt: fields.endAt }),
  };
}
