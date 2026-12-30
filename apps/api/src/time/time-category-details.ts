import { z } from 'zod';

/**
 * Categories and breaks: a custom activity label has a name, a description and an icon.
 * The icon set is fixed (migration 093 checks it). Built-in activities have neither.
 */
export const CATEGORY_ICONS = [
  'briefcase',
  'wrench',
  'truck',
  'package',
  'phone',
  'clipboard',
  'leaf',
  'hammer',
  'coffee',
  'users',
  'droplets',
  'sprout',
] as const;
export type CategoryIcon = (typeof CATEGORY_ICONS)[number];
export const MAX_CATEGORY_DESCRIPTION = 200;

/** A description; blank clears it. */
export const categoryDescription = z
  .string()
  .max(MAX_CATEGORY_DESCRIPTION, `A description is at most ${MAX_CATEGORY_DESCRIPTION} characters`)
  .transform((value) => value.trim() || null);
export const categoryIcon = z.enum(CATEGORY_ICONS, { error: 'Choose one of the activity icons' });

/** Description and icon belong to custom labels only. */
export function detailsAllowed(category: { builtIn: boolean }, input: { description?: unknown; icon?: unknown }) {
  return !category.builtIn || (input.description === undefined && input.icon === undefined);
}
