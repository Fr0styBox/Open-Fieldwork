// Typing @ in a note, read receipts and the mentions feed. Pure helpers; the
// API decides who can be mentioned and keeps who has read what.
export type Mentionable = { id: string; name: string; role: string };
export type NoteMentionRow = { userId: string; name: string; viaAdmins: boolean; readAt: string | null };
export type MentionItem = {
  id: string;
  noteId: string;
  createdAt: string;
  readAt: string | null;
  viaAdmins: boolean;
  mentionedBy: string | null;
  preview: string;
  record: {
    kind: 'CLIENT' | 'REQUEST' | 'QUOTE' | 'JOB' | 'INVOICE';
    id: string;
    label: string;
    clientName: string | null;
  };
};
export type MentionFeed = { unread: number; items: MentionItem[] };

/** The "@partial" being typed just before the caret (letters, digits, dots, dashes and single spaces), or null. */
export function mentionQuery(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}.'-]*(?: [\p{L}\p{N}.'-]*)?)$/u.exec(before);
  // A name followed by a space is finished (as right after picking one), so the suggestions close.
  if (!match || match[2].endsWith(' ')) return null;
  return { start: before.length - match[2].length - 1, query: match[2] };
}

/** People whose name contains what was typed (ignoring case), at most six, plus @admins when it fits. */
export function suggestions(people: Mentionable[], query: string) {
  const typed = query.trim().toLowerCase();
  const matches = people.filter((person) => person.name.toLowerCase().includes(typed)).slice(0, 6);
  return { people: matches, admins: 'admins'.startsWith(typed) || typed === '' };
}

/** Replaces the "@partial" before the caret with "@Name " and returns the new text and caret. */
export function insertMention(text: string, caret: number, label: string) {
  const found = mentionQuery(text, caret);
  if (!found) return { text, caret };
  // A space follows the name unless the text after the caret already starts with one.
  const inserted = /^\s/.test(text.slice(caret)) ? `@${label}` : `@${label} `;
  return { text: text.slice(0, found.start) + inserted + text.slice(caret), caret: found.start + inserted.length };
}

/** What a note sends: the chosen people whose "@Name" is still in the text, and whether "@admins" is. */
export function mentionsInText(text: string, chosen: Mentionable[]) {
  const ids = [
    ...new Map(
      chosen.filter((person) => text.includes(`@${person.name}`)).map((person) => [person.id, person.id]),
    ).values(),
  ];
  return { mentionUserIds: ids, mentionAdmins: /(^|\s)@admins\b/i.test(text) };
}

/** Read receipts: "Read by Asha", "Read by everyone", "Read by Asha and Ravi", or "Not read yet". */
export function readReceipt(mentions: NoteMentionRow[]) {
  if (!mentions.length) return '';
  const read = mentions.filter((row) => row.readAt).map((row) => row.name);
  if (!read.length) return 'Not read yet';
  if (read.length === mentions.length) return mentions.length === 1 ? `Read by ${read[0]}` : 'Read by everyone';
  return `Read by ${read.length === 2 ? read.join(' and ') : read.join(', ')}`;
}

/** Sent on the window after the bell marks mentions read, so an open notes list can refresh its receipts. */
export const mentionsReadEvent = 'open-fieldwork:mentions-read';

/** The page a mention opens. */
export const mentionHref = (record: MentionItem['record']) =>
  `/${{ CLIENT: 'clients', REQUEST: 'requests', QUOTE: 'quotes', JOB: 'jobs', INVOICE: 'invoices' }[record.kind]}/${record.id}`;
