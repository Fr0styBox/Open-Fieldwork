import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

/**
 * A client's primary contact has several phone numbers and email addresses, each with a type; a phone can receive
 * messages (stored only: Open Fieldwork sends no texts). The first phone and email stay in `phone` and `email`, which
 * every document, reminder and recipient rule reads; the others are kept in order in `otherPhones` and `otherEmails`
 * (at most ten each; migration 076 checks the same shape).
 */
export const phoneTypes = ['MAIN', 'WORK', 'MOBILE', 'HOME', 'FAX', 'OTHER'] as const;
export const emailTypes = ['MAIN', 'WORK', 'PERSONAL', 'OTHER'] as const;
export const phoneTypeLabels: Record<(typeof phoneTypes)[number], string> = {
  MAIN: 'Main',
  WORK: 'Work',
  MOBILE: 'Mobile',
  HOME: 'Home',
  FAX: 'Fax',
  OTHER: 'Other',
};
export const emailTypeLabels: Record<(typeof emailTypes)[number], string> = {
  MAIN: 'Main',
  WORK: 'Work',
  PERSONAL: 'Personal',
  OTHER: 'Other',
};
export type OtherPhone = { number: string; type: (typeof phoneTypes)[number]; receivesMessages: boolean };
export type OtherEmail = { address: string; type: (typeof emailTypes)[number] };
export type ContactMethods = {
  phone: string | null;
  phoneType: OtherPhone['type'];
  phoneReceivesMessages: boolean;
  email: string | null;
  emailType: OtherEmail['type'];
  otherPhones: OtherPhone[];
  otherEmails: OtherEmail[];
};

export const otherPhoneInput = z
  .object({
    number: z.string().trim().min(1).max(50),
    type: z.enum(phoneTypes).default('MAIN'),
    receivesMessages: z.boolean().default(false),
  })
  .strict();
export const otherEmailInput = z
  .object({ address: z.string().trim().email().max(320), type: z.enum(emailTypes).default('MAIN') })
  .strict();
export const contactMethodsInput = {
  phoneType: z.enum(phoneTypes).optional(),
  phoneReceivesMessages: z.boolean().optional(),
  emailType: z.enum(emailTypes).optional(),
  otherPhones: z.array(otherPhoneInput).max(10).optional(),
  otherEmails: z.array(otherEmailInput).max(10).optional(),
};
type Input = Partial<
  Pick<ContactMethods, 'phoneType' | 'phoneReceivesMessages' | 'emailType' | 'otherPhones' | 'otherEmails'>
> & { phone?: string; email?: string };

/** Phones compare by their digits ("555-0100" and "555 0100" are one number); one without digits compares as written. */
export const phoneKey = (value: string) => value.replace(/\D/g, '') || value.trim().toLowerCase();
const blank = (value: string | null | undefined) => !value?.trim();

/**
 * The contact fields to store, merged with the current ones (`current` absent for a new client). When the first phone
 * or email is cleared and others remain, the next one becomes the first; a phone or email listed twice is refused.
 */
export function resolveContactMethods(input: Input, current?: ContactMethods): Partial<ContactMethods> {
  const touched = (
    ['phone', 'phoneType', 'phoneReceivesMessages', 'email', 'emailType', 'otherPhones', 'otherEmails'] as const
  ).some((key) => input[key] !== undefined);
  if (current && !touched) return {};
  const was: ContactMethods = current ?? {
    phone: null,
    phoneType: 'MAIN',
    phoneReceivesMessages: false,
    email: null,
    emailType: 'MAIN',
    otherPhones: [],
    otherEmails: [],
  };
  const next: ContactMethods = {
    phone: input.phone !== undefined ? input.phone.trim() || null : was.phone,
    phoneType: input.phoneType ?? was.phoneType,
    phoneReceivesMessages: input.phoneReceivesMessages ?? was.phoneReceivesMessages,
    email: input.email !== undefined ? input.email.trim() || null : was.email,
    emailType: input.emailType ?? was.emailType,
    otherPhones: input.otherPhones ?? was.otherPhones,
    otherEmails: input.otherEmails ?? was.otherEmails,
  };
  if (blank(next.phone) && next.otherPhones.length) {
    const [first, ...rest] = next.otherPhones;
    Object.assign(next, {
      phone: first.number,
      phoneType: first.type,
      phoneReceivesMessages: first.receivesMessages,
      otherPhones: rest,
    });
  }
  if (blank(next.email) && next.otherEmails.length) {
    const [first, ...rest] = next.otherEmails;
    Object.assign(next, { email: first.address, emailType: first.type, otherEmails: rest });
  }
  if (blank(next.phone)) next.phoneReceivesMessages = false;
  const phones = [next.phone, ...next.otherPhones.map((phone) => phone.number)]
    .filter((value): value is string => !blank(value))
    .map(phoneKey);
  if (new Set(phones).size !== phones.length) throw new BadRequestException('That phone number is listed twice');
  const emails = [next.email, ...next.otherEmails.map((email) => email.address)]
    .filter((value): value is string => !blank(value))
    .map((value) => value.toLowerCase());
  if (new Set(emails).size !== emails.length) throw new BadRequestException('That email address is listed twice');
  return next;
}

/** Clients of a company with another phone or email containing the search (emails ignoring case). */
export async function otherContactMatches(
  db: { $queryRaw: <T>(query: Prisma.Sql) => Promise<T> },
  companyId: string,
  search: string,
) {
  const like = `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT c.id FROM "Client" c WHERE c."companyId" = ${companyId} AND (
      EXISTS (SELECT 1 FROM jsonb_array_elements(c."otherPhones") AS extra(item) WHERE extra.item ->> 'number' LIKE ${like})
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(c."otherEmails") AS extra(item) WHERE extra.item ->> 'address' ILIKE ${like}))
    LIMIT 1000`);
  return rows.map((row) => row.id);
}

type Stored = {
  phone: string | null;
  phoneType: string;
  email: string | null;
  emailType: string;
  otherPhones: unknown;
  otherEmails: unknown;
};
/** Every phone of a client in order (the first is `phone`), with its type. */
export function allPhones(client: Stored): { number: string; type: OtherPhone['type'] }[] {
  const first = client.phone?.trim() ? [{ number: client.phone, type: client.phoneType as OtherPhone['type'] }] : [];
  return [...first, ...((client.otherPhones as OtherPhone[] | null) ?? [])];
}
/** Every email of a client in order (the first is `email`), with its type. */
export function allEmails(client: Stored): { address: string; type: OtherEmail['type'] }[] {
  const first = client.email?.trim() ? [{ address: client.email, type: client.emailType as OtherEmail['type'] }] : [];
  return [...first, ...((client.otherEmails as OtherEmail[] | null) ?? [])];
}

/**
 * With in a merge, the secondary's other phones and emails that the primary (after its fill), its contacts
 * and the new merged contact do not already have join the primary's others, up to ten each; any beyond ten
 * are returned as note lines so nothing is lost. Null when nothing changes.
 */
export function mergedOtherMethods(
  primary: Stored,
  secondary: Stored,
  knownPhones: (string | null)[],
  knownEmails: (string | null)[],
) {
  const phoneKeys = new Set(
    [...allPhones(primary).map((row) => row.number), ...knownPhones]
      .filter((value): value is string => !!value?.trim())
      .map(phoneKey),
  );
  const emailKeys = new Set(
    [...allEmails(primary).map((row) => row.address), ...knownEmails]
      .filter((value): value is string => !!value?.trim())
      .map((value) => value.trim().toLowerCase()),
  );
  const newPhones = ((secondary.otherPhones as OtherPhone[] | null) ?? []).filter(
    (row) => !phoneKeys.has(phoneKey(row.number)),
  );
  const newEmails = ((secondary.otherEmails as OtherEmail[] | null) ?? []).filter(
    (row) => !emailKeys.has(row.address.trim().toLowerCase()),
  );
  if (!newPhones.length && !newEmails.length) return null;
  const phones = [...((primary.otherPhones as OtherPhone[] | null) ?? []), ...newPhones],
    emails = [...((primary.otherEmails as OtherEmail[] | null) ?? []), ...newEmails];
  const overflow = [
    phones.length > 10
      ? `Other phones: ${phones
          .slice(10)
          .map((row) => `${phoneTypeLabels[row.type]} ${row.number}`)
          .join(', ')}`
      : '',
    emails.length > 10
      ? `Other emails: ${emails
          .slice(10)
          .map((row) => row.address)
          .join(', ')}`
      : '',
  ].filter(Boolean);
  return {
    data: { otherPhones: phones.slice(0, 10), otherEmails: emails.slice(0, 10) },
    added: newPhones.length + newEmails.length,
    overflow,
  };
}
