/** A sample quote, invoice or job PDF drawn with the settings being edited, before they are saved. */
export type PreviewKind = 'QUOTE' | 'INVOICE' | 'JOB';
export const previewKinds: { value: PreviewKind; label: string }[] = [
  { value: 'QUOTE', label: 'Quote' },
  { value: 'INVOICE', label: 'Invoice' },
  { value: 'JOB', label: 'Job' },
];
/** The sample that matches a Client document settings tab. */
export const previewKindForTab = (tab: 'quotes' | 'invoices' | 'jobs'): PreviewKind =>
  tab === 'quotes' ? 'QUOTE' : tab === 'invoices' ? 'INVOICE' : 'JOB';
/** The preview request: the sample's kind and only the unsaved settings given. */
export function previewRequest(
  kind: PreviewKind,
  unsaved: { branding?: Record<string, unknown> | null; documents?: Record<string, unknown> | null } = {},
) {
  return {
    kind,
    ...(unsaved.branding ? { branding: unsaved.branding } : {}),
    ...(unsaved.documents ? { documents: unsaved.documents } : {}),
  };
}
/** "Sample quote PDF" for the frame's title. */
export const previewTitle = (kind: PreviewKind) =>
  `Sample ${previewKinds.find((item) => item.value === kind)?.label.toLowerCase() ?? 'document'} PDF`;
