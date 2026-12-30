import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { normalizeLabel } from '../crm/contact-policy';

type Tx = Prisma.TransactionClient;

/**
 * A request or online booking link can carry UTM tags. A client created by that submission keeps them (first touch)
 * and its lead source is filled from utm_source. An answered lead source question wins over the link; a matched
 * existing client keeps its own lead source and tags; an inactive lead source of that name is not used.
 */
const tag = z
  .string()
  .trim()
  .max(200)
  .optional()
  .transform((value) => value || undefined);
export const trackingInput = z.object({ source: tag, medium: tag, campaign: tag, term: tag, content: tag }).strict();
export type LinkTracking = z.infer<typeof trackingInput>;

/** The client columns for the link's tags (only those given). */
export const utmFields = (tracking: LinkTracking | undefined) => ({
  utmSource: tracking?.source ?? null,
  utmMedium: tracking?.medium ?? null,
  utmCampaign: tracking?.campaign ?? null,
  utmTerm: tracking?.term ?? null,
  utmContent: tracking?.content ?? null,
});
export const hasTracking = (tracking: LinkTracking | undefined) => !!tracking && Object.values(tracking).some(Boolean);
/** Lead source names are at most 100 characters (the lead source form's limit). */
export const leadSourceName = (source: string) => source.trim().slice(0, 100).trim();

/**
 * The lead source utm_source names: the company's source with that name (ignoring case and width), or a new one; an
 * inactive source of that name gives none, since inactive sources are not chosen for new clients.
 */
export async function trackedLeadSource(tx: Tx, companyId: string, source: string | undefined) {
  const name = source ? leadSourceName(source) : '';
  if (!name) return { leadSourceId: null, created: false };
  const normalizedName = normalizeLabel(name);
  const existing = await tx.leadSource.findUnique({
    where: { companyId_normalizedName: { companyId, normalizedName } },
    select: { id: true, active: true },
  });
  if (existing) return { leadSourceId: existing.active ? existing.id : null, created: false };
  // Two submissions with a new source at once both end with the one source (ON CONFLICT DO NOTHING).
  const created = await tx.leadSource.upsert({
    where: { companyId_normalizedName: { companyId, normalizedName } },
    create: { companyId, name, normalizedName },
    update: {},
    select: { id: true, active: true },
  });
  return { leadSourceId: created.active ? created.id : null, created: true };
}
