-- Files attached to an internal note on a client, request, quote, job or invoice. A file now belongs to exactly one
-- owner: a job, a client or a note. Existing files are unchanged.

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "noteId" TEXT;

-- CreateIndex
CREATE INDEX "Attachment_companyId_noteId_idx" ON "Attachment"("companyId", "noteId");

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "Note"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_owner_check";
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_owner_check" CHECK (num_nonnulls("jobId", "clientId", "noteId") = 1);

-- A file stays with the owner it was uploaded to, and that owner belongs to the file's company. A file is attached only
-- to a note that has not been deleted.
CREATE OR REPLACE FUNCTION "fieldwork_attachment_owner_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."noteId" IS DISTINCT FROM OLD."noteId" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'Attachment_owner_fixed: attachment % keeps the owner it was uploaded to', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_owner_fixed';
  END IF;
  IF (NEW."jobId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Job" WHERE id = NEW."jobId" AND "companyId" = NEW."companyId"))
    OR (NEW."clientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Client" WHERE id = NEW."clientId" AND "companyId" = NEW."companyId"))
    OR (NEW."noteId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Note" WHERE id = NEW."noteId" AND "companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'Attachment_company_check: attachment % must belong to a job, client or note of its own company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Attachment_company_check';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."noteId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Note" WHERE id = NEW."noteId" AND "deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Attachment_note_live: attachment % cannot be added to a deleted note', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_note_live';
  END IF;
  RETURN NEW;
END $$;
