// The export routes for the chosen format and tags.
export type ExportFormat = 'csv' | 'vcard';
/** `client-exports/csv` or `client-exports/vcard`, limited to clients with every chosen tag (each once, in the order chosen). */
export function exportPath(format: ExportFormat, tagIds: string[]) {
  const unique = Array.from(new Set(tagIds.filter(Boolean)));
  return `client-exports/${format}${unique.length ? `?${new URLSearchParams({ tagIds: unique.join(',') }).toString()}` : ''}`;
}
