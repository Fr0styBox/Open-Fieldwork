// What a quote or invoice email carries besides its message. Pure helpers;
// the API checks the choice again (apps/api/src/documents/email-attachments.ts).
export type EmailFile = {
  id: string;
  noteId: string;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: string;
  sentToClientAt: string | null;
  linked: boolean;
};
/** `canAddFiles`: the person may add a note to this quote or invoice, so files can come from the computer. */
export type EmailAttachmentOptions = {
  limitBytes: number;
  maxFiles: number;
  pdfBytes: number | null;
  files: EmailFile[];
  canAddFiles?: boolean;
};

/** "900 B", "12 KB", "1.4 MB". */
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Everything attached together: the chosen files and, when ticked, the PDF. */
export function attachedBytes(
  options: Pick<EmailAttachmentOptions, 'files' | 'pdfBytes'>,
  chosen: string[],
  attachPdf: boolean,
) {
  return (
    options.files.filter((file) => chosen.includes(file.id)).reduce((sum, file) => sum + file.size, 0) +
    (attachPdf ? (options.pdfBytes ?? 0) : 0)
  );
}

/** The size bar's words and state: within the limit, near it (90 %) or over it. */
export function sizeState(total: number, limit: number) {
  const level = total > limit ? 'over' : total >= limit * 0.9 ? 'near' : 'ok';
  return {
    level,
    label: `${fileSize(total)} of ${fileSize(limit)}`,
    percent: Math.min(100, Math.round((total / limit) * 100)),
  } as const;
}

/** A file switched on or off, keeping the order the files are listed in. */
export function toggledFiles(files: EmailFile[], chosen: string[], id: string, on: boolean) {
  const next = new Set(chosen);
  if (on) next.add(id);
  else next.delete(id);
  return files.filter((file) => next.has(file.id)).map((file) => file.id);
}

/** Where a file comes from, and whether it has gone to a client before. */
export function fileNote(file: EmailFile, day: (iso: string) => string) {
  return [
    file.linked ? 'from a linked note' : null,
    file.sentToClientAt ? `sent to the client ${day(file.sentToClientAt)}` : 'internal until sent',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * "Select a File": a file chosen from the computer for the email. It is kept on an internal note of the
 * quote or invoice (not shown on later work), so it stays with the record like other files sent with its emails.
 */
export const uploadNoteText = (kind: 'QUOTE' | 'INVOICE' | 'JOB') =>
  `Files added for the ${kind === 'QUOTE' ? 'quote' : kind === 'INVOICE' ? 'invoice' : 'job follow-up'} email`;
/** How many more files this email can take. */
export const roomForFiles = (maxFiles: number, chosen: string[]) => Math.max(0, maxFiles - chosen.length);
/** Why these files from the computer cannot be added to this email, or null. */
export function uploadProblem(count: number, room: number) {
  if (count <= room) return null;
  return room
    ? `This email can take ${room} more file${room === 1 ? '' : 's'}.`
    : 'This email already has the most files it can take. Leave one out first.';
}
/** The choice once uploaded files arrive: they are ticked, after the files already chosen. */
export const withUploaded = (chosen: string[], ids: string[]) => [
  ...chosen,
  ...ids.filter((id) => !chosen.includes(id)),
];
