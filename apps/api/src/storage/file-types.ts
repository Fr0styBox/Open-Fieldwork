/**
 * Files on jobs, clients and notes. Supported: .csv, .doc/.docx, .pdf, .txt, .ppt/.pptx, .mp4, .jpeg, .png, .gif,
 * .webp, .avif and .aac, .mp3 and .wav audio, up to 500 MB per file. Excel workbooks are added because the client's
 * Files and media filter offers "Excel". The file name must end in one of its type's extensions, so a saved file
 * opens as what it was declared to be.
 */
export const ATTACHMENT_MAX_BYTES = 500_000_000;

export const attachmentTypes = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
  'application/pdf': ['pdf'],
  'text/csv': ['csv'],
  'text/plain': ['txt'],
  'application/msword': ['doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'video/mp4': ['mp4'],
  'audio/aac': ['aac'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
} as const satisfies Record<string, readonly string[]>;
export type AttachmentType = keyof typeof attachmentTypes;
export const attachmentTypeList = Object.keys(attachmentTypes) as [AttachmentType, ...AttachmentType[]];

const extension = (fileName: string) => /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1].toLowerCase() ?? '';
/** Whether the file name ends in an extension of the declared type. */
export const nameMatchesType = (fileName: string, contentType: AttachmentType) =>
  (attachmentTypes[contentType] as readonly string[]).includes(extension(fileName));
/** Images, PDFs, video and audio open in the browser; documents and text are always saved. */
export const opensInBrowser = (contentType: string) =>
  /^(image|video|audio)\//.test(contentType) || contentType === 'application/pdf';
