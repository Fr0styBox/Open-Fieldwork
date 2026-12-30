-- "Estimate" wording for quotes in the client hub, PDFs and emails; the client-view defaults that new quotes and
-- invoices start from (quantities, unit prices, line totals, totals and tax, the quote signature line; the invoice
-- late stamp and account balance); the quote deposit language; the job signature line; and the invoice paid date.
-- Each quote gains a signature line choice and each invoice its own client view. Existing companies, quotes and
-- invoices keep today's look: everything shown, no Estimate wording, no signature lines, stamps, balances or paid
-- dates.

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "invoiceShowAccountBalance" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "invoiceShowLateStamp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "invoiceShowLineTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "invoiceShowPaidDate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "invoiceShowQuantities" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "invoiceShowUnitPrices" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "jobShowSignatureLine" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quoteAsEstimate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quoteDepositText" TEXT,
ADD COLUMN     "quoteShowLineTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quoteShowQuantities" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quoteShowSignatureLine" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quoteShowTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quoteShowUnitPrices" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "showSignatureLine" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "showAccountBalance" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "showLateStamp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "showLineTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "showQuantities" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "showUnitPrices" BOOLEAN NOT NULL DEFAULT true;


-- Invariant Prisma cannot express: the deposit language is trimmed text of 1-1000 characters, or none.
ALTER TABLE "Company" ADD CONSTRAINT "Company_quote_deposit_text_check" CHECK (
  "quoteDepositText" IS NULL OR (length("quoteDepositText") BETWEEN 1 AND 1000 AND "quoteDepositText" = btrim("quoteDepositText")));
