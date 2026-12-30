/**
 * The outbox states that mean an email left Open Fieldwork. DELIVERED_LOCAL is a capture
 * by the local Mailpit sandbox; DELIVERED is acceptance by the configured SMTP relay. Reminders keep the same word.
 */
export const DELIVERED_STATUSES = ['DELIVERED_LOCAL', 'DELIVERED'] as const;
export type DeliveredStatus = (typeof DELIVERED_STATUSES)[number];
export const isDelivered = (status: string | null | undefined): status is DeliveredStatus =>
  status === 'DELIVERED_LOCAL' || status === 'DELIVERED';
