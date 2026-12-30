-- Unscheduled ("Schedule later") and anytime assessments with team instructions, a fixed request client, and the
-- request status matrix. Existing assessments keep their times and are neither anytime nor unscheduled.
ALTER TABLE "RequestAssessment" ADD COLUMN     "anytime" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "instructions" TEXT,
ALTER COLUMN "startAt" DROP NOT NULL,
ALTER COLUMN "endAt" DROP NOT NULL;

-- SQL-only invariants; never regenerate them with db push or migrate dev.
-- Start and end are both set or both empty (RequestAssessment_dates_check from migration002 still keeps the end after the
-- start, and passes when both are empty). An anytime assessment has a date and spans one local
-- day (23–25 hours across daylight-saving changes). An unscheduled assessment can only wait or be cancelled: it is
-- scheduled before it is started or completed.
ALTER TABLE "RequestAssessment" ADD CONSTRAINT "RequestAssessment_schedule_check" CHECK (
  ("startAt" IS NULL) = ("endAt" IS NULL)
  AND (NOT anytime OR "startAt" IS NOT NULL)
  AND ("startAt" IS NOT NULL OR status::text IN ('SCHEDULED', 'CANCELLED')));
ALTER TABLE "RequestAssessment" ADD CONSTRAINT "RequestAssessment_anytime_day_check" CHECK (NOT anytime OR ("endAt" - "startAt") BETWEEN interval '23 hours' AND interval '25 hours');
ALTER TABLE "RequestAssessment" ADD CONSTRAINT "RequestAssessment_instructions_check" CHECK (instructions IS NULL OR char_length(instructions) BETWEEN 1 AND 5000);
-- The schedule's unscheduled panel lists a company's dateless assessments.
CREATE INDEX "RequestAssessment_unscheduled_idx" ON "RequestAssessment" ("companyId", "createdAt") WHERE "startAt" IS NULL;

-- A converted request names exactly one quote or job; other requests name none.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_conversion_check" CHECK (
  (status::text = 'CONVERTED') = ("convertedQuoteId" IS NOT NULL OR "convertedJobId" IS NOT NULL)
  AND NOT ("convertedQuoteId" IS NOT NULL AND "convertedJobId" IS NOT NULL));

-- Request statuses (stored; Unscheduled, Today, Upcoming and Overdue are derived from the assessment):
--   New -> Assessment (an assessment was added) | Converted | Archived
--   Assessment -> New (its assessment was cancelled) | Assessment completed | Converted | Archived
--   Assessment completed -> Converted | Archived
-- Converted and Archived are final. A new request starts as New. A request keeps its client.
CREATE OR REPLACE FUNCTION "fieldwork_request_status_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'NEW' THEN
      RAISE EXCEPTION 'ServiceRequest_status_transition_check: a new request starts as new, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."clientId" IS DISTINCT FROM OLD."clientId" THEN
    RAISE EXCEPTION 'ServiceRequest_client_check: request % keeps its client; create a new request for another client', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_client_check';
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('NEW', 'ASSESSMENT'), ('NEW', 'CONVERTED'), ('NEW', 'ARCHIVED'),
    ('ASSESSMENT', 'NEW'), ('ASSESSMENT', 'ASSESSMENT_COMPLETED'), ('ASSESSMENT', 'CONVERTED'), ('ASSESSMENT', 'ARCHIVED'),
    ('ASSESSMENT_COMPLETED', 'CONVERTED'), ('ASSESSMENT_COMPLETED', 'ARCHIVED')
  ) THEN
    RAISE EXCEPTION 'ServiceRequest_status_transition_check: request % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_status_transition_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ServiceRequest_status_transition_guard" BEFORE INSERT OR UPDATE OF status, "clientId" ON "ServiceRequest"
  FOR EACH ROW EXECUTE FUNCTION "fieldwork_request_status_guard"();
