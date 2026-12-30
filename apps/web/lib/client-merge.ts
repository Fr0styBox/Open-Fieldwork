// Pure helpers for the merge confirmation.
export type MergePreview = {
  primary: { id: string; name: string };
  secondary: { id: string; name: string };
  moves: Record<string, number>;
  fills: string[];
  keepsAsContact: { email: string | null; phone: string | null } | null;
  keepsNotesAsNote: boolean;
  portalLinksStopped: number;
};
const moveLabels: [string, string, string][] = [
  ['properties', 'property', 'properties'],
  ['requests', 'request', 'requests'],
  ['quotes', 'quote', 'quotes'],
  ['jobs', 'job', 'jobs'],
  ['invoices', 'invoice', 'invoices'],
  ['payments', 'payment', 'payments'],
  ['deposits', 'deposit', 'deposits'],
  ['initialBalances', 'initial balance', 'initial balances'],
  ['chemicalTreatments', 'chemical treatment', 'chemical treatments'],
  ['notes', 'note', 'notes'],
  ['files', 'file', 'files'],
  ['contacts', 'contact', 'contacts'],
  ['tags', 'tag', 'tags'],
  ['customFields', 'custom field value', 'custom field values'],
  ['messages', 'sent message', 'sent messages'],
  ['tasks', 'schedule task', 'schedule tasks'],
];
const fillLabels: Record<string, string> = {
  email: 'email',
  phone: 'phone',
  billingAddress: 'billing address',
  notes: 'internal notes',
  leadSourceId: 'lead source',
  utmSource: 'UTM source',
  utmMedium: 'UTM medium',
  utmCampaign: 'UTM campaign',
  utmTerm: 'UTM term',
  utmContent: 'UTM content',
};
const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

/** "3 jobs", "1 invoice" … for what moves (nothing listed when nothing of a kind moves). */
export const mergeMoveLines = (moves: Record<string, number>) =>
  moveLabels
    .filter(([key]) => (moves[key] ?? 0) > 0)
    .map(([key, one, many]) => `${moves[key]} ${moves[key] === 1 ? one : many}`);
/** What the primary takes from the secondary besides its records. */
export function mergeDetailLines(
  preview: Pick<MergePreview, 'fills' | 'keepsAsContact' | 'keepsNotesAsNote' | 'portalLinksStopped'>,
  names: { primary: string; secondary: string },
) {
  const lines: string[] = [];
  if (preview.fills.length)
    lines.push(
      `${names.primary}'s empty ${listed(preview.fills.map((field) => fillLabels[field] ?? field))} ${preview.fills.length === 1 ? 'is' : 'are'} filled from ${names.secondary}.`,
    );
  if (preview.keepsAsContact)
    lines.push(
      `${names.secondary}'s ${listed([preview.keepsAsContact.email ? `email ${preview.keepsAsContact.email}` : '', preview.keepsAsContact.phone ? `phone ${preview.keepsAsContact.phone}` : ''].filter(Boolean))} ${preview.keepsAsContact.email && preview.keepsAsContact.phone ? 'are' : 'is'} kept as a contact.`,
    );
  if (preview.keepsNotesAsNote) lines.push(`${names.secondary}'s internal notes are kept as a note.`);
  if (preview.portalLinksStopped)
    lines.push(
      `${names.secondary}'s client hub ${preview.portalLinksStopped === 1 ? 'link stops' : 'links stop'} working.`,
    );
  return lines;
}
