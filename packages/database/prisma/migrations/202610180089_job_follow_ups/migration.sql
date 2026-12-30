-- An email to the client when a job is closed (when the company turns automatic follow-ups on) or sent by hand,
-- optionally with one survey question answered 0-10 on an Open Fieldwork page. Clients and contacts can opt out.
-- Existing companies start with automatic follow-ups off; clients and contacts start opted in, as they do for the
-- other client notices.
ALTER TABLE "Company" ADD COLUMN "jobFollowUpAuto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Company" ADD COLUMN "jobFollowUpSurvey" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Company" ADD COLUMN "jobFollowUpQuestion" TEXT NOT NULL DEFAULT 'How likely are you to recommend us to a friend or colleague?';
ALTER TABLE "Company" ADD CONSTRAINT "Company_jobFollowUpQuestion_check" CHECK (
  char_length(btrim("jobFollowUpQuestion")) BETWEEN 1 AND 200 AND "jobFollowUpQuestion" !~ '[\r\n]'
);
ALTER TABLE "Client" ADD COLUMN "jobFollowUpsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ClientContact" ADD COLUMN "jobFollowUpsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- One follow-up email: who sent it (none when automatic), whether it asked the survey question (kept as asked), the
-- hashed link the client answers through, and the answer.
CREATE TABLE "JobFollowUp" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "outboxId" TEXT NOT NULL,
  "automatic" BOOLEAN NOT NULL,
  "sentById" TEXT,
  "survey" BOOLEAN NOT NULL,
  "question" TEXT,
  "tokenHash" TEXT,
  "tokenExpiresAt" TIMESTAMP(3),
  "score" INTEGER,
  "comment" TEXT,
  "respondedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobFollowUp_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JobFollowUp_shape_check" CHECK (
    "automatic" = ("sentById" IS NULL)
    AND "survey" = ("question" IS NOT NULL)
    AND ("question" IS NULL OR (char_length(btrim("question")) BETWEEN 1 AND 200 AND "question" !~ '[\r\n]'))
    AND ("tokenHash" IS NULL) = ("tokenExpiresAt" IS NULL)
    AND ("tokenHash" IS NULL OR ("survey" AND "tokenHash" ~ '^[0-9a-f]{64}$'))
    AND ("score" IS NULL) = ("respondedAt" IS NULL)
    AND ("score" IS NULL OR ("tokenHash" IS NOT NULL AND "score" BETWEEN 0 AND 10))
    AND ("comment" IS NULL OR ("score" IS NOT NULL AND char_length(btrim("comment")) BETWEEN 1 AND 2000))
  )
);
CREATE UNIQUE INDEX "JobFollowUp_outboxId_key" ON "JobFollowUp"("outboxId");
CREATE UNIQUE INDEX "JobFollowUp_tokenHash_key" ON "JobFollowUp"("tokenHash");
CREATE INDEX "JobFollowUp_companyId_jobId_idx" ON "JobFollowUp"("companyId", "jobId");
ALTER TABLE "JobFollowUp" ADD CONSTRAINT "JobFollowUp_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobFollowUp" ADD CONSTRAINT "JobFollowUp_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "JobFollowUp" ADD CONSTRAINT "JobFollowUp_outbox_scope_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "JobFollowUp" ADD CONSTRAINT "JobFollowUp_sender_scope_fkey" FOREIGN KEY ("companyId", "sentById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;

-- What was sent stays as sent, the link can be renewed only until it is answered, an answer is kept as given, and a
-- follow-up is never deleted.
CREATE FUNCTION "JobFollowUp_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A job follow-up is kept' USING ERRCODE = '23514';
  END IF;
  IF NEW."companyId" IS DISTINCT FROM OLD."companyId" OR NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."outboxId" IS DISTINCT FROM OLD."outboxId"
    OR NEW."automatic" IS DISTINCT FROM OLD."automatic" OR NEW."sentById" IS DISTINCT FROM OLD."sentById" OR NEW."survey" IS DISTINCT FROM OLD."survey"
    OR NEW."question" IS DISTINCT FROM OLD."question" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A job follow-up keeps what was sent' USING ERRCODE = '23514';
  END IF;
  IF OLD."respondedAt" IS NOT NULL AND (NEW."score" IS DISTINCT FROM OLD."score" OR NEW."comment" IS DISTINCT FROM OLD."comment"
    OR NEW."respondedAt" IS DISTINCT FROM OLD."respondedAt" OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" OR NEW."tokenExpiresAt" IS DISTINCT FROM OLD."tokenExpiresAt") THEN
    RAISE EXCEPTION 'A job follow-up answer is kept as given' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "JobFollowUp_guard" BEFORE UPDATE OR DELETE ON "JobFollowUp" FOR EACH ROW EXECUTE FUNCTION "JobFollowUp_guard"();

-- The follow-up email has its own template (corrective for migration 088's kinds).
ALTER TABLE "EmailTemplate" DROP CONSTRAINT "EmailTemplate_content_check";
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_content_check" CHECK (
  "kind" IN ('QUOTE', 'INVOICE', 'RECEIPT', 'QUOTE_APPROVED', 'STATEMENT', 'SIGNED_DOCUMENT', 'BOOKING_CONFIRMED', 'REQUEST_RECEIVED', 'CHECKLIST', 'CHEMICAL_TREATMENT', 'JOB_FOLLOW_UP')
  AND char_length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]'
  AND char_length(btrim("body")) BETWEEN 1 AND 5000
);
