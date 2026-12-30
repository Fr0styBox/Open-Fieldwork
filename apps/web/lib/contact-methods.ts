// A client's typed phone numbers and email addresses. Pure helpers; the API checks and stores them.
export type PhoneType = 'MAIN' | 'WORK' | 'MOBILE' | 'HOME' | 'FAX' | 'OTHER';
export type EmailType = 'MAIN' | 'WORK' | 'PERSONAL' | 'OTHER';
export type PhoneRow = { number: string; type: PhoneType; receivesMessages: boolean };
export type EmailRow = { address: string; type: EmailType };
export const phoneTypes: [PhoneType, string][] = [
  ['MAIN', 'Main'],
  ['WORK', 'Work'],
  ['MOBILE', 'Mobile'],
  ['HOME', 'Home'],
  ['FAX', 'Fax'],
  ['OTHER', 'Other'],
];
export const emailTypes: [EmailType, string][] = [
  ['MAIN', 'Main'],
  ['WORK', 'Work'],
  ['PERSONAL', 'Personal'],
  ['OTHER', 'Other'],
];
export const MAX_EXTRA = 10;

export const phoneTypeLabel = (type?: string | null) => phoneTypes.find(([key]) => key === type)?.[1] ?? 'Main';
export const emailTypeLabel = (type?: string | null) => emailTypes.find(([key]) => key === type)?.[1] ?? 'Main';

type ClientMethods = {
  phone?: string | null;
  phoneType?: PhoneType;
  phoneReceivesMessages?: boolean;
  email?: string | null;
  emailType?: EmailType;
  otherPhones?: PhoneRow[];
  otherEmails?: EmailRow[];
};

/** Every phone of a client in order, the first being the main one, as the form edits them. */
export function phoneRows(client?: ClientMethods): PhoneRow[] {
  const first = client?.phone
    ? [{ number: client.phone, type: client.phoneType ?? 'MAIN', receivesMessages: !!client.phoneReceivesMessages }]
    : [];
  return [...first, ...(client?.otherPhones ?? [])];
}
export function emailRows(client?: ClientMethods): EmailRow[] {
  const first = client?.email ? [{ address: client.email, type: client.emailType ?? 'MAIN' }] : [];
  return [...first, ...(client?.otherEmails ?? [])];
}

/** What the form sends: the first filled row as the client's phone and email, the rest as the others; blank rows are dropped. */
export function methodsPayload(phones: PhoneRow[], emails: EmailRow[]) {
  const filledPhones = phones.map((row) => ({ ...row, number: row.number.trim() })).filter((row) => row.number);
  const filledEmails = emails.map((row) => ({ ...row, address: row.address.trim() })).filter((row) => row.address);
  if (filledPhones.length > MAX_EXTRA + 1) throw new Error(`Add at most ${MAX_EXTRA + 1} phone numbers.`);
  if (filledEmails.length > MAX_EXTRA + 1) throw new Error(`Add at most ${MAX_EXTRA + 1} email addresses.`);
  const [phone, ...otherPhones] = filledPhones,
    [email, ...otherEmails] = filledEmails;
  return {
    phone: phone?.number ?? '',
    phoneType: phone?.type ?? 'MAIN',
    phoneReceivesMessages: phone?.receivesMessages ?? false,
    email: email?.address ?? '',
    emailType: email?.type ?? 'MAIN',
    otherPhones,
    otherEmails,
  };
}
