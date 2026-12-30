-- Files staff upload to a client's profile. A file now belongs to exactly one owner, a job (as before) or a client.
-- Existing job files are unchanged.

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "clientId" TEXT,
ALTER COLUMN "jobId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Attachment_companyId_clientId_idx" ON "Attachment"("companyId", "clientId");

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_owner_check" CHECK (num_nonnulls("jobId", "clientId") = 1);

-- A file stays with the owner it was uploaded to, and that owner belongs to the file's company.
CREATE FUNCTION "fieldwork_attachment_owner_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'Attachment_owner_fixed: attachment % keeps the owner it was uploaded to', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_owner_fixed';
  END IF;
  IF (NEW."jobId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Job" WHERE id = NEW."jobId" AND "companyId" = NEW."companyId"))
    OR (NEW."clientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Client" WHERE id = NEW."clientId" AND "companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'Attachment_company_check: attachment % must belong to a job or client of its own company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Attachment_company_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Attachment_owner_guard" BEFORE INSERT OR UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_attachment_owner_guard"();
