-- A copy of each client email as it was sent, so the client's Communication tab and the Job Follow-Up Emails report
-- can show the message. Written once when the local adapter accepts the email; link codes are removed before it is
-- stored (the client hub and survey links stay the client's own). Kept with its outbox event, never changed or
-- deleted.
CREATE TABLE "SentEmail" (
  "outboxId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "recipients" JSONB NOT NULL,
  "copies" JSONB NOT NULL DEFAULT '[]',
  "attachments" JSONB NOT NULL DEFAULT '[]',
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SentEmail_pkey" PRIMARY KEY ("outboxId"),
  CONSTRAINT "SentEmail_shape_check" CHECK (
    char_length("subject") BETWEEN 1 AND 300
    AND char_length("body") <= 20000
    AND jsonb_typeof("recipients") = 'array' AND jsonb_array_length("recipients") BETWEEN 1 AND 120
    AND jsonb_typeof("copies") = 'array' AND jsonb_array_length("copies") <= 5
    AND jsonb_typeof("attachments") = 'array' AND jsonb_array_length("attachments") <= 20
  )
);
ALTER TABLE "SentEmail" ADD CONSTRAINT "SentEmail_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SentEmail" ADD CONSTRAINT "SentEmail_outbox_owner_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", "id") ON DELETE RESTRICT;
CREATE INDEX "SentEmail_companyId_sentAt_idx" ON "SentEmail" ("companyId", "sentAt");

-- What was sent stays as it was sent.
CREATE FUNCTION "SentEmail_keep"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A sent email copy is kept as it was sent' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "SentEmail_keep" BEFORE UPDATE OR DELETE ON "SentEmail" FOR EACH ROW EXECUTE FUNCTION "SentEmail_keep"();
