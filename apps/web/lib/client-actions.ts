// Pure helpers for the dialogs.
import { mailQueuedTo } from './mail-delivery';
export type TagChoice = '' | 'ADD' | 'REMOVE';
export type ClientDeletion = {
  deletable: boolean;
  blockers: string[];
  message: string | null;
  client: { id: string; name: string };
  removes: {
    properties: number;
    contacts: number;
    tags: number;
    portalLinks: number;
    customFieldValues: number;
    notes?: number;
    tasks?: number;
  };
};
export type BulkDeleteResult = {
  deleted: { id: string; name: string }[];
  kept: { id: string; name: string; blockers: string[]; message: string | null }[];
};

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** The add and remove lists from the per-tag choices. */
export function tagChanges(choices: Record<string, TagChoice>) {
  const add: string[] = [],
    remove: string[] = [];
  for (const [tagId, choice] of Object.entries(choices)) {
    if (choice === 'ADD') add.push(tagId);
    if (choice === 'REMOVE') remove.push(tagId);
  }
  return { add, remove };
}

/** What a tag edit did, from the server's {clients, updated}. */
export function tagEditMessage(result: { clients: number; updated: number }) {
  if (!result.updated)
    return result.clients === 1
      ? 'No change: the client already had those tags.'
      : 'No change: the clients already had those tags.';
  return `Tags updated on ${count(result.updated, 'client', 'clients')}.`;
}

/** The confirmation for a client with no records: what goes with them, and that it cannot be undone. */
export function clientDeletionCopy(name: string, removes: ClientDeletion['removes']) {
  const parts = [
    removes.properties ? count(removes.properties, 'property', 'properties') : '',
    removes.contacts ? count(removes.contacts, 'contact', 'contacts') : '',
    removes.tags ? count(removes.tags, 'tag link', 'tag links') : '',
    removes.portalLinks ? count(removes.portalLinks, 'client hub link', 'client hub links') : '',
    removes.customFieldValues ? count(removes.customFieldValues, 'custom field value', 'custom field values') : '',
    removes.notes ? count(removes.notes, 'note', 'notes') : '',
    removes.tasks ? count(removes.tasks, 'schedule task', 'schedule tasks') : '',
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Delete “${name}” permanently${list ? `, with their ${list}` : ''}? They have no requests, quotes, jobs, invoices, payments or deposits. This cannot be undone.`;
}

/** The summary after a bulk delete: how many went, and who was kept and why. */
export function bulkDeleteMessage(result: BulkDeleteResult) {
  const deleted = result.deleted.length
    ? `Deleted ${count(result.deleted.length, 'client', 'clients')}.`
    : 'No clients were deleted.';
  if (!result.kept.length) return deleted;
  return `${deleted} Kept ${count(result.kept.length, 'client', 'clients')} with records: ${result.kept.map((client) => `${client.name} (${client.blockers.join(', ')})`).join('; ')}.`;
}

/** The header checkbox state for the rows on this page. */
export function pageSelection(selected: string[], pageIds: string[]): 'all' | 'some' | 'none' {
  const chosen = pageIds.filter((id) => selected.includes(id)).length;
  return !pageIds.length || !chosen ? 'none' : chosen === pageIds.length ? 'all' : 'some';
}

/** Who can be chosen, the client first, then active contacts with an email. */
export type EmailRecipient = { key: string; name: string; email: string; contactId: string | null; role: string };
export function emailRecipientChoices(client: {
  name: string;
  email?: string | null;
  contacts?: {
    id: string;
    name: string;
    email?: string | null;
    role?: string | null;
    active?: boolean;
    isBillingContact?: boolean;
  }[];
}): EmailRecipient[] {
  const contacts = (client.contacts ?? [])
    .filter((contact) => contact.active !== false && contact.email)
    .map((contact) => ({
      key: contact.id,
      name: contact.name,
      email: contact.email as string,
      contactId: contact.id,
      role: contact.role || (contact.isBillingContact ? 'Billing contact' : 'Client contact'),
    }));
  return [
    ...(client.email
      ? [{ key: 'client', name: client.name, email: client.email, contactId: null, role: 'Client' }]
      : []),
    ...contacts,
  ];
}

/** The request body for the chosen recipients, or the reason it cannot be sent. */
export function emailRequest(chosen: string[], subject: string, message: string) {
  if (!chosen.length) return { error: 'Choose at least one recipient.' } as const;
  if (!subject.trim()) return { error: 'Enter a subject.' } as const;
  if (!message.trim()) return { error: 'Enter a message.' } as const;
  return {
    body: {
      subject: subject.trim(),
      message: message.trim(),
      includeClient: chosen.includes('client'),
      contactIds: chosen.filter((key) => key !== 'client'),
    },
  } as const;
}

/** What a queued email says, from the server's recipients. */
export function emailQueuedMessage(recipients: string[]) {
  return `Email ${mailQueuedTo(recipients.length === 1 ? recipients[0] : count(recipients.length, 'recipient', 'recipients'))}.`;
}
