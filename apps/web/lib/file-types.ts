// What files on jobs, clients and notes may be.
// Mirrors apps/api/src/storage/file-types.ts; the API re-checks every upload. The type sent is chosen from the file's
// extension, because browsers report some types differently (a .csv can arrive as an Excel type).
export type FileCategory = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'PDF' | 'WORD' | 'EXCEL' | 'POWERPOINT' | 'TEXT';
type Kind = { type: string; category: FileCategory };
const kinds: Record<string, Kind> = {
  jpg: { type: 'image/jpeg', category: 'IMAGE' },
  jpeg: { type: 'image/jpeg', category: 'IMAGE' },
  png: { type: 'image/png', category: 'IMAGE' },
  gif: { type: 'image/gif', category: 'IMAGE' },
  webp: { type: 'image/webp', category: 'IMAGE' },
  avif: { type: 'image/avif', category: 'IMAGE' },
  pdf: { type: 'application/pdf', category: 'PDF' },
  csv: { type: 'text/csv', category: 'TEXT' },
  txt: { type: 'text/plain', category: 'TEXT' },
  doc: { type: 'application/msword', category: 'WORD' },
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', category: 'WORD' },
  xls: { type: 'application/vnd.ms-excel', category: 'EXCEL' },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', category: 'EXCEL' },
  ppt: { type: 'application/vnd.ms-powerpoint', category: 'POWERPOINT' },
  pptx: { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', category: 'POWERPOINT' },
  mp4: { type: 'video/mp4', category: 'VIDEO' },
  aac: { type: 'audio/aac', category: 'AUDIO' },
  mp3: { type: 'audio/mpeg', category: 'AUDIO' },
  wav: { type: 'audio/wav', category: 'AUDIO' },
};
export const ATTACHMENT_MAX_BYTES = 500_000_000;
/** For the file picker: every extension the API takes. */
export const attachmentAccept = Object.keys(kinds)
  .map((extension) => `.${extension}`)
  .join(',');
export const attachmentHint =
  'Photos, MP4 videos, audio, PDFs, Word, Excel and PowerPoint files, CSV and text · up to 500 MB';

const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name.trim())?.[1].toLowerCase() ?? '';
/** The content type to declare for a chosen file, from its extension (null when the type is not supported). */
export const uploadType = (file: { name: string }) => kinds[extension(file.name)]?.type ?? null;
/** What kind of file a stored content type is. */
export function category(contentType: string): FileCategory | null {
  return (
    Object.values(kinds).find((kind) => kind.type === contentType)?.category ??
    (contentType.startsWith('image/') ? 'IMAGE' : null)
  );
}
/** Why this file cannot be uploaded, or null when it can. */
export function attachmentProblem(file: { name: string; size: number }) {
  if (!uploadType(file))
    return `${file.name} is not a supported file. Use a photo, MP4 video, AAC, MP3 or WAV audio, PDF, Word, Excel or PowerPoint file, CSV or text.`;
  if (file.size <= 0) return `${file.name} is empty.`;
  if (file.size > ATTACHMENT_MAX_BYTES) return `${file.name} is larger than 500 MB.`;
  return null;
}
/** How the viewer shows a file: images, PDFs, video and audio open in the browser; documents and text are downloaded. */
export function previewKind(contentType: string): 'image' | 'pdf' | 'video' | 'audio' | null {
  const kind = category(contentType);
  return kind === 'IMAGE'
    ? 'image'
    : kind === 'PDF'
      ? 'pdf'
      : kind === 'VIDEO'
        ? 'video'
        : kind === 'AUDIO'
          ? 'audio'
          : null;
}
export const categoryLabels: Record<FileCategory, string> = {
  IMAGE: 'Image',
  VIDEO: 'Video',
  AUDIO: 'Audio',
  PDF: 'PDF',
  WORD: 'Word document',
  EXCEL: 'Excel workbook',
  POWERPOINT: 'PowerPoint presentation',
  TEXT: 'Text file',
};
