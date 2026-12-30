import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { brandingFields, brandingSelect } from './branding';

// Website, a private address, weekly business hours (shown in the client portal when
// chosen), the tax registration printed on invoices, and regional date and time formats.
export const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof weekdays)[number];
export type DayHours = { open: string; close: string } | null;
export type BusinessHours = Record<Weekday, DayHours>;
export type DateFormat = 'MDY' | 'DMY';
export type TimeFormat = '12' | '24';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 08:00');
const dayHours = z
  .object({ open: clock, close: clock })
  .strict()
  .refine((day) => day.open < day.close, 'Opening time must be before closing time')
  .nullable();
export const businessHoursInput = z
  .object({ mon: dayHours, tue: dayHours, wed: dayHours, thu: dayHours, fri: dayHours, sat: dayHours, sun: dayHours })
  .strict();
const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value));

/** MDY "Jan 31, 2026", DMY "31 Jan 2026", and MDY_NUMERIC "01/31/2026", DMY_NUMERIC "31/01/2026" and YMD "2026-01-31". */
export const dateFormats = ['MDY', 'DMY', 'MDY_NUMERIC', 'DMY_NUMERIC', 'YMD'] as const;
export const companySettingsFields = {
  website: optionalText(300, 'The website').refine(
    (value) => value == null || /^https?:\/\/\S+$/i.test(value),
    'Enter the website as a full address, such as https://example.com',
  ),
  keepAddressPrivate: z.boolean().optional(),
  businessHours: businessHoursInput.nullable().optional(),
  showBusinessHours: z.boolean().optional(),
  taxRegistrationName: optionalText(40, 'The tax registration type'),
  taxRegistrationNumber: optionalText(60, 'The tax registration number'),
  // Numeric formats (01/31/2026, 31/01/2026, 2026-01-31) beside month first and day first.
  dateFormat: z.enum(dateFormats).nullable().optional(),
  timeFormat: z.enum(['12', '24']).nullable().optional(),
  // Brand colors and PDF header choices.
  ...brandingFields,
};
export const companySettingsSelect = {
  website: true,
  keepAddressPrivate: true,
  businessHours: true,
  showBusinessHours: true,
  taxRegistrationName: true,
  taxRegistrationNumber: true,
  dateFormat: true,
  timeFormat: true,
  country: true,
  ...brandingSelect,
  logo: { select: { id: true, fileName: true, contentType: true, width: true, height: true, completedAt: true } },
} as const;

type Stored = {
  businessHours: Prisma.JsonValue | null;
  showBusinessHours: boolean;
  taxRegistrationName: string | null;
  taxRegistrationNumber: string | null;
};
/** Rules across fields after an edit is merged with the stored settings. */
export function checkCompanySettings(next: Stored) {
  if ((next.taxRegistrationName === null) !== (next.taxRegistrationNumber === null))
    throw new BadRequestException('Enter both the tax registration type and its number, or neither');
  if (next.showBusinessHours && next.businessHours === null)
    throw new BadRequestException('Set business hours before showing them to clients');
}

/** Business hours as stored JSON, or null; anything malformed reads as not set. */
export function readBusinessHours(value: Prisma.JsonValue | null): BusinessHours | null {
  const parsed = businessHoursInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}

type ContactSource = {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  website: string | null;
  keepAddressPrivate: boolean;
  businessHours: Prisma.JsonValue | null;
  showBusinessHours: boolean;
};
/** What clients may see: the address only when it is not private, business hours only when shown. */
export function publicCompanyContact<T extends ContactSource>(company: T) {
  const { keepAddressPrivate, showBusinessHours, businessHours, address, ...rest } = company;
  return {
    ...rest,
    address: keepAddressPrivate ? null : address,
    businessHours: showBusinessHours ? readBusinessHours(businessHours) : null,
  };
}

/** Document locale for a date format; null keeps each document's existing default. */
export function dateLocale(format: string | null | undefined, fallback: string) {
  return format === 'MDY' || format === 'MDY_NUMERIC'
    ? 'en-US'
    : format === 'DMY' || format === 'DMY_NUMERIC'
      ? 'en-GB'
      : format === 'YMD'
        ? 'en-CA'
        : fallback;
}
/** How a document prints a full date: digits for the numeric formats, otherwise the locale's medium style. */
export function documentDateOptions(format: string | null | undefined): Intl.DateTimeFormatOptions {
  return format === 'MDY_NUMERIC' || format === 'DMY_NUMERIC' || format === 'YMD'
    ? { year: 'numeric', month: '2-digit', day: '2-digit' }
    : { dateStyle: 'medium' };
}
/** Hour cycle for a time format; undefined keeps the locale default. */
export function hourCycle(format: string | null | undefined): 'h12' | 'h23' | undefined {
  return format === '24' ? 'h23' : format === '12' ? 'h12' : undefined;
}

/** The invoice line for the tax registration, or null when none is set. */
export function taxRegistrationLine(company: {
  taxRegistrationName: string | null;
  taxRegistrationNumber: string | null;
}) {
  return company.taxRegistrationName && company.taxRegistrationNumber
    ? `${company.taxRegistrationName}: ${company.taxRegistrationNumber}`
    : null;
}
