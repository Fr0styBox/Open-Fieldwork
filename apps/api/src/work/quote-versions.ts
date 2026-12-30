import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';

type Tx = Prisma.TransactionClient;

/**
 * Accepted quote versions. Every approval stores what the client accepted. Editing an approved
 * quote's total, deposit, items or client message supersedes the acceptance and keeps its snapshot.
 */
export const snapshotSelect = {
  number: true,
  title: true,
  description: true,
  propertyId: true,
  subtotalCents: true,
  discountCents: true,
  discountBps: true,
  taxName: true,
  taxComponents: true,
  taxBps: true,
  taxCents: true,
  totalCents: true,
  depositKind: true,
  depositValue: true,
  depositCents: true,
  // The client message and disclaimer the client saw are part of what they accepted.
  clientMessage: true,
  disclaimer: true,
  // The payment schedule, and whether its first installment is the deposit, are accepted terms too.
  scheduleDeposit: true,
  installments: {
    select: { position: true, description: true, kind: true, value: true },
    orderBy: { position: 'asc' as const },
  },
  // The image the client saw on each item.
  lineItems: {
    select: {
      name: true,
      quantity: true,
      unitPriceCents: true,
      unitCostCents: true,
      taxable: true,
      optional: true,
      selected: true,
      totalCents: true,
      position: true,
      imageId: true,
    },
    orderBy: { position: 'asc' as const },
  },
} as const;
type SnapshotSource = Prisma.QuoteGetPayload<{ select: typeof snapshotSelect }>;
export type QuoteSnapshot = Omit<SnapshotSource, 'lineItems'> & {
  lineItems: (Omit<SnapshotSource['lineItems'][number], 'quantity'> & { quantity: string })[];
};

export function buildSnapshot(quote: SnapshotSource): QuoteSnapshot {
  return { ...quote, lineItems: quote.lineItems.map((line) => ({ ...line, quantity: line.quantity.toString() })) };
}

/** The accepted terms an edit is compared against. */
type Terms = {
  clientMessage?: string | null;
  disclaimer?: string | null;
  description: string | null;
  discountCents: number;
  discountBps?: number | null;
  taxName?: string | null;
  taxComponents?: unknown;
  taxBps: number;
  depositKind: string;
  depositValue: number;
  lineItems: {
    name: string;
    quantity: number | string;
    unitPriceCents: number;
    unitCostCents: number;
    taxable: boolean;
    optional?: boolean;
    selected?: boolean;
    imageId?: string | null;
  }[];
};
const normalize = (terms: Terms) =>
  JSON.stringify({
    description: terms.description || null,
    clientMessage: terms.clientMessage || null,
    disclaimer: terms.disclaimer || null,
    discountCents: terms.discountCents,
    discountBps: terms.discountBps ?? null,
    taxName: terms.taxName ?? null,
    taxComponents: terms.taxComponents ?? null,
    taxBps: terms.taxBps,
    depositKind: terms.depositKind,
    depositValue: terms.depositValue,
    // An item image is part of what the client approved; acceptances recorded before images compare as no image.
    lineItems: terms.lineItems.map((line) => [
      line.name,
      Number(line.quantity),
      line.unitPriceCents,
      line.unitCostCents,
      line.taxable,
      line.optional === true,
      line.selected !== false,
      line.imageId ?? null,
    ]),
  });
/** True when an edit changes the accepted terms; a title, due date or property change alone does not. */
export const termsChanged = (accepted: Terms, next: Terms) => normalize(accepted) !== normalize(next);

export async function activeVersion(tx: Tx, quoteId: string) {
  return tx.quoteVersion.findFirst({ where: { quoteId, supersededAt: null } });
}

export type Acceptance =
  | { method: 'PORTAL_TYPED_NAME'; typedName: string; portalAccessId: string; signature?: Buffer }
  // Approved in client hub without signing, when the company does not require signatures.
  | { method: 'PORTAL_APPROVED'; portalAccessId: string }
  | { method: 'STAFF_RECORDED'; acceptedById: string };

/** Store the terms the quote shows now as its new accepted version; call after the status became APPROVED. */
export async function recordAcceptance(
  tx: Tx,
  companyId: string,
  quoteId: string,
  acceptance: Acceptance,
  acceptedAt: Date,
) {
  const quote = await tx.quote.findUniqueOrThrow({ where: { id: quoteId }, select: snapshotSelect });
  const last = await tx.quoteVersion.findFirst({
    where: { quoteId },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  return tx.quoteVersion.create({
    data: {
      companyId,
      quoteId,
      version: (last?.version ?? 0) + 1,
      snapshot: JSON.parse(JSON.stringify(buildSnapshot(quote))) as Prisma.InputJsonValue,
      acceptedAt,
      acceptanceMethod: acceptance.method,
      typedName: acceptance.method === 'PORTAL_TYPED_NAME' ? acceptance.typedName : null,
      portalAccessId:
        acceptance.method === 'PORTAL_TYPED_NAME' || acceptance.method === 'PORTAL_APPROVED'
          ? acceptance.portalAccessId
          : null,
      ...(acceptance.method === 'PORTAL_TYPED_NAME' && acceptance.signature
        ? { signatureImage: Uint8Array.from(acceptance.signature), signatureType: 'image/png' }
        : {}),
      acceptedById: acceptance.method === 'STAFF_RECORDED' ? acceptance.acceptedById : null,
    },
  });
}

/** Remove the standing acceptance before its terms change; the version stays as history. */
export async function supersedeAcceptance(tx: Tx, actor: Actor, quoteId: string) {
  const version = await activeVersion(tx, quoteId);
  if (!version) return null;
  const superseded = await tx.quoteVersion.update({
    where: { id: version.id },
    data: { supersededAt: new Date(), supersededById: actor.id },
  });
  await record(tx, actor, 'quote.acceptance_superseded', 'quote', quoteId, {
    versionId: version.id,
    version: version.version,
  });
  return superseded;
}

/** Versions for staff views: newest first, without the stored snapshot. */
export const versionListSelect = {
  id: true,
  version: true,
  acceptedAt: true,
  acceptanceMethod: true,
  typedName: true,
  signatureType: true,
  supersededAt: true,
  snapshot: false,
} as const;
