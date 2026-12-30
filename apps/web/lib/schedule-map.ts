/**
 * The points of the schedule's map drawer. Open Fieldwork has no calendar colours, so each team member in view gets a
 * colour from a fixed palette in name order (our own choice); unassigned work is grey and unscheduled visits amber.
 */
type Pinned =
  { latitude?: number | null; longitude?: number | null; locationSource?: string | null } | null | undefined;
type Person = { id: string; name: string };
export type MapVisit = {
  id: string;
  jobId?: string;
  startAt: string | null;
  anytime?: boolean;
  status: string;
  job?: { title?: string; client?: { name?: string } | null; property?: Pinned & { address?: string | null } } | null;
  assignments?: { userId?: string; user: Person }[];
};
export type MapAssessment = {
  id: string;
  requestId?: string;
  startAt: string | null;
  anytime?: boolean;
  status: string;
  request?: {
    title?: string;
    client?: { name?: string } | null;
    property?: Pinned & { address?: string | null };
  } | null;
  assignments?: { userId?: string; user: Person }[];
};
export type ScheduleMapPoint = {
  id: string;
  kind: 'visit' | 'assessment' | 'unscheduled';
  recordId: string;
  latitude: number;
  longitude: number;
  label: string;
  color: string;
  who: string;
  href: string | null;
};

export const PALETTE = ['#2f7d4a', '#2b6cb0', '#b7461f', '#7b4bb8', '#0f7c86', '#a8326b', '#6b7d1f', '#8a5a14'];
export const UNASSIGNED = '#7b8572';
export const UNSCHEDULED = '#c98a12';

const pinOf = (property: Pinned) =>
  property &&
  typeof property.latitude === 'number' &&
  typeof property.longitude === 'number' &&
  (property.locationSource === 'MANUAL' || property.locationSource === 'GEOCODED')
    ? { latitude: property.latitude, longitude: property.longitude }
    : null;
const firstPerson = (assignments?: { user: Person }[]) =>
  [...(assignments ?? [])]
    .map((row) => row.user)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0] ?? null;

/**
 * Everything to draw: points (cancelled work left out), how many appointments have no pin, and the legend. `when`
 * formats an appointment's time for its label.
 */
export function scheduleMap(
  { visits, assessments, unscheduled }: { visits: MapVisit[]; assessments: MapAssessment[]; unscheduled: MapVisit[] },
  when: (startAt: string, anytime: boolean) => string,
) {
  const live = <T extends { status: string }>(rows: T[]) => rows.filter((row) => row.status !== 'CANCELLED');
  const dated = live(visits).filter((visit) => visit.startAt),
    booked = live(assessments).filter((assessment) => assessment.startAt),
    waiting = live(unscheduled).filter((visit) => !visit.startAt);
  const people = [
    ...new Map(
      [...dated, ...booked]
        .map((row) => firstPerson(row.assignments))
        .filter((person): person is Person => !!person)
        .map((person) => [person.id, person]),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const colorOf = (person: Person | null) =>
    person ? PALETTE[people.findIndex((row) => row.id === person.id) % PALETTE.length] : UNASSIGNED;
  const points: ScheduleMapPoint[] = [];
  let missing = 0;
  const add = (
    kind: ScheduleMapPoint['kind'],
    record: MapVisit | MapAssessment,
    title: string | undefined,
    client: string | undefined,
    property: Pinned,
  ) => {
    const pin = pinOf(property);
    if (!pin) {
      missing++;
      return;
    }
    const person = kind === 'unscheduled' ? null : firstPerson(record.assignments);
    const time = record.startAt ? when(record.startAt, !!record.anytime) : 'Unscheduled';
    const label = [time, title || (kind === 'assessment' ? 'Assessment' : 'Visit'), client].filter(Boolean).join(' · ');
    // The job of a visit, the request of an assessment.
    const parent = kind === 'assessment' ? (record as MapAssessment).requestId : (record as MapVisit).jobId;
    const href = parent ? `/${kind === 'assessment' ? 'requests' : 'jobs'}/${parent}` : null;
    points.push({
      id: `${kind}-${record.id}`,
      kind,
      recordId: record.id,
      ...pin,
      label,
      color: kind === 'unscheduled' ? UNSCHEDULED : colorOf(person),
      who: person?.name ?? (kind === 'unscheduled' ? 'Unscheduled' : 'Unassigned'),
      href,
    });
  };
  for (const visit of dated) add('visit', visit, visit.job?.title, visit.job?.client?.name, visit.job?.property);
  for (const assessment of booked)
    add(
      'assessment',
      assessment,
      assessment.request?.title ? `Assessment: ${assessment.request.title}` : undefined,
      assessment.request?.client?.name,
      assessment.request?.property,
    );
  for (const visit of waiting)
    add('unscheduled', visit, visit.job?.title, visit.job?.client?.name, visit.job?.property);
  points.sort((a, b) => (a.kind === 'unscheduled' ? 1 : 0) - (b.kind === 'unscheduled' ? 1 : 0));
  const legend = [
    ...people
      .map((person) => ({ name: person.name, color: colorOf(person) }))
      .filter((row) =>
        points.some((point) => point.kind !== 'unscheduled' && point.color === row.color && point.who === row.name),
      ),
    ...(points.some((point) => point.who === 'Unassigned') ? [{ name: 'Unassigned', color: UNASSIGNED }] : []),
    ...(points.some((point) => point.kind === 'unscheduled') ? [{ name: 'Unscheduled', color: UNSCHEDULED }] : []),
  ];
  return { points, missing, legend };
}
