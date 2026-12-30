-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "depositCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "depositKind" TEXT NOT NULL DEFAULT 'NONE',
ADD COLUMN     "depositValue" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "depositCents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Deposit" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "quoteId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Deposit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepositApplication" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "depositId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releaseReason" TEXT,

    CONSTRAINT "DepositApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Deposit_companyId_clientId_idx" ON "Deposit"("companyId", "clientId");

-- CreateIndex
CREATE INDEX "Deposit_companyId_quoteId_idx" ON "Deposit"("companyId", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "Deposit_companyId_idempotencyKey_key" ON "Deposit"("companyId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "DepositApplication_companyId_invoiceId_idx" ON "DepositApplication"("companyId", "invoiceId");

-- CreateIndex
CREATE INDEX "DepositApplication_companyId_depositId_idx" ON "DepositApplication"("companyId", "depositId");

-- CreateIndex
CREATE UNIQUE INDEX "DepositApplication_companyId_idempotencyKey_key" ON "DepositApplication"("companyId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- SQL-only invariants. Prisma cannot model composite foreign keys, CHECKs or triggers here;
-- never regenerate this schema with db push or migrate dev.
-- Scope keys: a deposit, its quote, its applications and their invoices always belong to one company and one client.
CREATE UNIQUE INDEX "Client_company_id_key" ON "Client"("companyId", id);
CREATE UNIQUE INDEX "Quote_company_client_id_key" ON "Quote"("companyId", "clientId", id);
CREATE UNIQUE INDEX "Deposit_company_client_id_key" ON "Deposit"("companyId", "clientId", id);
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id);
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_quote_scope_fkey" FOREIGN KEY ("companyId", "clientId", "quoteId") REFERENCES "Quote"("companyId", "clientId", id);
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_deposit_scope_fkey" FOREIGN KEY ("companyId", "clientId", "depositId") REFERENCES "Deposit"("companyId", "clientId", id);
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_invoice_scope_fkey" FOREIGN KEY ("companyId", "clientId", "invoiceId") REFERENCES "Invoice"("companyId", "clientId", id);

-- A required deposit is none, a fixed amount capped at the quote total, or a percentage of the total rounded half up.
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_deposit_check" CHECK (
  ("depositKind" = 'NONE' AND "depositValue" = 0 AND "depositCents" = 0)
  OR ("depositKind" = 'FIXED' AND "depositValue" BETWEEN 1 AND 100000000 AND "depositCents" = LEAST("depositValue", "totalCents"))
  OR ("depositKind" = 'PERCENT' AND "depositValue" BETWEEN 1 AND 10000 AND "depositCents" = (("totalCents"::bigint * "depositValue" + 5000) / 10000)));
-- Applied deposits are part of the paid amount.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_deposit_check" CHECK ("depositCents" BETWEEN 0 AND "paidCents");
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_record_check" CHECK (
  "amountCents" BETWEEN 1 AND 100000000 AND method IN ('CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER')
  AND length("idempotencyKey") BETWEEN 8 AND 150 AND ("reference" IS NULL OR length("reference") <= 300)
  AND (("voidedAt" IS NULL AND "voidReason" IS NULL) OR ("voidedAt" IS NOT NULL AND "voidReason" IN ('RECORDED_IN_ERROR', 'DUPLICATE'))));
ALTER TABLE "DepositApplication" ADD CONSTRAINT "DepositApplication_record_check" CHECK (
  "amountCents" > 0 AND length("idempotencyKey") BETWEEN 8 AND 200
  AND (("releasedAt" IS NULL AND "releaseReason" IS NULL) OR ("releasedAt" IS NOT NULL AND "releaseReason" IN ('INVOICE_VOIDED', 'REMOVED'))));

-- Deposits are corrected by voiding, never edited or deleted; a quote deposit is recorded only for an approved or
-- converted quote. Applications are released, never edited or deleted, and only touch invoices that can carry them.
CREATE FUNCTION "fieldwork_deposit_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text;
BEGIN
  IF TG_TABLE_NAME = 'Deposit' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Deposit_append_only: deposits are voided, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD."voidedAt" IS NOT NULL OR (to_jsonb(NEW) - 'voidedAt' - 'voidReason') <> (to_jsonb(OLD) - 'voidedAt' - 'voidReason') THEN
        RAISE EXCEPTION 'Deposit_append_only: a deposit only changes by being voided once' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW."voidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Deposit_append_only: a new deposit cannot be void' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF NEW."quoteId" IS NOT NULL THEN
      SELECT status::text INTO target_status FROM "Quote" WHERE id = NEW."quoteId";
      IF target_status IS DISTINCT FROM 'APPROVED' AND target_status IS DISTINCT FROM 'CONVERTED' THEN
        RAISE EXCEPTION 'Deposit_quote_check: quote deposits are recorded for approved or converted quotes' USING ERRCODE = '23514', CONSTRAINT = 'Deposit_quote_check';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- DepositApplication
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DepositApplication_append_only: applications are released, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
  END IF;
  SELECT status::text INTO target_status FROM "Invoice" WHERE id = NEW."invoiceId";
  IF TG_OP = 'UPDATE' THEN
    IF OLD."releasedAt" IS NOT NULL OR (to_jsonb(NEW) - 'releasedAt' - 'releaseReason') <> (to_jsonb(OLD) - 'releasedAt' - 'releaseReason') THEN
      RAISE EXCEPTION 'DepositApplication_append_only: an application only changes by being released once' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
    END IF;
    IF target_status IN ('VOID', 'BAD_DEBT') THEN
      RAISE EXCEPTION 'DepositApplication_invoice_check: deposits on a % invoice cannot be released', lower(target_status) USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
    END IF;
    RETURN NEW;
  END IF;
  IF target_status IS NULL OR target_status NOT IN ('DRAFT', 'ISSUED', 'PARTIALLY_PAID') THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: deposits apply only to open invoices' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  IF EXISTS (SELECT 1 FROM "Deposit" WHERE id = NEW."depositId" AND "voidedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: a voided deposit cannot be applied' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Deposit_append_only_guard" BEFORE INSERT OR UPDATE OR DELETE ON "Deposit" FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_guard"();
CREATE TRIGGER "DepositApplication_append_only_guard" BEFORE INSERT OR UPDATE OR DELETE ON "DepositApplication" FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_guard"();

-- Deferred reconciliation at commit:
-- * a deposit's active applications never exceed it, a voided deposit has none, and a quote's deposits never exceed
--   the quote total;
-- * an invoice's depositCents equals its active applications and paidCents equals recorded payments plus depositCents.
-- Only written rows are checked.
CREATE FUNCTION "fieldwork_check_deposit"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE dep record; applied bigint; quote_total bigint; quote_deposits bigint;
BEGIN
  SELECT "amountCents", "voidedAt", "quoteId" INTO dep FROM "Deposit" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO applied FROM "DepositApplication" WHERE "depositId" = target AND "releasedAt" IS NULL;
  IF applied > dep."amountCents" OR (dep."voidedAt" IS NOT NULL AND applied > 0) THEN
    RAISE EXCEPTION 'Deposit_balance_check: deposit % is over-applied or voided while applied', target USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
  END IF;
  IF dep."quoteId" IS NOT NULL THEN
    SELECT "totalCents" INTO quote_total FROM "Quote" WHERE id = dep."quoteId";
    SELECT coalesce(sum("amountCents"), 0) INTO quote_deposits FROM "Deposit" WHERE "quoteId" = dep."quoteId" AND "voidedAt" IS NULL;
    IF quote_deposits > quote_total THEN
      RAISE EXCEPTION 'Deposit_balance_check: deposits for quote % exceed its total', dep."quoteId" USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
    END IF;
  END IF;
END $$;
CREATE FUNCTION "fieldwork_check_invoice_paid"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; payments bigint; deposits bigint;
BEGIN
  SELECT "paidCents", "depositCents" INTO doc FROM "Invoice" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO payments FROM "Payment" WHERE "invoiceId" = target;
  SELECT coalesce(sum("amountCents"), 0) INTO deposits FROM "DepositApplication" WHERE "invoiceId" = target AND "releasedAt" IS NULL;
  IF doc."depositCents" <> deposits OR doc."paidCents" <> payments + deposits THEN
    RAISE EXCEPTION 'Invoice_paid_check: invoice % paid amounts do not equal its payments and applied deposits', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_paid_check';
  END IF;
END $$;
CREATE FUNCTION "fieldwork_deposit_reconcile"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Branches keep each table's NEW/OLD field references apart.
  IF TG_TABLE_NAME = 'Invoice' THEN PERFORM "fieldwork_check_invoice_paid"(NEW.id);
  ELSIF TG_TABLE_NAME = 'Deposit' THEN PERFORM "fieldwork_check_deposit"(NEW.id);
  ELSIF TG_TABLE_NAME = 'DepositApplication' THEN
    PERFORM "fieldwork_check_deposit"(NEW."depositId");
    PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
  ELSIF TG_OP = 'DELETE' THEN PERFORM "fieldwork_check_invoice_paid"(OLD."invoiceId");
  ELSE
    PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
    IF TG_OP = 'UPDATE' AND OLD."invoiceId" <> NEW."invoiceId" THEN PERFORM "fieldwork_check_invoice_paid"(OLD."invoiceId"); END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Invoice_paid_guard" AFTER INSERT OR UPDATE OF "paidCents", "depositCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_reconcile"();
CREATE CONSTRAINT TRIGGER "Payment_paid_guard" AFTER INSERT OR UPDATE OR DELETE ON "Payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_reconcile"();
CREATE CONSTRAINT TRIGGER "Deposit_balance_guard" AFTER INSERT OR UPDATE ON "Deposit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_reconcile"();
CREATE CONSTRAINT TRIGGER "DepositApplication_balance_guard" AFTER INSERT OR UPDATE ON "DepositApplication" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_deposit_reconcile"();
