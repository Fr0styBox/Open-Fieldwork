-- A quote, job or invoice discount may be a percentage of its subtotal. The stored cents stay
-- authoritative for totals; the percentage records how they were derived. Existing documents keep fixed amounts.
ALTER TABLE "Quote" ADD COLUMN     "discountBps" INTEGER;
ALTER TABLE "Job" ADD COLUMN     "discountBps" INTEGER;
ALTER TABLE "Invoice" ADD COLUMN     "discountBps" INTEGER;

-- SQL-only invariants: a percentage is 0.01%–100% and its cents are that share of the subtotal, rounded half up.
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_discount_percent_check" CHECK ("discountBps" IS NULL OR ("discountBps" BETWEEN 1 AND 10000 AND "discountCents" = ("subtotalCents"::bigint * "discountBps" + 5000) / 10000));
ALTER TABLE "Job" ADD CONSTRAINT "Job_discount_percent_check" CHECK ("discountBps" IS NULL OR ("discountBps" BETWEEN 1 AND 10000 AND "discountCents" = ("subtotalCents"::bigint * "discountBps" + 5000) / 10000));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_discount_percent_check" CHECK ("discountBps" IS NULL OR ("discountBps" BETWEEN 1 AND 10000 AND "discountCents" = ("subtotalCents"::bigint * "discountBps" + 5000) / 10000));

-- Corrective replacement of the quote acceptance guard (as last replaced by migration 021, which stays unchanged): the discount
-- percentage the client accepted is frozen with the other terms while an acceptance stands.
CREATE OR REPLACE FUNCTION "fieldwork_quote_acceptance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE standing boolean;
BEGIN
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."discountBps", NEW."taxBps", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW.description, NEW."clientId", NEW."clientMessage", NEW.disclaimer)
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."discountBps", OLD."taxBps", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD.description, OLD."clientId", OLD."clientMessage", OLD.disclaimer) THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;
