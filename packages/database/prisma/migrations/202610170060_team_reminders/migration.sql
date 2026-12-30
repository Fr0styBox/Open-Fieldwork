-- Visits and assessments can email their assigned team before a timed start. The reminder is queued when it falls due
-- and is sent once for each start time; a new time gets its own reminder. Existing visits and assessments have none.

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "teamReminderMinutes" INTEGER;

-- AlterTable
ALTER TABLE "RequestAssessment" ADD COLUMN     "teamReminderMinutes" INTEGER;


-- Invariants Prisma cannot express.
-- Only the offered choices.
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_team_reminder_check" CHECK ("teamReminderMinutes" IS NULL OR "teamReminderMinutes" IN (0, 30, 60, 120, 300, 1440));
ALTER TABLE "RequestAssessment" ADD CONSTRAINT "RequestAssessment_team_reminder_check" CHECK ("teamReminderMinutes" IS NULL OR "teamReminderMinutes" IN (0, 30, 60, 120, 300, 1440));

-- One team reminder per appointment and start time, even when two workers look at the same moment.
CREATE UNIQUE INDEX "OutboxEvent_team_reminder_key" ON "OutboxEvent" ((payload->>'kind'), (payload->>'id'), (payload->>'startAt')) WHERE type = 'team.reminder';

-- The worker's search for reminders that are due.
CREATE INDEX "Visit_team_reminder_due_idx" ON "Visit" ("startAt") WHERE "teamReminderMinutes" IS NOT NULL AND status = 'SCHEDULED' AND NOT anytime;
CREATE INDEX "RequestAssessment_team_reminder_due_idx" ON "RequestAssessment" ("startAt") WHERE "teamReminderMinutes" IS NOT NULL AND status = 'SCHEDULED' AND NOT anytime;
