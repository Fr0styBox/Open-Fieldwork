// Accepted quote versions. The API decides whether an edit removes the acceptance; these helpers only word it.
export type QuoteVersionSummary = {
  id?: string;
  version: number;
  acceptedAt: string;
  acceptanceMethod?: 'PORTAL_TYPED_NAME' | 'PORTAL_APPROVED' | 'STAFF_RECORDED' | 'RECORDED_BEFORE_VERSIONING';
  typedName?: string | null;
  /** Set when the client drew a signature. */ signatureType?: string | null;
  supersededAt?: string | null;
};

export function acceptanceLabel(
  version: Pick<QuoteVersionSummary, 'acceptanceMethod' | 'typedName' | 'signatureType'>,
) {
  if (version.acceptanceMethod === 'PORTAL_TYPED_NAME')
    return `Approved in the client portal by ${version.typedName || 'the client'}${version.signatureType ? ' with a drawn signature' : ''}`;
  if (version.acceptanceMethod === 'PORTAL_APPROVED') return 'Approved in the client portal without a signature';
  if (version.acceptanceMethod === 'STAFF_RECORDED') return 'Approval recorded by staff';
  return 'Approved before version history was kept';
}

/** Editing this quote's accepted terms removes a standing approval, which staff must acknowledge. */
export const editRemovesApproval = (quote: {
  status: string;
  acceptanceRemoved?: boolean;
  acceptance?: QuoteVersionSummary | null;
}) => quote.status === 'APPROVED' && !quote.acceptanceRemoved && !!quote.acceptance;

/** Portal: an approved quote without a standing acceptance was changed after the client approved it. */
export const changedAfterApproval = (quote: { status: string; versions?: unknown[] }) =>
  quote.status === 'APPROVED' && Array.isArray(quote.versions) && quote.versions.length === 0;
