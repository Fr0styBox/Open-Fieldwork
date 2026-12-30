-- An offline refund of part or all of a deposit's unapplied credit, recorded after the money was returned outside
-- Open Fieldwork. The deposit stays as received; its refunds lower the credit left, like payment refunds lower an
-- invoice's paid amount (migration 031). Voiding a whole unapplied deposit as REFUNDED stays available; a deposit
-- with refunds is not voided.

-- CreateTable
CREATE TABLE "DepositRefund" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "depositId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "refundedAt" TIMESTAMP(3) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepositRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DepositRefund_companyId_depositId_idx" ON "DepositRefund"("companyId", "depositId");

-- CreateIndex
CREATE UNIQUE INDEX "DepositRefund_companyId_idempotencyKey_key" ON "DepositRefund"("companyId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "DepositRefund" ADD CONSTRAINT "DepositRefund_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositRefund" ADD CONSTRAINT "DepositRefund_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Invariants Prisma cannot express (as PaymentRefund, migration 031).
ALTER TABLE "DepositRefund" ADD CONSTRAINT "DepositRefund_record_check" CHECK (
  "amountCents" BETWEEN 1 AND 100000000 AND method IN ('CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER')
  AND length("idempotencyKey") BETWEEN 8 AND 150 AND ("reference" IS NULL OR length("reference") BETWEEN 1 AND 300)
  AND ("note" IS NULL OR length("note") BETWEEN 1 AND 1000));
-- A refund belongs to its deposit's company.
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_refund_scope_key" UNIQUE ("id", "companyId");
ALTER TABLE "DepositRefund" ADD CONSTRAINT "DepositRefund_deposit_scope_fkey" FOREIGN KEY ("depositId", "companyId") REFERENCES "Deposit"("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Refunds are never changed or deleted, and only an open (not voided) deposit is refunded.
CREATE FUNCTION "fieldwork_deposit_refund_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DepositRefund_append_only: deposit refunds are never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'DepositRefund_append_only';
  END IF;
  IF EXISTS (SELECT 1 FROM "Deposit" WHERE id = NEW."depositId" AND "voidedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'DepositRefund_deposit_check: a voided deposit is not refunded' USING ERRCODE = '23514', CONSTRAINT = 'DepositRefund_deposit_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "DepositRefund_append_only_guard" BEFORE INSERT OR UPDATE OR DELETE ON "DepositRefund" FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_refund_guard"();

-- Replaces migration 015's check: a deposit's active applications plus its refunds never exceed it, and a voided deposit
-- has neither. The quote cap is unchanged (deposits as recorded, refunds included).
CREATE OR REPLACE FUNCTION "fieldwork_check_deposit"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE dep record; applied bigint; refunded bigint; quote_total bigint; quote_deposits bigint;
BEGIN
  SELECT "amountCents", "voidedAt", "quoteId" INTO dep FROM "Deposit" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO applied FROM "DepositApplication" WHERE "depositId" = target AND "releasedAt" IS NULL;
  SELECT coalesce(sum("amountCents"), 0) INTO refunded FROM "DepositRefund" WHERE "depositId" = target;
  IF applied + refunded > dep."amountCents" OR (dep."voidedAt" IS NOT NULL AND (applied > 0 OR refunded > 0)) THEN
    RAISE EXCEPTION 'Deposit_balance_check: deposit % is over-applied or over-refunded, or voided while applied or refunded', target USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
  END IF;
  IF dep."quoteId" IS NOT NULL THEN
    SELECT "totalCents" INTO quote_total FROM "Quote" WHERE id = dep."quoteId";
    SELECT coalesce(sum("amountCents"), 0) INTO quote_deposits FROM "Deposit" WHERE "quoteId" = dep."quoteId" AND "voidedAt" IS NULL;
    IF quote_deposits > quote_total THEN
      RAISE EXCEPTION 'Deposit_balance_check: deposits for quote % exceed its total', dep."quoteId" USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
    END IF;
  END IF;
END $$;
CREATE FUNCTION "fieldwork_deposit_refund_reconcile"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "fieldwork_check_deposit"(NEW."depositId");
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "DepositRefund_balance_guard" AFTER INSERT ON "DepositRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_refund_reconcile"();
