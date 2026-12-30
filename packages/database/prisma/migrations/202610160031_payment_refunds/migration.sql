-- Offline refunds of invoice payments. There is no card processor, so a refund records money returned outside Open
-- Fieldwork; the payment stays as received and the invoice paid amount becomes payments minus refunds plus applied
-- deposits. Unapplied deposits can be voided as REFUNDED.

-- CreateTable
CREATE TABLE "PaymentRefund" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "refundedAt" TIMESTAMP(3) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentRefund_companyId_invoiceId_idx" ON "PaymentRefund"("companyId", "invoiceId");

-- CreateIndex
CREATE INDEX "PaymentRefund_companyId_paymentId_idx" ON "PaymentRefund"("companyId", "paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentRefund_companyId_idempotencyKey_key" ON "PaymentRefund"("companyId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_record_check" CHECK (
  "amountCents" BETWEEN 1 AND 100000000 AND method IN ('CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER')
  AND length("idempotencyKey") BETWEEN 8 AND 150 AND ("reference" IS NULL OR length("reference") BETWEEN 1 AND 300)
  AND ("note" IS NULL OR length("note") BETWEEN 1 AND 1000));
-- A refund belongs to its payment's invoice and company.
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_refund_scope_key" UNIQUE ("id", "invoiceId", "companyId");
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_payment_scope_fkey" FOREIGN KEY ("paymentId", "invoiceId", "companyId") REFERENCES "Payment"("id", "invoiceId", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Refund history is append-only.
CREATE FUNCTION "fieldwork_payment_refund_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PaymentRefund_append_only: refunds are never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'PaymentRefund_append_only';
END $$;
CREATE TRIGGER "PaymentRefund_append_only_guard" BEFORE UPDATE OR DELETE ON "PaymentRefund" FOR EACH ROW EXECUTE FUNCTION "fieldwork_payment_refund_guard"();

-- Same deferred check as migration015, with refunds: an invoice's paid amount is its payments minus their refunds plus
-- its applied deposits, and a payment's refunds never exceed the payment. Without refunds this is the migration015 rule.
CREATE OR REPLACE FUNCTION "fieldwork_check_invoice_paid"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; payments bigint; refunds bigint; deposits bigint;
BEGIN
  SELECT "paidCents", "depositCents" INTO doc FROM "Invoice" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO payments FROM "Payment" WHERE "invoiceId" = target;
  SELECT coalesce(sum("amountCents"), 0) INTO refunds FROM "PaymentRefund" WHERE "invoiceId" = target;
  SELECT coalesce(sum("amountCents"), 0) INTO deposits FROM "DepositApplication" WHERE "invoiceId" = target AND "releasedAt" IS NULL;
  IF doc."depositCents" <> deposits OR doc."paidCents" <> payments - refunds + deposits THEN
    RAISE EXCEPTION 'Invoice_paid_check: invoice % paid amounts do not equal its payments, refunds and applied deposits', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_paid_check';
  END IF;
  IF EXISTS (SELECT 1 FROM "Payment" p WHERE p."invoiceId" = target AND p."amountCents" < (SELECT coalesce(sum(r."amountCents"), 0) FROM "PaymentRefund" r WHERE r."paymentId" = p.id)) THEN
    RAISE EXCEPTION 'PaymentRefund_total_check: refunds on invoice % exceed a payment', target USING ERRCODE = '23514', CONSTRAINT = 'PaymentRefund_total_check';
  END IF;
END $$;
CREATE FUNCTION "fieldwork_refund_reconcile"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "PaymentRefund_paid_guard" AFTER INSERT ON "PaymentRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_refund_reconcile"();

-- Deposit refunds: an unapplied deposit returned to the client is voided with the reason REFUNDED.
ALTER TABLE "Deposit" DROP CONSTRAINT "Deposit_record_check";
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_record_check" CHECK (
  "amountCents" BETWEEN 1 AND 100000000 AND method IN ('CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER')
  AND length("idempotencyKey") BETWEEN 8 AND 150 AND ("reference" IS NULL OR length("reference") <= 300)
  AND (("voidedAt" IS NULL AND "voidReason" IS NULL) OR ("voidedAt" IS NOT NULL AND "voidReason" IN ('RECORDED_IN_ERROR', 'DUPLICATE', 'REFUNDED'))));
