// Staff open the client portal read-only. Pure helpers.
export type PreviewTarget = { clientId: string; documentId: string | null; back: string };

const safeId = (value: string | null) => (value && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null);
/** Where staff come back to: the document they previewed, else the client. Only in-app paths are accepted. */
const safeBack = (value: string | null, clientId: string) =>
  value && /^\/(clients|quotes|invoices)\/[A-Za-z0-9_-]{1,100}$/.test(value) ? value : `/clients/${clientId}`;

/** The preview a portal URL asks for (`/portal?preview=<clientId>&document=<id>&back=<path>`), or null for a client's own link. */
export function previewTarget(search: string): PreviewTarget | null {
  const params = new URLSearchParams(search);
  const clientId = safeId(params.get('preview'));
  if (!clientId) return null;
  return { clientId, documentId: safeId(params.get('document')), back: safeBack(params.get('back'), clientId) };
}

/** The link staff follow to preview a client's portal, optionally opening one quote or invoice. */
export function previewHref(clientId: string, document?: { id: string; kind: 'quotes' | 'invoices' }) {
  const params = new URLSearchParams({ preview: clientId });
  if (document) {
    params.set('document', document.id);
    params.set('back', `/${document.kind}/${document.id}`);
  }
  return `/portal?${params}`;
}

export const previewNotice = (clientName: string) =>
  `Preview of ${clientName}'s client portal. It is read-only: approving or changing quotes, choosing optional items, confirming visits and sending requests are turned off. No link is created and the client's own link is not changed.`;
