-- Internal notes on clients, requests, quotes and invoices as well as jobs. A note belongs to exactly one record and
-- is linked downstream by default (client -> request -> quote -> job -> invoice). Client notes can be pinned; any
-- note can be edited (recording when and by whom) or deleted (hidden, kept for the record). Existing job notes are
-- unchanged: linked, unpinned, never edited or deleted.

-- AlterTable
ALTER TABLE "Note" ADD COLUMN     "clientId" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "editedAt" TIMESTAMP(3),
ADD COLUMN     "editedById" TEXT,
ADD COLUMN     "invoiceId" TEXT,
ADD COLUMN     "linked" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pinnedAt" TIMESTAMP(3),
ADD COLUMN     "quoteId" TEXT,
ADD COLUMN     "requestId" TEXT,
ALTER COLUMN "jobId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Note_companyId_clientId_idx" ON "Note"("companyId", "clientId");

-- CreateIndex
CREATE INDEX "Note_companyId_requestId_idx" ON "Note"("companyId", "requestId");

-- CreateIndex
CREATE INDEX "Note_companyId_quoteId_idx" ON "Note"("companyId", "quoteId");

-- CreateIndex
CREATE INDEX "Note_companyId_invoiceId_idx" ON "Note"("companyId", "invoiceId");

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
ALTER TABLE "Note" ADD CONSTRAINT "Note_owner_check" CHECK (num_nonnulls("jobId", "clientId", "requestId", "quoteId", "invoiceId") = 1);
ALTER TABLE "Note" ADD CONSTRAINT "Note_body_check" CHECK (length(btrim("body")) BETWEEN 1 AND 10000);
ALTER TABLE "Note" ADD CONSTRAINT "Note_state_check" CHECK (
  ("editedAt" IS NULL) = ("editedById" IS NULL)
  AND ("deletedAt" IS NULL) = ("deletedById" IS NULL)
  -- Notes are pinned at the client level only, and a deleted note is not pinned.
  AND ("pinnedAt" IS NULL OR ("clientId" IS NOT NULL AND "deletedAt" IS NULL)));

-- A note stays with the record, company and author it was written for, and a deleted note no longer changes. Its
-- owner belongs to the note's company. Notes are removed only with their record (job or client deletion).
CREATE FUNCTION "fieldwork_note_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."companyId" <> OLD."companyId" OR NEW."authorId" <> OLD."authorId" OR NEW."createdAt" <> OLD."createdAt"
      OR NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
      OR NEW."quoteId" IS DISTINCT FROM OLD."quoteId" OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" THEN
      RAISE EXCEPTION 'Note_owner_fixed: note % keeps its record, company and author', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Note_owner_fixed';
    END IF;
    IF OLD."deletedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Note_deleted_fixed: deleted note % no longer changes', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Note_deleted_fixed';
    END IF;
  END IF;
  IF (NEW."jobId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Job" WHERE id = NEW."jobId" AND "companyId" = NEW."companyId"))
    OR (NEW."clientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Client" WHERE id = NEW."clientId" AND "companyId" = NEW."companyId"))
    OR (NEW."requestId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ServiceRequest" WHERE id = NEW."requestId" AND "companyId" = NEW."companyId"))
    OR (NEW."quoteId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = NEW."quoteId" AND "companyId" = NEW."companyId"))
    OR (NEW."invoiceId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Invoice" WHERE id = NEW."invoiceId" AND "companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'Note_company_check: note % must belong to a record of its own company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Note_company_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Note_guard" BEFORE INSERT OR UPDATE ON "Note" FOR EACH ROW EXECUTE FUNCTION "fieldwork_note_guard"();
