-- Payment schedules on one-off jobs, progress invoices in their own pricing mode with a "due this invoice" share per
-- line, and installment charges that claim each installment once.

-- AlterTable
ALTER TABLE "InvoiceLineItem" ADD COLUMN     "dueCents" INTEGER;

-- AlterTable
ALTER TABLE "InvoiceCharge" ADD COLUMN     "installmentId" TEXT;

-- CreateTable
CREATE TABLE "JobInstallment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobInstallment_companyId_jobId_idx" ON "JobInstallment"("companyId", "jobId");

-- CreateIndex
CREATE UNIQUE INDEX "JobInstallment_jobId_position_key" ON "JobInstallment"("jobId", "position");

-- AddForeignKey
ALTER TABLE "JobInstallment" ADD CONSTRAINT "JobInstallment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobInstallment" ADD CONSTRAINT "JobInstallment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "JobInstallment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
-- An installment: 1–20 in a schedule, a description, and a percentage (basis points) or a fixed amount (cents).
ALTER TABLE "JobInstallment" ADD CONSTRAINT "JobInstallment_definition_check" CHECK (
  "position" BETWEEN 1 AND 20 AND length(btrim("description")) BETWEEN 1 AND 200
  AND (("kind" = 'PERCENT' AND "value" BETWEEN 1 AND 9999) OR ("kind" = 'FIXED' AND "value" BETWEEN 1 AND 2000000000)));
-- Lets a charge name an installment of its own job and company.
CREATE UNIQUE INDEX "JobInstallment_scope_key" ON "JobInstallment"("companyId", "jobId", "id");
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_installment_scope_fkey" FOREIGN KEY ("companyId", "jobId", "installmentId") REFERENCES "JobInstallment"("companyId", "jobId", "id") ON DELETE RESTRICT;

-- Progress invoices are a third pricing mode: not a batch, not a recurring cycle.
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_pricing_mode_check";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_pricing_mode_check" CHECK (
  ("pricingMode" = 'DOCUMENT' AND "batchId" IS NULL)
  OR ("pricingMode" = 'SOURCE_SUM' AND "batchId" IS NOT NULL AND "billingBasis" IS NULL)
  OR ("pricingMode" = 'PROGRESS' AND "batchId" IS NULL AND "billingBasis" IS NULL AND "discountBps" IS NULL));

-- An installment charge claims installment:<id>, so one active invoice bills each installment (the partial unique index
-- InvoiceCharge_active_claim_key from migration013); voiding releases the claim.
ALTER TABLE "InvoiceCharge" DROP CONSTRAINT "InvoiceCharge_kind_check";
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_kind_check" CHECK (
  kind IN ('WHOLE_JOB', 'PER_VISIT', 'FIXED_PERIOD', 'LEGACY', 'INSTALLMENT')
  AND ((kind = 'WHOLE_JOB' AND "claimKey" IS NOT NULL AND "claimKey" = 'single:' || "jobId" AND "periodStart" IS NULL AND "periodEnd" IS NULL AND "installmentId" IS NULL)
    OR (kind = 'INSTALLMENT' AND "installmentId" IS NOT NULL AND "claimKey" = 'installment:' || "installmentId" AND "periodStart" IS NULL AND "periodEnd" IS NULL)
    OR (kind NOT IN ('WHOLE_JOB', 'INSTALLMENT') AND "claimKey" IS NULL AND "installmentId" IS NULL)));

-- "Due this invoice" has the line's sign and never exceeds the item total.
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_due_check" CHECK (
  "dueCents" IS NULL OR ("totalCents" >= 0 AND "dueCents" BETWEEN 0 AND "totalCents") OR ("totalCents" < 0 AND "dueCents" BETWEEN "totalCents" AND 0));

-- Schedules belong to one-off jobs, and an invoiced installment is locked. A job with a schedule cannot become recurring.
CREATE FUNCTION "fieldwork_installment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND EXISTS (SELECT 1 FROM "InvoiceCharge" c WHERE c."installmentId" = OLD.id AND c."releasedAt" IS NULL) THEN
    IF TG_OP = 'DELETE' OR (NEW."position", NEW."description", NEW."kind", NEW."value", NEW."jobId") IS DISTINCT FROM (OLD."position", OLD."description", OLD."kind", OLD."value", OLD."jobId") THEN
      RAISE EXCEPTION 'JobInstallment_invoiced_check: installment % has an invoice and cannot change', OLD.id USING ERRCODE = '23514', CONSTRAINT = 'JobInstallment_invoiced_check';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT "companyId", "recurringRule" INTO job FROM "Job" WHERE id = NEW."jobId";
  IF job."companyId" IS DISTINCT FROM NEW."companyId" OR job."recurringRule" IS NOT NULL THEN
    RAISE EXCEPTION 'JobInstallment_job_check: payment schedules belong to one-off jobs of the same company' USING ERRCODE = '23514', CONSTRAINT = 'JobInstallment_job_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "JobInstallment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "JobInstallment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_installment_guard"();

CREATE FUNCTION "fieldwork_job_schedule_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."recurringRule" IS NOT NULL AND EXISTS (SELECT 1 FROM "JobInstallment" WHERE "jobId" = NEW.id) THEN
    RAISE EXCEPTION 'Job_schedule_recurrence_check: job % has a payment schedule and cannot become recurring', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Job_schedule_recurrence_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Job_schedule_guard" BEFORE UPDATE OF "recurringRule" ON "Job" FOR EACH ROW EXECUTE FUNCTION "fieldwork_job_schedule_guard"();

-- A committed progress invoice reconciles exactly: one job allocation with one installment charge equal to the header,
-- every line attributed to that charge with a "due this invoice" share, and the shares adding up to the subtotal. Lines
-- of other invoices carry no share.
CREATE FUNCTION fieldwork_check_progress_invoice(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; agg record; bad bigint;
BEGIN
  SELECT "pricingMode", "subtotalCents", "discountCents", "taxCents", "totalCents" INTO doc FROM "Invoice" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  IF doc."pricingMode" <> 'PROGRESS' THEN
    IF EXISTS (SELECT 1 FROM "InvoiceLineItem" WHERE "invoiceId" = target AND "dueCents" IS NOT NULL) THEN
      RAISE EXCEPTION 'InvoiceLineItem_due_mode_check: only progress invoice % lines carry a due share', target USING ERRCODE = '23514', CONSTRAINT = 'InvoiceLineItem_due_mode_check';
    END IF;
    RETURN;
  END IF;
  SELECT count(*) AS members, coalesce(sum("subtotalCents"), 0) AS subtotal, coalesce(sum("discountCents"), 0) AS discount, coalesce(sum("taxCents"), 0) AS tax, coalesce(sum("totalCents"), 0) AS total INTO agg FROM "InvoiceJob" WHERE "invoiceId" = target;
  IF agg.members <> 1 OR agg.subtotal <> doc."subtotalCents" OR agg.discount <> doc."discountCents" OR agg.tax <> doc."taxCents" OR agg.total <> doc."totalCents" THEN
    RAISE EXCEPTION 'Invoice_progress_totals_check: progress invoice % does not equal its single job allocation', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_totals_check';
  END IF;
  SELECT count(*) AS charges, count(*) FILTER (WHERE kind = 'INSTALLMENT') AS installments, coalesce(sum("subtotalCents"), 0) AS subtotal, coalesce(sum("discountCents"), 0) AS discount, coalesce(sum("taxCents"), 0) AS tax, coalesce(sum("totalCents"), 0) AS total INTO agg FROM "InvoiceCharge" WHERE "invoiceId" = target;
  IF agg.charges <> 1 OR agg.installments <> 1 OR agg.subtotal <> doc."subtotalCents" OR agg.discount <> doc."discountCents" OR agg.tax <> doc."taxCents" OR agg.total <> doc."totalCents" THEN
    RAISE EXCEPTION 'Invoice_progress_charge_check: progress invoice % needs exactly one installment charge equal to it', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_charge_check';
  END IF;
  SELECT count(*) INTO bad FROM "InvoiceLineItem" l WHERE l."invoiceId" = target AND (l."dueCents" IS NULL OR l."chargeId" IS NULL);
  IF bad > 0 OR (SELECT coalesce(sum("dueCents"), 0) FROM "InvoiceLineItem" WHERE "invoiceId" = target) <> doc."subtotalCents" OR NOT EXISTS (SELECT 1 FROM "InvoiceLineItem" WHERE "invoiceId" = target) THEN
    RAISE EXCEPTION 'Invoice_progress_lines_check: the due shares of progress invoice % must add up to its subtotal', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_lines_check';
  END IF;
END $$;
CREATE FUNCTION fieldwork_progress_invoice_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'Invoice' THEN PERFORM fieldwork_check_progress_invoice(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN PERFORM fieldwork_check_progress_invoice(OLD."invoiceId");
  ELSE
    PERFORM fieldwork_check_progress_invoice(NEW."invoiceId");
    IF TG_OP = 'UPDATE' AND OLD."invoiceId" <> NEW."invoiceId" THEN PERFORM fieldwork_check_progress_invoice(OLD."invoiceId"); END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Invoice_progress_guard" AFTER INSERT OR UPDATE OF "pricingMode", "subtotalCents", "discountCents", "taxCents", "totalCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();
CREATE CONSTRAINT TRIGGER "InvoiceJob_progress_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();
CREATE CONSTRAINT TRIGGER "InvoiceCharge_progress_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceCharge" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();
CREATE CONSTRAINT TRIGGER "InvoiceLineItem_progress_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();
