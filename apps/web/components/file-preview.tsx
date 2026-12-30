'use client';

import { FileSpreadsheet, FileText, Film, Music, Presentation } from 'lucide-react';
import { category, categoryLabels, previewKind } from '@/lib/file-types';

/** The icon for a file that has no image thumbnail. */
export function FileIcon({ contentType, size }: { contentType: string; size: number }) {
  const kind = category(contentType);
  return kind === 'VIDEO' ? (
    <Film size={size} />
  ) : kind === 'AUDIO' ? (
    <Music size={size} />
  ) : kind === 'EXCEL' ? (
    <FileSpreadsheet size={size} />
  ) : kind === 'POWERPOINT' ? (
    <Presentation size={size} />
  ) : (
    <FileText size={size} />
  );
}

/** The viewer's large view: an image, a PDF, a video or audio player, or a note that the file is downloaded to open. */
export function FilePreview({ url, fileName, contentType }: { url: string; fileName: string; contentType: string }) {
  const kind = previewKind(contentType);
  if (kind === 'image') return <img src={url} alt={fileName} />;
  if (kind === 'pdf') return <iframe src={url} title={`Preview of ${fileName}`} />;
  if (kind === 'video') return <video src={url} controls preload="metadata" aria-label={`Video ${fileName}`} />;
  if (kind === 'audio')
    return (
      <div className="file-no-preview">
        <Music size={36} />
        <audio src={url} controls preload="metadata" aria-label={`Audio ${fileName}`} />
      </div>
    );
  const label = categoryLabels[category(contentType) ?? 'TEXT'];
  return (
    <div className="file-no-preview" role="note">
      <FileIcon contentType={contentType} size={36} />
      <p>{label}s are not shown here. Download this one to open it on your device.</p>
    </div>
  );
}
