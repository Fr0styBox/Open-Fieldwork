-- Document styles: the header layout (Basic, Compact, or a #10 window envelope with one or two windows), header style
-- (Clean or Modern), footer text size and client custom fields in the header, and the invoice's return payment stub.
-- Existing companies keep today's look: Basic, Clean, small footer, no client custom fields and no stub.

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "documentFooterSize" TEXT NOT NULL DEFAULT 'SMALL',
ADD COLUMN     "documentHeaderLayout" TEXT NOT NULL DEFAULT 'BASIC',
ADD COLUMN     "documentHeaderStyle" TEXT NOT NULL DEFAULT 'CLEAN',
ADD COLUMN     "invoicePaymentStub" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pdfShowClientCustomFields" BOOLEAN NOT NULL DEFAULT false;


-- Invariants Prisma cannot express.
ALTER TABLE "Company" ADD CONSTRAINT "Company_document_layout_check" CHECK (
  "documentHeaderLayout" IN ('BASIC', 'COMPACT', 'ENVELOPE_SINGLE', 'ENVELOPE_DUAL')
  AND "documentHeaderStyle" IN ('CLEAN', 'MODERN')
  AND "documentFooterSize" IN ('SMALL', 'MEDIUM', 'LARGE'));
