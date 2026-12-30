/**
 * Categories and breaks. The icon set is fixed; the API accepts the same keys.
 */
export const categoryIcons = [
  ['briefcase', 'Briefcase'],
  ['wrench', 'Wrench'],
  ['truck', 'Truck'],
  ['package', 'Package'],
  ['phone', 'Phone'],
  ['clipboard', 'Clipboard'],
  ['leaf', 'Leaf'],
  ['hammer', 'Hammer'],
  ['coffee', 'Coffee'],
  ['users', 'People'],
  ['droplets', 'Water'],
  ['sprout', 'Seedling'],
] as const;
export type CategoryIconKey = (typeof categoryIcons)[number][0];
export const isCategoryIcon = (value: unknown): value is CategoryIconKey =>
  categoryIcons.some(([key]) => key === value);
export const MAX_CATEGORY_DESCRIPTION = 200;

/** The hint under the activity choice: the activity's description, then whether its time is paid. */
export function activityHint(category?: { payable: boolean; description?: string | null }) {
  const pay =
    category?.payable === false
      ? 'Unpaid activity. This time is excluded from payable totals.'
      : 'This activity contributes to payable time.';
  return category?.description ? `${category.description} · ${pay}` : pay;
}
