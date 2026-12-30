-- A provider-neutral core for online invoice payments, first with a local simulated gateway
-- (docs/features/payments.md). A client pays in the client hub; Open Fieldwork records the invoice payment only when
-- the provider confirms it. No stored row changes: online payments are off for every company and no online payment
-- exists.

ALTER TABLE "Company" ADD COLUMN "acceptOnlinePayments" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "OnlinePayment" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "method" TEXT,
  "providerPaymentId" TEXT,
  "failureCode" TEXT,
  "reviewReason" TEXT,
  "paymentId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OnlinePayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OnlinePayment_paymentId_key" ON "OnlinePayment"("paymentId");
CREATE UNIQUE INDEX "OnlinePayment_provider_sessionId_key" ON "OnlinePayment"("provider", "sessionId");
CREATE INDEX "OnlinePayment_companyId_invoiceId_createdAt_idx" ON "OnlinePayment"("companyId", "invoiceId", "createdAt");
CREATE INDEX "OnlinePayment_status_expiresAt_idx" ON "OnlinePayment"("status", "expiresAt");
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The states (unknown counts as a refusal): only a SUCCEEDED row has its payment, only a PENDING one is unfinished, only a
-- REVIEW row has a review reason and only a FAILED one a failure code.
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_state_check" CHECK (coalesce(
  "status" IN ('PENDING','SUCCEEDED','REVIEW','FAILED','CANCELED','EXPIRED') AND
  "amountCents" > 0 AND "amountCents" <= 100000000 AND
  "currency" ~ '^[A-Z]{3}$' AND "provider" ~ '^[a-z][a-z0-9_]{1,30}$' AND length("sessionId") BETWEEN 8 AND 200 AND
  (("status" = 'SUCCEEDED') = ("paymentId" IS NOT NULL)) AND
  (("status" = 'PENDING') = ("completedAt" IS NULL)) AND
  (("status" = 'REVIEW') = ("reviewReason" IS NOT NULL)) AND
  ("failureCode" IS NULL OR "status" = 'FAILED') AND
  ("method" IS NULL OR "method" ~ '^[A-Z_]{2,20}$') AND
  ("providerPaymentId" IS NULL OR length("providerPaymentId") BETWEEN 1 AND 200),
  false));

-- The company of the invoice and client, and the payment it records: the same invoice and amount, made by card online.
CREATE FUNCTION "OnlinePayment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invoice RECORD; payment RECORD;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."companyId", NEW."invoiceId", NEW."clientId", NEW."provider", NEW."sessionId", NEW."amountCents", NEW."currency", NEW."expiresAt", NEW."createdAt")
       IS DISTINCT FROM (OLD."companyId", OLD."invoiceId", OLD."clientId", OLD."provider", OLD."sessionId", OLD."amountCents", OLD."currency", OLD."expiresAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'An online payment keeps its invoice, provider session and amount' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
    IF OLD."status" <> 'PENDING' AND ROW(NEW."status", NEW."paymentId", NEW."method", NEW."providerPaymentId", NEW."failureCode", NEW."reviewReason", NEW."completedAt") IS DISTINCT FROM ROW(OLD."status", OLD."paymentId", OLD."method", OLD."providerPaymentId", OLD."failureCode", OLD."reviewReason", OLD."completedAt") THEN
      RAISE EXCEPTION 'A finished online payment does not change' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  SELECT "companyId", "clientId" INTO invoice FROM "Invoice" WHERE "id" = NEW."invoiceId";
  IF invoice."companyId" IS DISTINCT FROM NEW."companyId" OR invoice."clientId" IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'An online payment belongs to its invoice''s company and client' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
  END IF;
  IF NEW."paymentId" IS NOT NULL THEN
    SELECT "invoiceId", "amountCents", "method", "companyId" INTO payment FROM "Payment" WHERE "id" = NEW."paymentId";
    IF payment."invoiceId" IS DISTINCT FROM NEW."invoiceId" OR payment."amountCents" IS DISTINCT FROM NEW."amountCents" OR payment."companyId" IS DISTINCT FROM NEW."companyId" OR payment."method" IS DISTINCT FROM 'CARD' THEN
      RAISE EXCEPTION 'An online payment''s payment is the same card payment on the same invoice' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OnlinePayment_guard" BEFORE INSERT OR UPDATE ON "OnlinePayment" FOR EACH ROW EXECUTE FUNCTION "OnlinePayment_guard"();
-- Online payments are kept (no deletes).
CREATE FUNCTION "OnlinePayment_keep"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Online payments are kept' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_keep';
END $$;
CREATE TRIGGER "OnlinePayment_keep" BEFORE DELETE ON "OnlinePayment" FOR EACH ROW EXECUTE FUNCTION "OnlinePayment_keep"();

CREATE TABLE "PaymentProviderEvent" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "onlinePaymentId" TEXT,
  "outcome" TEXT NOT NULL,
  "payloadSha256" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentProviderEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentProviderEvent_provider_eventId_key" ON "PaymentProviderEvent"("provider", "eventId");
CREATE INDEX "PaymentProviderEvent_onlinePaymentId_idx" ON "PaymentProviderEvent"("onlinePaymentId");
ALTER TABLE "PaymentProviderEvent" ADD CONSTRAINT "PaymentProviderEvent_onlinePaymentId_fkey" FOREIGN KEY ("onlinePaymentId") REFERENCES "OnlinePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentProviderEvent" ADD CONSTRAINT "PaymentProviderEvent_check" CHECK (coalesce(
  "provider" ~ '^[a-z][a-z0-9_]{1,30}$' AND length("eventId") BETWEEN 1 AND 200 AND "type" ~ '^[a-z_.]{3,60}$' AND
  "outcome" IN ('APPLIED','REVIEW','FAILED','CANCELED','EXPIRED','IGNORED','UNKNOWN_SESSION') AND "payloadSha256" ~ '^[0-9a-f]{64}$',
  false));
