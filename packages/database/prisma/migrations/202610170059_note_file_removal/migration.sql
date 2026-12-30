-- A file can be removed from its note. Like a deleted note, a removed file is hidden everywhere and kept for the
-- record: the row and the stored object stay, with when and by whom. Only a note's completed file is removed this
-- way; client and job files are not removable. Existing files are unchanged.

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "removedAt" TIMESTAMP(3),
ADD COLUMN     "removedById" TEXT;


-- Invariants Prisma cannot express.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_removal_check" CHECK (
  ("removedAt" IS NULL) = ("removedById" IS NULL)
  AND ("removedAt" IS NULL OR ("noteId" IS NOT NULL AND status = 'READY'))
);

-- A removed file stays removed, by the same person at the same time.
CREATE FUNCTION "fieldwork_attachment_removal_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."removedAt" IS NOT NULL AND (NEW."removedAt" IS DISTINCT FROM OLD."removedAt" OR NEW."removedById" IS DISTINCT FROM OLD."removedById") THEN
    RAISE EXCEPTION 'Attachment_removed_fixed: attachment % was removed from its note and stays removed', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_removed_fixed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Attachment_removal_guard" BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_attachment_removal_guard"();
