// Pure helpers for internal notes on clients, requests, quotes, jobs and invoices.
import { attachmentProblem } from './file-types';
export type NoteTarget = 'CLIENT' | 'REQUEST' | 'QUOTE' | 'JOB' | 'INVOICE';
export type NoteSource = { kind: NoteTarget; id: string; number: number | null; title: string | null };
/** A file attached to a note. */
/** `sentToClientAt`: when the file first went to a client with a quote or invoice email. */
export type NoteFile = {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: string;
  sentToClientAt?: string | null;
};
export type Note = {
  id: string;
  authorId?: string;
  body: string;
  linked: boolean;
  linkedTo?: NoteTarget[];
  pinnedAt: string | null;
  createdAt: string;
  editedAt: string | null;
  author: string | null;
  editedBy: string | null;
  source?: NoteSource | null;
  attachments?: NoteFile[];
  /** Who was mentioned and when each read it. */ mentions?: {
    userId: string;
    name: string;
    viaAdmins: boolean;
    readAt: string | null;
  }[];
};
export type NoteList = { notes: Note[]; linked: Note[] };

/** Where a linked note was written: "Client", "Request “Hedges”", "Quote #12", "Job #4". */
export function noteSourceLabel(source: NoteSource | null | undefined) {
  if (!source) return 'Earlier work';
  if (source.kind === 'CLIENT') return 'Client';
  if (source.kind === 'REQUEST') return source.title ? `Request “${source.title}”` : 'Request';
  const word = source.kind === 'QUOTE' ? 'Quote' : source.kind === 'JOB' ? 'Job' : 'Invoice';
  return source.number !== null ? `${word} #${source.number}` : word;
}
export function noteSourceHref(source: NoteSource | null | undefined) {
  if (!source) return null;
  return {
    CLIENT: `/clients/${source.id}`,
    REQUEST: `/requests/${source.id}`,
    QUOTE: `/quotes/${source.id}`,
    JOB: `/jobs/${source.id}`,
    INVOICE: `/invoices/${source.id}`,
  }[source.kind];
}

/** What "Link to related work" means on each record. Invoices have nothing after them. */
export function linkHint(kind: NoteTarget) {
  switch (kind) {
    case 'CLIENT':
      return 'Also show this note on the client’s requests, quotes, jobs and invoices.';
    case 'REQUEST':
      return 'Also show this note on the quote or job this request becomes, and their invoices.';
    case 'QUOTE':
      return 'Also show this note on the job from this quote and its invoices.';
    case 'JOB':
      return 'Also show this note on the invoices for this job.';
    default:
      return null;
  }
}

/** "Linked to related": the later records a note on each record can show on, mirroring the API. */
export const downstreamOf: Record<NoteTarget, NoteTarget[]> = {
  CLIENT: ['REQUEST', 'QUOTE', 'JOB', 'INVOICE'],
  REQUEST: ['QUOTE', 'JOB', 'INVOICE'],
  QUOTE: ['JOB', 'INVOICE'],
  JOB: ['INVOICE'],
  INVOICE: [],
};
export const placeLabels: Record<NoteTarget, string> = {
  CLIENT: 'Clients',
  REQUEST: 'Requests',
  QUOTE: 'Quotes',
  JOB: 'Jobs',
  INVOICE: 'Invoices',
};
const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
/** Where a note shows, for its line: nothing when everywhere, "Not linked", or "Linked to quotes and jobs". */
export function linkSummary(kind: NoteTarget, note: Pick<Note, 'linked' | 'linkedTo'>) {
  const all = downstreamOf[kind];
  if (!all.length) return '';
  const places = note.linkedTo ?? (note.linked ? all : []);
  if (!places.length) return 'Not linked';
  return places.length === all.length
    ? ''
    : `Linked to ${listed(places.map((place) => placeLabels[place].toLowerCase()))}`;
}
/** Ticking a place on or off, keeping the record's order. */
export const togglePlace = (kind: NoteTarget, places: NoteTarget[], place: NoteTarget) =>
  downstreamOf[kind].filter((item) => (item === place ? !places.includes(item) : places.includes(item)));

/** The new note's request body, or the reason it cannot be saved. `links` is every later record (true), none, or the chosen places. */
export function noteRequest(kind: NoteTarget, id: string, text: string, links: boolean | NoteTarget[]) {
  const body = text.trim();
  if (!body) return { error: 'Write a note first.' } as const;
  if (body.length > 10000) return { error: 'A note is at most 10,000 characters.' } as const;
  const link = !linkHint(kind) ? {} : typeof links === 'boolean' ? { linked: links } : { linkedTo: links };
  return { body: { entityType: kind, entityId: id, body, ...link } } as const;
}

/** Files on one note, the types it takes and the largest file. */
export const NOTE_FILE_LIMIT = 10;

/** Why these files cannot go on a note that already has `existing` files, or null when they can. */
export function noteFilesProblem(files: { name: string; type: string; size: number }[], existing: number) {
  const room = NOTE_FILE_LIMIT - existing;
  if (files.length > room)
    return room > 0
      ? `A note has at most ${NOTE_FILE_LIMIT} files. Choose up to ${room} more.`
      : `A note has at most ${NOTE_FILE_LIMIT} files.`;
  for (const file of files) {
    // The supported attachment types, up to 500 MB each (lib/file-types.ts).
    const problem = attachmentProblem(file);
    if (problem) return problem;
  }
  return null;
}

/** The private address that opens a note's file in the browser, or the one that saves it. */
export const noteFilePath = (file: { id: string }, inline: boolean) =>
  `attachments/${encodeURIComponent(file.id)}/download${inline ? '?inline=1' : ''}`;
export const isImage = (file: { contentType: string }) => file.contentType.startsWith('image/');

/** A note with at least five files offers them as a ZIP emailed to the person. */
export const EXPORT_MIN_FILES = 5;
export const canExportFiles = (files: unknown[]) => files.length >= EXPORT_MIN_FILES;
/** What to say once the export is on its way. */
export const exportedMessage = (result: { count: number; to: string }) =>
  `${result.count} files are being emailed to ${result.to} as a ZIP.`;

/** What to say once a note (and the files chosen with it) is saved. */
export function noteSavedMessage(added: number, chosen: number) {
  if (!chosen) return 'Note added.';
  if (added === chosen) return added === 1 ? 'Note added with 1 file.' : `Note added with ${added} files.`;
  return `Note added with ${added} of ${chosen} files.`;
}
