-- Approve & Pay Deposit on the online payment core (migration 102): a client pays a quote's required deposit online
-- in the client hub. An online payment is now for an invoice (its balance, recorded as a payment) or for a quote (its
-- deposit still to collect, recorded as a deposit), never both. No stored row changes.

ALTER TABLE "OnlinePayment" ALTER COLUMN "invoiceId" DROP NOT NULL;
ALTER TABLE "OnlinePayment" ADD COLUMN "quoteId" TEXT;
ALTER TABLE "OnlinePayment" ADD COLUMN "depositId" TEXT;
CREATE UNIQUE INDEX "OnlinePayment_depositId_key" ON "OnlinePayment"("depositId");
CREATE INDEX "OnlinePayment_companyId_quoteId_createdAt_idx" ON "OnlinePayment"("companyId", "quoteId", "createdAt");
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Migration 102's states, with a SUCCEEDED row holding its payment or its deposit (unknown counts as a refusal).
ALTER TABLE "OnlinePayment" DROP CONSTRAINT "OnlinePayment_state_check";
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_state_check" CHECK (coalesce(
  "status" IN ('PENDING','SUCCEEDED','REVIEW','FAILED','CANCELED','EXPIRED') AND
  "amountCents" > 0 AND "amountCents" <= 100000000 AND
  "currency" ~ '^[A-Z]{3}$' AND "provider" ~ '^[a-z][a-z0-9_]{1,30}$' AND length("sessionId") BETWEEN 8 AND 200 AND
  (("status" = 'SUCCEEDED') = ("paymentId" IS NOT NULL OR "depositId" IS NOT NULL)) AND
  (("status" = 'PENDING') = ("completedAt" IS NULL)) AND
  (("status" = 'REVIEW') = ("reviewReason" IS NOT NULL)) AND
  ("failureCode" IS NULL OR "status" = 'FAILED') AND
  ("method" IS NULL OR "method" ~ '^[A-Z_]{2,20}$') AND
  ("providerPaymentId" IS NULL OR length("providerPaymentId") BETWEEN 1 AND 200),
  false));
-- One target: an invoice (with a payment when it succeeds) or a quote (with a deposit when it succeeds).
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_target_check" CHECK (coalesce(
  ("invoiceId" IS NULL) <> ("quoteId" IS NULL) AND
  ("paymentId" IS NULL OR "invoiceId" IS NOT NULL) AND
  ("depositId" IS NULL OR "quoteId" IS NOT NULL),
  false));

-- Replaces migration 102's guard: the target and amount never change, a finished row never changes again, the row
-- belongs to its invoice's or quote's company and client, and what it recorded is the same card money on the same target.
CREATE OR REPLACE FUNCTION "OnlinePayment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target RECORD; payment RECORD; deposit RECORD;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."companyId", NEW."invoiceId", NEW."quoteId", NEW."clientId", NEW."provider", NEW."sessionId", NEW."amountCents", NEW."currency", NEW."expiresAt", NEW."createdAt")
       IS DISTINCT FROM (OLD."companyId", OLD."invoiceId", OLD."quoteId", OLD."clientId", OLD."provider", OLD."sessionId", OLD."amountCents", OLD."currency", OLD."expiresAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'An online payment keeps its invoice or quote, provider session and amount' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
    IF OLD."status" <> 'PENDING' AND ROW(NEW."status", NEW."paymentId", NEW."depositId", NEW."method", NEW."providerPaymentId", NEW."failureCode", NEW."reviewReason", NEW."completedAt") IS DISTINCT FROM ROW(OLD."status", OLD."paymentId", OLD."depositId", OLD."method", OLD."providerPaymentId", OLD."failureCode", OLD."reviewReason", OLD."completedAt") THEN
      RAISE EXCEPTION 'A finished online payment does not change' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  IF NEW."invoiceId" IS NOT NULL THEN
    SELECT "companyId", "clientId" INTO target FROM "Invoice" WHERE "id" = NEW."invoiceId";
  ELSE
    SELECT "companyId", "clientId" INTO target FROM "Quote" WHERE "id" = NEW."quoteId";
  END IF;
  IF target."companyId" IS DISTINCT FROM NEW."companyId" OR target."clientId" IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'An online payment belongs to its invoice''s or quote''s company and client' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
  END IF;
  IF NEW."paymentId" IS NOT NULL THEN
    SELECT "invoiceId", "amountCents", "method", "companyId" INTO payment FROM "Payment" WHERE "id" = NEW."paymentId";
    IF payment."invoiceId" IS DISTINCT FROM NEW."invoiceId" OR payment."amountCents" IS DISTINCT FROM NEW."amountCents" OR payment."companyId" IS DISTINCT FROM NEW."companyId" OR payment."method" IS DISTINCT FROM 'CARD' THEN
      RAISE EXCEPTION 'An online payment''s payment is the same card payment on the same invoice' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  IF NEW."depositId" IS NOT NULL THEN
    SELECT "quoteId", "clientId", "amountCents", "method", "companyId" INTO deposit FROM "Deposit" WHERE "id" = NEW."depositId";
    IF deposit."quoteId" IS DISTINCT FROM NEW."quoteId" OR deposit."clientId" IS DISTINCT FROM NEW."clientId" OR deposit."amountCents" IS DISTINCT FROM NEW."amountCents" OR deposit."companyId" IS DISTINCT FROM NEW."companyId" OR deposit."method" IS DISTINCT FROM 'CARD' THEN
      RAISE EXCEPTION 'An online payment''s deposit is the same card deposit for the same quote' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  RETURN NEW;
END $$;
