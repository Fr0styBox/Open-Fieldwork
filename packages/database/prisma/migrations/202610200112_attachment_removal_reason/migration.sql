-- a job's or a client's own file can be removed with a reason. Like a removed note file it is hidden everywhere and
-- kept for the record (the row and the stored object stay, with when, by whom and why) and cannot be put back. A note
-- file may still be removed without a reason. Existing rows are unchanged.

ALTER TABLE "Attachment" ADD COLUMN "removalReason" TEXT;

ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_removal_check";
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_removal_check" CHECK (
  ("removedAt" IS NULL) = ("removedById" IS NULL)
  AND ("removedAt" IS NULL OR status = 'READY')
  -- A reason belongs to a removal, trimmed, 1 to 500 characters.
  AND ("removalReason" IS NULL OR ("removedAt" IS NOT NULL AND "removalReason" = btrim("removalReason") AND length("removalReason") BETWEEN 1 AND 500))
  -- A job's or client's own file is removed only with a reason.
  AND ("removedAt" IS NULL OR "noteId" IS NOT NULL OR "removalReason" IS NOT NULL)
);

-- A removed file stays removed, by the same person, at the same time and for the same reason. The client merge move of
-- migration 070 stays allowed.
CREATE OR REPLACE FUNCTION "fieldwork_attachment_removal_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD."removedAt" IS NOT NULL AND (NEW."removedAt" IS DISTINCT FROM OLD."removedAt" OR NEW."removedById" IS DISTINCT FROM OLD."removedById" OR NEW."removalReason" IS DISTINCT FROM OLD."removalReason") THEN
    RAISE EXCEPTION 'Attachment_removed_fixed: attachment % was removed and stays removed', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_removed_fixed';
  END IF;
  RETURN NEW;
END $$;
