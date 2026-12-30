-- Statement settings: the order of a statement's transactions (newest or oldest first)
-- and an optional contract or disclaimer printed at the bottom of each one.
ALTER TABLE "InvoicingSettings"
  ADD COLUMN "statementOrder" TEXT NOT NULL DEFAULT 'NEWEST_FIRST',
  ADD COLUMN "statementDisclaimer" TEXT;
ALTER TABLE "InvoicingSettings" ADD CONSTRAINT "InvoicingSettings_statement_check" CHECK (
  "statementOrder" IN ('NEWEST_FIRST', 'OLDEST_FIRST')
  AND ("statementDisclaimer" IS NULL OR ("statementDisclaimer" = btrim("statementDisclaimer") AND length("statementDisclaimer") BETWEEN 1 AND 5000))
);
