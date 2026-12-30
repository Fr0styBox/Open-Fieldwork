// What a client downloads from
// the portal. The client's own downloads go with the portal link; a staff preview fetches the same files as staff.
export type PortalFile = { kind: 'quote' | 'invoice' | 'receipt'; id: string; number: number };

export const paymentMethodLabels: Record<string, string> = {
  CASH: 'Cash',
  CHECK: 'Check',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

/** The API path (after /api/v1/) and the file name to save. */
export function portalDownload(file: PortalFile, preview: boolean) {
  const id = encodeURIComponent(file.id);
  const own = file.kind === 'receipt' ? `payments/${id}/receipt` : `${file.kind}s/${id}/pdf`;
  const fileName = file.kind === 'receipt' ? `receipt-invoice-${file.number}.pdf` : `${file.kind}-${file.number}.pdf`;
  return { path: preview ? own : `portal/${own}`, fileName };
}
