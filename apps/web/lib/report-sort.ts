// Pure helpers for sorting a report table in the
// browser. The first click sorts a column ascending, the next descending; empty values stay last either way.
export type SortState = { key: string; direction: 'asc' | 'desc' } | null;
type Value = string | number | null | undefined;

export const nextSort = (current: SortState, key: string): SortState =>
  current?.key === key ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: 'asc' };
export const ariaSort = (sort: SortState, key: string): 'ascending' | 'descending' | 'none' =>
  sort?.key === key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none';

const empty = (value: Value) => value === null || value === undefined || value === '';
/** The rows in the chosen order (a stable sort; numbers by value, text by natural order ignoring case), or as given. */
export function sortRows<T>(rows: T[], sort: SortState, value: (row: T, key: string) => Value) {
  if (!sort) return rows;
  const factor = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: value(row, sort.key) }))
    .sort((a, b) => {
      if (empty(a.value) || empty(b.value))
        return empty(a.value) && empty(b.value) ? a.index - b.index : empty(a.value) ? 1 : -1;
      const compared =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value), undefined, { numeric: true, sensitivity: 'base' });
      return compared * factor || a.index - b.index;
    })
    .map((item) => item.row);
}
