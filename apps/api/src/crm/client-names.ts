import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * A client's primary contact can have a title, a first and last name and a company name, and companyIsPrimary shows
 * the company name and makes the client commercial. `name` stays the display name; with parts it is always the name
 * they make (migration 075 checks the same rule). A client with a single name (older clients, or one imported with a
 * single name column) keeps it until parts replace it.
 */
export const clientTitles = ['MR', 'MS', 'MRS', 'MISS', 'DR'] as const;
export const titleLabels: Record<(typeof clientTitles)[number], string> = {
  MR: 'Mr.',
  MS: 'Ms.',
  MRS: 'Mrs.',
  MISS: 'Miss.',
  DR: 'Dr.',
};
export type NameParts = {
  title: (typeof clientTitles)[number] | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  companyNamePrimary: boolean;
};
export const emptyParts: NameParts = {
  title: null,
  firstName: null,
  lastName: null,
  companyName: null,
  companyNamePrimary: false,
};
export const namePartKeys = ['title', 'firstName', 'lastName', 'companyName', 'companyNamePrimary'] as const;

/** A part: trimmed, at most 200 characters; empty clears it. */
const part = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value || null)
  .nullable()
  .optional();
export const namePartsInput = {
  title: z.enum(clientTitles).nullable().optional(),
  firstName: part,
  lastName: part,
  companyName: part,
  companyNamePrimary: z.boolean().optional(),
};
type PartsInput = {
  title?: NameParts['title'];
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  companyNamePrimary?: boolean;
};

/** The name the parts make: the company when it is primary, else the first and last name, else the company. */
export function nameFromParts(parts: Pick<NameParts, 'firstName' | 'lastName' | 'companyName' | 'companyNamePrimary'>) {
  if (parts.companyNamePrimary && parts.companyName) return parts.companyName;
  return [parts.firstName, parts.lastName].filter(Boolean).join(' ') || parts.companyName || null;
}
export const hasParts = (parts: Pick<NameParts, 'firstName' | 'lastName' | 'companyName'>) =>
  !!(parts.firstName || parts.lastName || parts.companyName);
const touchesParts = (input: PartsInput) => namePartKeys.some((key) => input[key] !== undefined);

/** Checks parts and returns them with the display name. */
export function checkedParts(parts: NameParts) {
  if (!hasParts(parts)) throw new BadRequestException('Add a first name, last name or company name');
  if (parts.companyNamePrimary && !parts.companyName)
    throw new BadRequestException('Add the company name to use it as the primary name');
  if (parts.title && !parts.firstName && !parts.lastName)
    throw new BadRequestException('A title needs a first or last name');
  return { ...parts, name: nameFromParts(parts)! };
}

/**
 * The name fields to store for a new client (`current` absent) or a change. A name and parts together are refused; a
 * single name cannot replace parts (change the parts instead); parts merge with the current ones (null clears one).
 */
export function resolveName(
  input: PartsInput & { name?: string },
  current?: NameParts & { name: string },
): Partial<NameParts & { name: string }> {
  const parts = touchesParts(input);
  if (input.name !== undefined && parts)
    throw new BadRequestException('Give the name or its parts (first, last and company name), not both');
  if (!current) {
    if (parts) return checkedParts({ ...emptyParts, ...definedParts(input) });
    if (!input.name) throw new BadRequestException('Add a first name, last name or company name');
    return { name: input.name };
  }
  if (input.name !== undefined) {
    if (hasParts(current))
      throw new BadRequestException(
        "This client's name comes from their first, last and company names; change those instead",
      );
    return { name: input.name };
  }
  if (!parts) return {};
  const was: NameParts = {
    title: current.title,
    firstName: current.firstName,
    lastName: current.lastName,
    companyName: current.companyName,
    companyNamePrimary: current.companyNamePrimary,
  };
  return checkedParts({ ...was, ...definedParts(input) });
}
const definedParts = (input: PartsInput) =>
  Object.fromEntries(
    namePartKeys.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
  ) as Partial<NameParts>;
