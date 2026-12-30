import { ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import { atLeast, effectivePermissions, type RecordArea } from '../common/permissions';
import { cents, id, optionalText, patchOf, text } from '../common/validation';

// The products and services list is a default price list. Items prefill new line items; editing
// or deleting an item never changes line items already on quotes, jobs or invoices. Pure rules, unit-tested.
export const productInput = z
  .object({
    name: text,
    description: optionalText,
    type: z.enum(['SERVICE', 'PRODUCT']).default('SERVICE'),
    unitPriceCents: cents,
    unitCostCents: cents.default(0),
    taxable: z.boolean().default(true),
    /** A sealed item image, which new line items take by default. */
    imageId: id.nullable().optional(),
    /** Checked together by bookingDefaults. */
    bookable: z.boolean().optional(),
    bookingMinutes: z
      .number()
      .int()
      .min(15, 'A duration is at least 15 minutes')
      .max(720, 'A duration is at most 12 hours')
      .refine((value) => value % 15 === 0, 'A duration is in quarter hours')
      .nullable()
      .optional(),
    allowQuantity: z.boolean().optional(),
    minQuantity: z.number().int().min(1).max(99).optional(),
    maxQuantity: z.number().int().min(1).max(99).optional(),
  })
  .strict();
/** Edits are partial; `active` means available on quotes, quote templates, jobs and invoices. */
export const productUpdate = patchOf(productInput)
  .extend({ active: z.boolean().optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one field');
export const catalogQuery = z
  .object({
    search: z.string().trim().max(100).optional(),
    type: z.enum(['SERVICE', 'PRODUCT']).optional(),
    status: z.enum(['active', 'inactive', 'all']).default('active'),
    sort: z.enum(['name', 'type']).default('name'),
  })
  .strict();

/** Catalog changes need an administrator, or an office user who may edit quotes, jobs or invoices. */
export function catalogEditor(actor: { role: string; permissions?: unknown }) {
  if (actor.role === 'ADMIN') return;
  if (actor.role === 'FIELD') throw new ForbiddenException('Office permission required');
  const permissions = effectivePermissions(actor);
  if (!(['quotes', 'jobs', 'invoices'] as RecordArea[]).some((area) => atLeast(permissions[area], 'EDIT')))
    throw new ForbiddenException('Editing quotes, jobs or invoices is required to change products and services');
}

/** Markup over cost in basis points; null when there is no cost to mark up. */
export function markupBps(unitPriceCents: number, unitCostCents: number) {
  if (!unitCostCents) return null;
  return Math.round(((unitPriceCents - unitCostCents) / unitCostCents) * 10000);
}

/**
 * A catalog item's booking
 * defaults, which booking forms copy when the item is added. Durations are quarter hours from 15 minutes to 12 hours
 *; a bookable item needs one. Without quantities the range is exactly 1.
 */
export type BookingDefaults = {
  bookable: boolean;
  bookingMinutes: number | null;
  allowQuantity: boolean;
  minQuantity: number;
  maxQuantity: number;
};
export const noBooking: BookingDefaults = {
  bookable: false,
  bookingMinutes: null,
  allowQuantity: false,
  minQuantity: 1,
  maxQuantity: 1,
};
/** The defaults after a change, with the quantity range reset when quantities are off, or why they cannot be saved. */
export function bookingDefaults(
  current: BookingDefaults,
  change: Partial<BookingDefaults>,
): { value: BookingDefaults; problem: string | null } {
  // Only the five booking fields: the current value may be a whole catalog row.
  const base: BookingDefaults = {
    bookable: current.bookable,
    bookingMinutes: current.bookingMinutes,
    allowQuantity: current.allowQuantity,
    minQuantity: current.minQuantity,
    maxQuantity: current.maxQuantity,
  };
  const merged = {
    ...base,
    ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)),
  } as BookingDefaults;
  const value = merged.allowQuantity ? merged : { ...merged, minQuantity: 1, maxQuantity: 1 };
  if (value.bookable && value.bookingMinutes === null)
    return { value, problem: 'A bookable item needs a service duration' };
  if (value.allowQuantity && value.maxQuantity < value.minQuantity)
    return { value, problem: 'The most a client can book must be at least the fewest' };
  return { value, problem: null };
}
