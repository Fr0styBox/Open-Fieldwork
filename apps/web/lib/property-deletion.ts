// Properties: what the delete-property dialog says. Pure helpers.
export type PropertyDeletion = {
  deletable: boolean;
  blockers: string[];
  message: string | null;
  removes: { contacts: number; customFieldValues: number };
};

/** The confirmation for an unused property: what goes with it, and that it cannot be undone. */
export function propertyDeletionCopy(label: string, removes: PropertyDeletion['removes']) {
  const parts = [
    removes.contacts
      ? `${removes.contacts === 1 ? 'its link to 1 contact' : `its links to ${removes.contacts} contacts`}`
      : '',
    removes.customFieldValues
      ? `${removes.customFieldValues === 1 ? '1 custom field value' : `${removes.customFieldValues} custom field values`}`
      : '',
  ].filter(Boolean);
  return `Delete “${label}” permanently${parts.length ? `, with ${parts.join(' and ')}` : ''}? No requests, quotes, jobs or invoices use it. This cannot be undone.`;
}
