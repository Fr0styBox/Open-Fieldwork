-- Quote salesperson (carried to the job and its single-job invoices), client message, contract/
-- disclaimer with a company default, and the client-view toggles for the quote PDF and portal.
ALTER TABLE "Company" ADD COLUMN "quoteDisclaimer" TEXT;
ALTER TABLE "Quote" ADD COLUMN "clientMessage" TEXT,
ADD COLUMN "disclaimer" TEXT,
ADD COLUMN "salespersonId" TEXT,
ADD COLUMN "showLineTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "showQuantities" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "showTotals" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "showUnitPrices" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Job" ADD COLUMN "salespersonId" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "salespersonId" TEXT;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Job" ADD CONSTRAINT "Job_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- SQL-only invariants: the salesperson is a user of the same company; texts are bounded and never empty.
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Job" ADD CONSTRAINT "Job_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_client_details_check" CHECK (
  ("clientMessage" IS NULL OR length("clientMessage") BETWEEN 1 AND 4000)
  AND (disclaimer IS NULL OR length(disclaimer) BETWEEN 1 AND 5000));
ALTER TABLE "Company" ADD CONSTRAINT "Company_quote_disclaimer_check" CHECK ("quoteDisclaimer" IS NULL OR length("quoteDisclaimer") BETWEEN 1 AND 5000);

-- Corrective replacement of the quote acceptance guard (migration 016 is applied and stays unchanged): the client message and
-- disclaimer the client saw are accepted terms too, frozen while an acceptance stands. Unchanged otherwise.
CREATE OR REPLACE FUNCTION "fieldwork_quote_acceptance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE standing boolean;
BEGIN
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."taxBps", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW.description, NEW."clientId", NEW."clientMessage", NEW.disclaimer)
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."taxBps", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD.description, OLD."clientId", OLD."clientMessage", OLD.disclaimer) THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;
