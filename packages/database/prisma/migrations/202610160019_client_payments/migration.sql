-- One offline payment from a client allocated across several of their invoices. Each
-- allocation stays an ordinary Payment, so invoice balances, reminders and the payment reconciliation keep working.
ALTER TABLE "Payment" ADD COLUMN "clientPaymentId" TEXT;

CREATE TABLE "ClientPayment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientPayment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ClientPayment_companyId_clientId_createdAt_idx" ON "ClientPayment"("companyId", "clientId", "createdAt");
CREATE UNIQUE INDEX "ClientPayment_companyId_idempotencyKey_key" ON "ClientPayment"("companyId", "idempotencyKey");
CREATE INDEX "Payment_clientPaymentId_idx" ON "Payment"("clientPaymentId");

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_clientPaymentId_fkey" FOREIGN KEY ("clientPaymentId") REFERENCES "ClientPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- SQL-only invariants. Company-scoped keys keep the client, recorder and allocations in the payment's company.
CREATE UNIQUE INDEX "ClientPayment_company_id_key" ON "ClientPayment"("companyId", id);
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_client_payment_scope_fkey" FOREIGN KEY ("companyId", "clientPaymentId") REFERENCES "ClientPayment"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_record_check" CHECK (
  "amountCents" > 0
  AND method IN ('CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER')
  AND (reference IS NULL OR length(reference) BETWEEN 1 AND 300)
  AND length("idempotencyKey") BETWEEN 8 AND 100);
-- One allocation per invoice within a payment.
CREATE UNIQUE INDEX "Payment_client_payment_invoice_key" ON "Payment"("clientPaymentId", "invoiceId") WHERE "clientPaymentId" IS NOT NULL;

-- A received payment is a fact: neither the payment nor its allocations are changed, relinked or deleted.
CREATE FUNCTION "fieldwork_client_payment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'ClientPayment' THEN
    RAISE EXCEPTION 'ClientPayment_append_only: a recorded client payment is never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  IF TG_OP = 'DELETE' AND OLD."clientPaymentId" IS NOT NULL THEN
    RAISE EXCEPTION 'ClientPayment_append_only: an allocation of a client payment is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."clientPaymentId" IS DISTINCT FROM OLD."clientPaymentId" OR (OLD."clientPaymentId" IS NOT NULL AND (to_jsonb(NEW) <> to_jsonb(OLD)))) THEN
    RAISE EXCEPTION 'ClientPayment_append_only: allocations are not moved or edited' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "ClientPayment_append_only_guard" BEFORE UPDATE OR DELETE ON "ClientPayment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_client_payment_guard"();
CREATE TRIGGER "Payment_allocation_guard" BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_client_payment_guard"();

-- At commit: a client payment has at least one allocation, allocations sum to its amount, use its method and
-- reference, and pay invoices of the same client.
CREATE FUNCTION "fieldwork_check_client_payment"(payment_id TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE header "ClientPayment"%ROWTYPE; allocated BIGINT; allocations INT; foreign_rows INT;
BEGIN
  SELECT * INTO header FROM "ClientPayment" WHERE id = payment_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(p."amountCents"), 0), count(*), count(*) FILTER (WHERE i."clientId" <> header."clientId" OR p.method <> header.method OR p.reference IS DISTINCT FROM header.reference)
    INTO allocated, allocations, foreign_rows
    FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE p."clientPaymentId" = payment_id;
  IF allocations = 0 OR allocated <> header."amountCents" THEN
    RAISE EXCEPTION 'ClientPayment_allocation_check: allocations (%) must sum to the payment (%)', allocated, header."amountCents" USING ERRCODE = '23514', CONSTRAINT = 'ClientPayment_allocation_check';
  END IF;
  IF foreign_rows > 0 THEN
    RAISE EXCEPTION 'ClientPayment_allocation_check: allocations pay the same client''s invoices with the payment''s method and reference' USING ERRCODE = '23514', CONSTRAINT = 'ClientPayment_allocation_check';
  END IF;
END $$;
CREATE FUNCTION "fieldwork_client_payment_reconcile"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'ClientPayment' THEN PERFORM "fieldwork_check_client_payment"(NEW.id);
  ELSIF NEW."clientPaymentId" IS NOT NULL THEN PERFORM "fieldwork_check_client_payment"(NEW."clientPaymentId");
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "ClientPayment_allocation_guard" AFTER INSERT ON "ClientPayment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_client_payment_reconcile"();
CREATE CONSTRAINT TRIGGER "Payment_client_payment_guard" AFTER INSERT ON "Payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_client_payment_reconcile"();
