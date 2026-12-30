-- A note's file can be chosen for a quote or invoice email, which makes it visible to the client. The file keeps when
-- it first went to a client, and the note shows it; until then it is internal. Existing files are unchanged (never
-- sent).
ALTER TABLE "Attachment" ADD COLUMN "sentToClientAt" TIMESTAMP(3);

-- Only a note's completed file is sent this way, and not before it was uploaded.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_sent_check" CHECK (
  "sentToClientAt" IS NULL OR ("noteId" IS NOT NULL AND status = 'READY' AND "sentToClientAt" >= "createdAt" - interval '1 minute')
);

-- The first time stays: a file sent again keeps its first date, and a sent file never becomes internal again.
CREATE FUNCTION "fieldwork_attachment_sent_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."sentToClientAt" IS NOT NULL AND NEW."sentToClientAt" IS DISTINCT FROM OLD."sentToClientAt" THEN
    RAISE EXCEPTION 'Attachment_sent_fixed: attachment % was already sent to a client on %', NEW.id, OLD."sentToClientAt" USING ERRCODE = '55000', CONSTRAINT = 'Attachment_sent_fixed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Attachment_sent_guard" BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_attachment_sent_guard"();
