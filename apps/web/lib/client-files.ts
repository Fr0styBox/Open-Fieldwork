// Pure helpers for the client's Files and media tab.
// Files on notes come from quotes and invoices too, and say they are on a note.
import { attachmentProblem, category } from './file-types';
export type FileSourceKind = 'CLIENT' | 'JOB' | 'REQUEST' | 'QUOTE' | 'INVOICE';
/**
 * Where a gallery file is removed: a client's own file through the client, a job's own file through the job. Files
 * on notes are removed from their note, and checklist images with their answer, so they have no path here.
 */
export function removalPath(file: ClientFile, clientId: string) {
  if (file.kind !== 'ATTACHMENT' || file.source.note) return null;
  if (file.source.kind === 'CLIENT')
    return `clients/${encodeURIComponent(clientId)}/attachments/${encodeURIComponent(file.id)}`;
  if (file.source.kind === 'JOB' && file.source.id)
    return `jobs/${encodeURIComponent(file.source.id)}/attachments/${encodeURIComponent(file.id)}`;
  return null;
}
export type ClientFile = {
  id: string;
  kind: 'ATTACHMENT' | 'CHECKLIST_IMAGE';
  fileName: string;
  contentType: string;
  size: number;
  addedAt: string;
  addedBy: string | null;
  source: {
    kind: FileSourceKind;
    id: string | null;
    number: number | null;
    title: string | null;
    formName: string | null;
    note?: boolean;
  };
  property: { id: string; name: string; address: string } | null;
  downloadPath: string;
};
export type ClientFiles = { items: ClientFile[]; hasMore: boolean };
/** The Files and media filter: Image, Video, PDF, Word, Excel and other. */
export type FileType = '' | 'IMAGE' | 'VIDEO' | 'PDF' | 'WORD' | 'EXCEL' | 'OTHER';
export type AddedRange = '' | '7' | '30' | '365';
export type FileFilters = {
  search: string;
  source: '' | FileSourceKind;
  type: FileType;
  propertyId: string;
  added: AddedRange;
};

export const sourceOptions: { value: '' | FileSourceKind; label: string }[] = [
  { value: '', label: 'All sources' },
  { value: 'CLIENT', label: 'Client' },
  { value: 'REQUEST', label: 'Requests' },
  { value: 'QUOTE', label: 'Quotes' },
  { value: 'JOB', label: 'Jobs' },
  { value: 'INVOICE', label: 'Invoices' },
];
export const typeOptions: { value: FileType; label: string }[] = [
  { value: '', label: 'All file types' },
  { value: 'IMAGE', label: 'Images' },
  { value: 'VIDEO', label: 'Videos' },
  { value: 'PDF', label: 'PDFs' },
  { value: 'WORD', label: 'Word' },
  { value: 'EXCEL', label: 'Excel' },
  { value: 'OTHER', label: 'Other' },
];
export const addedOptions: { value: AddedRange; label: string }[] = [
  { value: '', label: 'Any time' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '365', label: 'Last 12 months' },
];

export function fileType(file: { contentType: string }): Exclude<FileType, ''> {
  const kind = category(file.contentType);
  return kind === 'IMAGE' || kind === 'VIDEO' || kind === 'PDF' || kind === 'WORD' || kind === 'EXCEL' ? kind : 'OTHER';
}
export const fileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Where the file was added: the client, a request, quote, job or invoice, and the form for a checklist image or the note it is on. */
export function sourceLabel(file: ClientFile) {
  const { kind, number, title, formName, note } = file.source;
  const numbered = (word: string) => `${word} #${number}${title ? ` · ${title}` : ''}`;
  const where =
    kind === 'CLIENT'
      ? 'Client'
      : kind === 'JOB'
        ? numbered('Job')
        : kind === 'QUOTE'
          ? numbered('Quote')
          : kind === 'INVOICE'
            ? numbered('Invoice')
            : `Request${title ? ` “${title}”` : ''}`;
  return formName ? `${where} · ${formName} form` : note ? `${where} · note` : where;
}
export function sourceHref(file: ClientFile) {
  const { kind, id } = file.source;
  return !id
    ? null
    : kind === 'JOB'
      ? `/jobs/${id}`
      : kind === 'REQUEST'
        ? `/requests/${id}`
        : kind === 'QUOTE'
          ? `/quotes/${id}`
          : kind === 'INVOICE'
            ? `/invoices/${id}`
            : null;
}

/** The private address to show the file in the browser, and the one that saves it. */
export const previewPath = (file: ClientFile) =>
  file.kind === 'ATTACHMENT' ? `${file.downloadPath}?inline=1` : file.downloadPath;
export const savePath = (file: ClientFile) =>
  file.kind === 'ATTACHMENT' ? file.downloadPath : `${file.downloadPath}?download=1`;

/** The properties some file was added on, for the Property filter (files on the client itself have none). */
export function propertyOptions(files: ClientFile[]) {
  const seen = new Map<string, { id: string; name: string; address: string }>();
  for (const file of files) if (file.property && !seen.has(file.property.id)) seen.set(file.property.id, file.property);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address));
}

/**
 * Search matches partial words in the file name and in what it is linked to (job number and title, request title,
 * form, property); every filter must match.
 */
export function filterFiles(files: ClientFile[], filters: FileFilters, now: Date) {
  const words = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const since = filters.added ? now.getTime() - Number(filters.added) * 86_400_000 : null;
  return files.filter((file) => {
    if (filters.source && file.source.kind !== filters.source) return false;
    if (filters.type && fileType(file) !== filters.type) return false;
    if (filters.propertyId && file.property?.id !== filters.propertyId) return false;
    if (since !== null && new Date(file.addedAt).getTime() < since) return false;
    if (!words.length) return true;
    const text = [
      file.fileName,
      sourceLabel(file),
      file.source.number ? `#${file.source.number}` : '',
      file.property?.name,
      file.property?.address,
      file.addedBy,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export const filtering = (filters: FileFilters) =>
  !!(filters.search.trim() || filters.source || filters.type || filters.propertyId || filters.added);
export const noFilters: FileFilters = { search: '', source: '', type: '', propertyId: '', added: '' };

/** The file a step away in the shown list, for the viewer's arrows; it wraps around. */
export function stepFile(files: ClientFile[], id: string, step: 1 | -1) {
  const index = files.findIndex((file) => file.id === id);
  if (index < 0 || !files.length) return null;
  return files[(index + step + files.length) % files.length];
}

/** The upload types and size the API accepts for a client file (lib/file-types.ts). */
export const uploadProblem = (file: { name: string; size: number }) => attachmentProblem(file);

/** What one ZIP may hold. */
export const MAX_DOWNLOAD_FILES = 50;
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
export const fileKey = (file: Pick<ClientFile, 'kind' | 'id'>) => `${file.kind}:${file.id}`;

/** "3 files · 1.2 MB" for the chosen files that are still listed. */
export function chosenSummary(files: ClientFile[], keys: string[]) {
  const chosen = files.filter((file) => keys.includes(fileKey(file)));
  const bytes = chosen.reduce((sum, file) => sum + file.size, 0);
  return `${chosen.length} ${chosen.length === 1 ? 'file' : 'files'} · ${fileSize(bytes)}`;
}

/** The download request for the chosen files, or why it cannot be sent. */
export function downloadRequest(files: ClientFile[], keys: string[]) {
  const chosen = files.filter((file) => keys.includes(fileKey(file)));
  if (!chosen.length) return { error: 'Choose at least one file.' } as const;
  if (chosen.length > MAX_DOWNLOAD_FILES)
    return { error: `Choose at most ${MAX_DOWNLOAD_FILES} files at a time.` } as const;
  if (chosen.reduce((sum, file) => sum + file.size, 0) > MAX_DOWNLOAD_BYTES)
    return { error: 'Choose files totalling at most 100 MB.' } as const;
  return { body: { files: chosen.map((file) => ({ kind: file.kind, id: file.id })) } } as const;
}

/** The saved file's name from the response (the UTF-8 name when given), or a plain default. */
export function downloadName(disposition: string | null, fallback = 'client-files.zip') {
  const utf8 = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8);
    } catch {}
  }
  return disposition?.match(/filename="([^"]+)"/i)?.[1] ?? fallback;
}
