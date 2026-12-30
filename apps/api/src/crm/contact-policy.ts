import { z } from 'zod';

export interface BillingContact {
  id: string;
  name: string;
  email: string | null;
  active: boolean;
  isBillingContact: boolean;
  properties: { propertyId: string }[];
}
export interface BillingClient {
  name: string;
  email: string | null;
  contacts: BillingContact[];
}
export interface BillingRecipient {
  name: string;
  email: string;
  source: 'PRIMARY' | 'CONTACT';
  contactId?: string;
}
/** Service properties a document covers; a single property or none behaves exactly like the legacy rule. */
export type PropertyScope = readonly (string | null)[];
export function propertyScope(value: string | null | undefined | PropertyScope): PropertyScope {
  if (typeof value === 'string' || value == null) return [value ?? null];
  return value.length ? value : [null];
}
export function contactCoversProperties(
  contact: Pick<BillingContact, 'properties'>,
  propertyIds: string | null | undefined | PropertyScope,
) {
  return (
    !contact.properties.length ||
    propertyScope(propertyIds).every((id) => id !== null && contact.properties.some((link) => link.propertyId === id))
  );
}
export function billingRecipientsForProperties(
  client: BillingClient,
  propertyIds: string | null | undefined | PropertyScope,
): BillingRecipient[] {
  const scoped = {
    ...client,
    contacts: client.contacts
      .filter((contact) => contactCoversProperties(contact, propertyIds))
      .map((contact) => ({ ...contact, properties: [] })),
  };
  return billingRecipients(scoped, null);
}
export function excludedBillingRecipientsForProperties(
  client: BillingClient,
  propertyIds: PropertyScope,
): { recipient: BillingRecipient; reason: 'NOT_AUTHORIZED_FOR_ALL_PROPERTIES' }[] {
  return client.contacts
    .filter((contact) => !contactCoversProperties(contact, propertyIds))
    .flatMap((contact) =>
      billingRecipients({ name: client.name, email: null, contacts: [{ ...contact, properties: [] }] }, null).map(
        (recipient) => ({ recipient, reason: 'NOT_AUTHORIZED_FOR_ALL_PROPERTIES' as const }),
      ),
    );
}
/** A property contact receives billing only for their assigned service location. */
export function billingRecipients(client: BillingClient, propertyId?: string | null): BillingRecipient[] {
  const result: BillingRecipient[] = [];
  const seen = new Set<string>();
  const add = (entry: BillingRecipient) => {
    const email = entry.email.trim();
    if (!z.string().email().max(320).safeParse(email).success) return;
    const key = email.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ ...entry, email });
  };
  if (client.email) add({ name: client.name, email: client.email, source: 'PRIMARY' });
  for (const contact of client.contacts) {
    if (!contact.active || !contact.isBillingContact || !contact.email) continue;
    if (contact.properties.length && !contact.properties.some((link) => link.propertyId === propertyId)) continue;
    add({
      name: contact.name,
      email: contact.email,
      source: 'CONTACT',
      contactId: contact.id,
    });
  }
  return result;
}
export const normalizeLabel = (name: string) => name.trim().normalize('NFKC').toLowerCase();
export interface ActiveWorkCounts {
  requests: number;
  quotes: number;
  jobs: number;
  invoices: number;
}
export function hasActiveWork(counts: ActiveWorkCounts) {
  return Object.values(counts).some((count) => count > 0);
}
