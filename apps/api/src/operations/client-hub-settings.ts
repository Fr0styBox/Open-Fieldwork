import { z } from 'zod';

/**
 * Menu visibility adds the Quotes and Invoices tabs; Require client signatures prompts clients to sign when
 * approving; Clients can request changes adds the Request Changes button; Show scheduled time for appointments adds
 * times to the appointment list. All start on (migration 069).
 */
export const clientHubSettingsFields = {
  portalQuotesInvoicesMenu: z.boolean().optional(),
  portalRequireSignature: z.boolean().optional(),
  portalChangeRequests: z.boolean().optional(),
  portalAppointmentTimes: z.boolean().optional(),
};
export const clientHubSettingsSelect = {
  portalQuotesInvoicesMenu: true,
  portalRequireSignature: true,
  portalChangeRequests: true,
  portalAppointmentTimes: true,
} as const;

/** A drawn signature arrives as a PNG data URL of at most 1 MiB, as on signed jobs. */
export const MAX_PORTAL_SIGNATURE_BYTES = 1024 * 1024;
export const signatureDataUrl = z
  .string()
  .max(Math.ceil(MAX_PORTAL_SIGNATURE_BYTES / 3) * 4 + 30)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/, 'The signature must be a PNG image');
