-- Client hub settings and signatures: a client can draw or type their name to approve a quote. Settings: menu
-- visibility (Quotes and Invoices tabs), Require client signatures, Clients can request changes, and Show scheduled
-- time for appointments. Every setting starts on, which is how the portal already behaves. Without required
-- signatures a client approves without signing (PORTAL_APPROVED). A drawn signature is a PNG of at most 1 MiB kept
-- with the accepted version beside the typed name.

ALTER TABLE "Company"
  ADD COLUMN "portalQuotesInvoicesMenu" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "portalRequireSignature" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "portalChangeRequests" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "portalAppointmentTimes" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "QuoteVersion"
  ADD COLUMN "signatureImage" BYTEA,
  ADD COLUMN "signatureType" TEXT;

ALTER TABLE "QuoteVersion" DROP CONSTRAINT "QuoteVersion_record_check";
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_record_check" CHECK (
  version >= 1 AND jsonb_typeof(snapshot) = 'object'
  AND (("acceptanceMethod" = 'PORTAL_TYPED_NAME' AND "typedName" IS NOT NULL AND length("typedName") BETWEEN 1 AND 200 AND "portalAccessId" IS NOT NULL AND "acceptedById" IS NULL)
    OR ("acceptanceMethod" = 'PORTAL_APPROVED' AND "typedName" IS NULL AND "portalAccessId" IS NOT NULL AND "acceptedById" IS NULL)
    OR ("acceptanceMethod" = 'STAFF_RECORDED' AND "acceptedById" IS NOT NULL AND "typedName" IS NULL AND "portalAccessId" IS NULL)
    OR ("acceptanceMethod" = 'RECORDED_BEFORE_VERSIONING' AND "typedName" IS NULL AND "portalAccessId" IS NULL AND "acceptedById" IS NULL))
  AND ("supersededById" IS NULL OR "supersededAt" IS NOT NULL)
  -- A drawn signature goes with a portal approval that names the signer.
  AND (("signatureImage" IS NULL AND "signatureType" IS NULL)
    OR ("acceptanceMethod" = 'PORTAL_TYPED_NAME' AND "signatureImage" IS NOT NULL AND "signatureType" IS NOT NULL AND "signatureType" = 'image/png' AND octet_length("signatureImage") BETWEEN 1 AND 1048576)));
