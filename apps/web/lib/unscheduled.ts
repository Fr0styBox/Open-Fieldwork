// (New Schedule "Unscheduled visits": a drawer of job visits without a date or time, with a sort dropdown
// for date, client name, value, or a custom manual order). Pure helpers for the drawer.

export type UnscheduledSort = 'added' | 'client' | 'value' | 'manual';
export const unscheduledSorts: { value: UnscheduledSort; label: string }[] = [
  { value: 'added', label: 'Date added' },
  { value: 'client', label: 'Client name' },
  { value: 'value', label: 'Value' },
  { value: 'manual', label: 'Manual order' },
];
export type QueueVisit = {
  id: string;
  createdAt?: string;
  queuePosition?: number | null;
  job?: { title?: string; client?: { name?: string } | null; totalCents?: number } | null;
};

const added = (a: QueueVisit, b: QueueVisit) =>
  (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id);
/**
 * The drawer's order. Date added is oldest first; client names ignore case and accents; value is the job's total,
 * highest first (jobs without a visible total last); manual order follows the company's saved order, with visits
 * never placed in it after the placed ones, oldest first.
 */
export function sortUnscheduled<T extends QueueVisit>(visits: T[], sort: UnscheduledSort): T[] {
  const rows = [...visits];
  if (sort === 'client')
    return rows.sort(
      (a, b) =>
        (a.job?.client?.name ?? '').localeCompare(b.job?.client?.name ?? '', undefined, { sensitivity: 'base' }) ||
        added(a, b),
    );
  if (sort === 'value')
    return rows.sort((a, b) => (b.job?.totalCents ?? -1) - (a.job?.totalCents ?? -1) || added(a, b));
  if (sort === 'manual')
    return rows.sort(
      (a, b) =>
        (a.queuePosition ?? Number.MAX_SAFE_INTEGER) - (b.queuePosition ?? Number.MAX_SAFE_INTEGER) || added(a, b),
    );
  return rows.sort(added);
}
/** Moves one visit up (-1) or down (+1) in the manual order; at either end nothing changes. */
export function moveBy(ids: string[], id: string, offset: number) {
  const from = ids.indexOf(id),
    to = from + offset;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}
/** Drops a dragged visit where another one is: it takes that place and the rest shift. */
export function moveTo(ids: string[], id: string, target: string) {
  const from = ids.indexOf(id),
    to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}
export const isUnscheduledSort = (value: unknown): value is UnscheduledSort =>
  unscheduledSorts.some((sort) => sort.value === value);
