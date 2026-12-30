-- An email accepted by the configured SMTP relay is DELIVERED, beside the local sandbox's DELIVERED_LOCAL. Reminder
-- and appointment reminder states take it with the same rules; nothing else in these constraints changes. The outbox
-- status column has no constraint of its own.
ALTER TABLE "ReminderOccurrence" DROP CONSTRAINT "ReminderOccurrence_state_check";
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_state_check" CHECK (
  "slot" IN (1,2) AND "version" > 0 AND "configVersion" > 0 AND length("timeZone") > 0 AND
  "state" IN ('SCHEDULED','QUEUED','DELIVERED_LOCAL','DELIVERED','FAILED','NEEDS_CONFIGURATION','CANCELED','SKIPPED') AND
  (NOT "userCanceled" OR "state" = 'CANCELED') AND
  (("state" IN ('DELIVERED_LOCAL','DELIVERED') AND "deliveredAt" IS NOT NULL AND "outboxId" IS NOT NULL) OR ("state" NOT IN ('DELIVERED_LOCAL','DELIVERED') AND "deliveredAt" IS NULL)) AND
  ("state" NOT IN ('QUEUED','FAILED','NEEDS_CONFIGURATION') OR "outboxId" IS NOT NULL) AND
  ("state" <> 'SCHEDULED' OR "outboxId" IS NULL) AND
  COALESCE(jsonb_typeof("rule") = 'object' AND ("rule"->>'slot')::integer = "slot" AND jsonb_typeof("rule"->'enabled') = 'boolean' AND ("rule"->>'daysAfter')::integer BETWEEN 0 AND 90, false));

ALTER TABLE "ReminderAttempt" DROP CONSTRAINT "ReminderAttempt_state_check";
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_state_check" CHECK (
  "result" IN ('AUTHORIZED','DELIVERED_LOCAL','DELIVERED','FAILED') AND "balanceCents" >= 0 AND
  jsonb_typeof("recipients") = 'array' AND jsonb_array_length("recipients") > 0 AND
  length("subject") BETWEEN 1 AND 1000 AND "subject" !~ E'[\\r\\n]' AND length("body") BETWEEN 1 AND 20000 AND
  (("result" = 'AUTHORIZED' AND "finishedAt" IS NULL) OR ("result" <> 'AUTHORIZED' AND "finishedAt" IS NOT NULL)));

ALTER TABLE "AppointmentReminder" DROP CONSTRAINT "AppointmentReminder_record_check";
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_record_check" CHECK (
  ((kind = 'VISIT' AND "visitId" IS NOT NULL AND "assessmentId" IS NULL) OR (kind = 'ASSESSMENT' AND "assessmentId" IS NOT NULL AND "visitId" IS NULL))
  AND state IN ('QUEUED', 'DELIVERED_LOCAL', 'DELIVERED', 'FAILED', 'CANCELED', 'SKIPPED')
  AND ((manual AND slot = 0 AND "sentById" IS NOT NULL AND "dueAt" IS NULL AND "configVersion" IS NULL)
    OR (NOT manual AND slot IN (1, 2) AND "sentById" IS NULL AND "dueAt" IS NOT NULL AND "configVersion" IS NOT NULL))
  AND (state NOT IN ('QUEUED', 'DELIVERED_LOCAL', 'DELIVERED', 'FAILED') OR "outboxId" IS NOT NULL)
  AND jsonb_typeof(recipients) = 'array' AND length(subject) BETWEEN 1 AND 200 AND length(body) BETWEEN 1 AND 5000
  AND (reason IS NULL OR length(reason) BETWEEN 1 AND 60));

-- A queued reminder may also become DELIVERED; a delivered one is final like a locally captured one.
CREATE OR REPLACE FUNCTION "fieldwork_appointment_reminder_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: reminder history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF (to_jsonb(NEW) - 'state' - 'reason' - 'updatedAt') <> (to_jsonb(OLD) - 'state' - 'reason' - 'updatedAt') THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: only the state and reason of a reminder change' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
    (OLD.state = 'QUEUED' AND NEW.state IN ('DELIVERED_LOCAL', 'DELIVERED', 'FAILED', 'CANCELED'))
    OR (OLD.state = 'FAILED' AND NEW.state IN ('QUEUED', 'CANCELED'))) THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: a % reminder cannot become %', lower(OLD.state), lower(NEW.state) USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  RETURN NEW;
END $$;
