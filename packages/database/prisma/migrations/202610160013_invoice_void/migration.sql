-- DropIndex
DROP INDEX "InvoiceCharge_companyId_claimKey_key";

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "voidReason" TEXT,
ADD COLUMN     "voidedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "InvoiceCharge" ADD COLUMN     "releasedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "InvoiceVisitRelease" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "jobId" TEXT,
    "chargeId" TEXT,
    "serviceDate" TIMESTAMP(3) NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceVisitRelease_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InvoiceVisitRelease_companyId_visitId_idx" ON "InvoiceVisitRelease"("companyId", "visitId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceVisitRelease_invoiceId_visitId_key" ON "InvoiceVisitRelease"("invoiceId", "visitId");

-- CreateIndex
CREATE INDEX "InvoiceCharge_companyId_claimKey_idx" ON "InvoiceCharge"("companyId", "claimKey");

-- AddForeignKey
ALTER TABLE "InvoiceVisitRelease" ADD CONSTRAINT "InvoiceVisitRelease_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisitRelease" ADD CONSTRAINT "InvoiceVisitRelease_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisitRelease" ADD CONSTRAINT "InvoiceVisitRelease_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- SQL-only invariants. Prisma cannot model partial indexes or triggers; never regenerate this schema
-- with db push or migrate dev.
-- Only active whole-job claims are unique; a claim released by a voided invoice no longer blocks re-billing.
CREATE UNIQUE INDEX "InvoiceCharge_active_claim_key" ON "InvoiceCharge"("companyId","claimKey") WHERE "claimKey" IS NOT NULL AND "releasedAt" IS NULL;
-- A void records when and why; only unpaid invoices are voided. Legacy VOID rows without a record remain valid.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_void_check" CHECK(
  ("voidedAt" IS NULL AND "voidReason" IS NULL)
  OR (status::text = 'VOID' AND "voidedAt" IS NOT NULL AND "voidReason" IN ('DUPLICATE','CREATED_IN_ERROR','CLIENT_REQUEST') AND "paidCents" = 0));
CREATE FUNCTION "fieldwork_invoice_void_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text; target_company text;
BEGIN
  IF TG_TABLE_NAME = 'Invoice' THEN
    IF OLD.status::text = 'VOID' AND NEW.status::text <> 'VOID' THEN
      RAISE EXCEPTION 'A voided invoice cannot change status' USING ERRCODE = '23514', CONSTRAINT = 'Invoice_void_final_check';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'InvoiceCharge' THEN
    IF TG_OP = 'UPDATE' AND OLD."releasedAt" IS NOT NULL AND NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt" THEN
      RAISE EXCEPTION 'A released claim stays released' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCharge_release_check';
    END IF;
    IF NEW."releasedAt" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."releasedAt" IS NULL) THEN
      SELECT status::text INTO target_status FROM "Invoice" WHERE id = NEW."invoiceId";
      IF target_status IS DISTINCT FROM 'VOID' THEN
        RAISE EXCEPTION 'Only a voided invoice releases its claims' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCharge_release_check';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- InvoiceVisitRelease: append-only history of reservations released by a voided invoice of the same company.
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Released reservation history is append-only' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceVisitRelease_append_only';
  END IF;
  SELECT status::text, "companyId" INTO target_status, target_company FROM "Invoice" WHERE id = NEW."invoiceId";
  IF target_status IS DISTINCT FROM 'VOID' OR target_company IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'Released reservations belong to a voided invoice of the same company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceVisitRelease_invoice_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Invoice_void_final_guard" BEFORE UPDATE OF status ON "Invoice" FOR EACH ROW EXECUTE FUNCTION "fieldwork_invoice_void_guard"();
CREATE TRIGGER "InvoiceCharge_release_guard" BEFORE INSERT OR UPDATE OF "releasedAt" ON "InvoiceCharge" FOR EACH ROW EXECUTE FUNCTION "fieldwork_invoice_void_guard"();
CREATE TRIGGER "InvoiceVisitRelease_guard" BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceVisitRelease" FOR EACH ROW EXECUTE FUNCTION "fieldwork_invoice_void_guard"();
ALTER TABLE "InvoiceVisitRelease" ADD CONSTRAINT "InvoiceVisitRelease_visit_scope_fkey" FOREIGN KEY("companyId","jobId","visitId") REFERENCES "Visit"("companyId","jobId",id) ON DELETE RESTRICT;
