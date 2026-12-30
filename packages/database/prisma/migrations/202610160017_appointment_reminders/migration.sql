-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "appointmentRemindersEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ClientContact" ADD COLUMN     "appointmentRemindersEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "clientConfirmedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AppointmentReminderSettings" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "rules" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppointmentReminderSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppointmentReminder" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "visitId" TEXT,
    "assessmentId" TEXT,
    "slot" INTEGER NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "appointmentStartAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3),
    "timeZone" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "recipients" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "outboxId" TEXT,
    "sentById" TEXT,
    "configVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppointmentReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentReminderSettings_companyId_key" ON "AppointmentReminderSettings"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentReminder_outboxId_key" ON "AppointmentReminder"("outboxId");

-- CreateIndex
CREATE INDEX "AppointmentReminder_companyId_visitId_idx" ON "AppointmentReminder"("companyId", "visitId");

-- CreateIndex
CREATE INDEX "AppointmentReminder_companyId_assessmentId_idx" ON "AppointmentReminder"("companyId", "assessmentId");

-- CreateIndex
CREATE INDEX "AppointmentReminder_companyId_state_idx" ON "AppointmentReminder"("companyId", "state");

-- AddForeignKey
ALTER TABLE "AppointmentReminderSettings" ADD CONSTRAINT "AppointmentReminderSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- SQL-only invariants. Prisma cannot model these; never regenerate this schema with
-- db push or migrate dev.
-- Scope keys: a reminder, its appointment, outbox event and sender belong to one company.
CREATE UNIQUE INDEX "Visit_company_id_key" ON "Visit"("companyId", id);
CREATE UNIQUE INDEX "RequestAssessment_company_id_key" ON "RequestAssessment"("companyId", id);
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_visit_scope_fkey" FOREIGN KEY ("companyId", "visitId") REFERENCES "Visit"("companyId", id);
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_assessment_scope_fkey" FOREIGN KEY ("companyId", "assessmentId") REFERENCES "RequestAssessment"("companyId", id);
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_outbox_scope_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id);
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_sender_scope_fkey" FOREIGN KEY ("companyId", "sentById") REFERENCES "User"("companyId", id);
ALTER TABLE "AppointmentReminderSettings" ADD CONSTRAINT "AppointmentReminderSettings_record_check" CHECK (version >= 1 AND jsonb_typeof(rules) = 'object');
-- A reminder targets exactly the appointment of its kind. Automatic reminders use slot 1 or 2 with a due time and the
-- settings version; manual reminders use slot 0 and name the staff sender. A queued reminder always has its outbox event.
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_record_check" CHECK (
  ((kind = 'VISIT' AND "visitId" IS NOT NULL AND "assessmentId" IS NULL) OR (kind = 'ASSESSMENT' AND "assessmentId" IS NOT NULL AND "visitId" IS NULL))
  AND state IN ('QUEUED', 'DELIVERED_LOCAL', 'FAILED', 'CANCELED', 'SKIPPED')
  AND ((manual AND slot = 0 AND "sentById" IS NOT NULL AND "dueAt" IS NULL AND "configVersion" IS NULL)
    OR (NOT manual AND slot IN (1, 2) AND "sentById" IS NULL AND "dueAt" IS NOT NULL AND "configVersion" IS NOT NULL))
  AND (state NOT IN ('QUEUED', 'DELIVERED_LOCAL', 'FAILED') OR "outboxId" IS NOT NULL)
  AND jsonb_typeof(recipients) = 'array' AND length(subject) BETWEEN 1 AND 200 AND length(body) BETWEEN 1 AND 5000
  AND (reason IS NULL OR length(reason) BETWEEN 1 AND 60));
-- One automatic reminder per appointment start and slot: a rescheduled appointment gets reminders for its new time only.
CREATE UNIQUE INDEX "AppointmentReminder_visit_slot_key" ON "AppointmentReminder"("visitId", slot, "appointmentStartAt") WHERE NOT manual AND "visitId" IS NOT NULL;
CREATE UNIQUE INDEX "AppointmentReminder_assessment_slot_key" ON "AppointmentReminder"("assessmentId", slot, "appointmentStartAt") WHERE NOT manual AND "assessmentId" IS NOT NULL;

-- History is append-only: only the state and reason move forward (queued → delivered, failed or cancelled; failed →
-- queued again or cancelled); delivered, cancelled and skipped reminders are final; rows are never deleted.
CREATE FUNCTION "fieldwork_appointment_reminder_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: reminder history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF (to_jsonb(NEW) - 'state' - 'reason' - 'updatedAt') <> (to_jsonb(OLD) - 'state' - 'reason' - 'updatedAt') THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: only the state and reason of a reminder change' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
    (OLD.state = 'QUEUED' AND NEW.state IN ('DELIVERED_LOCAL', 'FAILED', 'CANCELED'))
    OR (OLD.state = 'FAILED' AND NEW.state IN ('QUEUED', 'CANCELED'))) THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: a % reminder cannot become %', lower(OLD.state), lower(NEW.state) USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AppointmentReminder_append_only_guard" BEFORE UPDATE OR DELETE ON "AppointmentReminder" FOR EACH ROW EXECUTE FUNCTION "fieldwork_appointment_reminder_guard"();
