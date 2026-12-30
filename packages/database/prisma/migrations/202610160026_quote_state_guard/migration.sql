-- Quote states move only along the documented matrix, and a conversion keeps its job link. SQL-only invariants; the
-- Prisma schema is unchanged. Draft -> Awaiting response | Archived Awaiting response -> Approved | Changes requested
-- | Archived Changes requested -> Awaiting response | Archived Approved -> Converted | Archived | Awaiting response
-- (re-approval; the acceptance guard still requires a superseded acceptance) Converted and Archived are final.
-- Sending permanently leaves Draft, so nothing returns to it.

CREATE OR REPLACE FUNCTION "fieldwork_quote_status_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Quote_status_transition_check: a new quote starts as a draft, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'Quote_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('DRAFT', 'AWAITING_RESPONSE'), ('DRAFT', 'ARCHIVED'),
    ('AWAITING_RESPONSE', 'APPROVED'), ('AWAITING_RESPONSE', 'CHANGES_REQUESTED'), ('AWAITING_RESPONSE', 'ARCHIVED'),
    ('CHANGES_REQUESTED', 'AWAITING_RESPONSE'), ('CHANGES_REQUESTED', 'ARCHIVED'),
    ('APPROVED', 'CONVERTED'), ('APPROVED', 'ARCHIVED'), ('APPROVED', 'AWAITING_RESPONSE')
  ) THEN
    RAISE EXCEPTION 'Quote_status_transition_check: quote % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_status_transition_check';
  END IF;
  IF NEW.status::text = 'CONVERTED' AND NOT EXISTS (SELECT 1 FROM "Job" WHERE "quoteId" = NEW.id AND "companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'Quote_conversion_link_check: quote % becomes converted only together with its job', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_conversion_link_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Quote_status_transition_guard" BEFORE INSERT OR UPDATE OF status ON "Quote"
  FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_status_guard"();

-- A job keeps the quote it was converted from; the link is set only when the job is created. (If the quote row itself were
-- ever deleted, the original foreign key may still clear the link.)
CREATE OR REPLACE FUNCTION "fieldwork_job_quote_link_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."quoteId" IS DISTINCT FROM OLD."quoteId"
     AND NOT (NEW."quoteId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = OLD."quoteId")) THEN
    RAISE EXCEPTION 'Job_quote_link_check: job % keeps the quote it was converted from', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Job_quote_link_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Job_quote_link_guard" BEFORE UPDATE OF "quoteId" ON "Job"
  FOR EACH ROW EXECUTE FUNCTION "fieldwork_job_quote_link_guard"();

-- A job created from a quote commits only if that quote is converted in the same transaction.
CREATE OR REPLACE FUNCTION "fieldwork_job_quote_converted_check"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = NEW."quoteId" AND "companyId" = NEW."companyId" AND status::text = 'CONVERTED') THEN
    RAISE EXCEPTION 'Job_quote_converted_check: job % links a quote only by converting that approved quote', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Job_quote_converted_check';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Job_quote_converted_check" AFTER INSERT ON "Job" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."quoteId" IS NOT NULL) EXECUTE FUNCTION "fieldwork_job_quote_converted_check"();

-- The converted job stays in the quote's company.
ALTER TABLE "Job" ADD CONSTRAINT "Job_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id)
  ON DELETE SET NULL ("quoteId") ON UPDATE CASCADE;
