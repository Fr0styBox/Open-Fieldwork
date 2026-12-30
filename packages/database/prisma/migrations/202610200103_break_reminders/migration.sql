-- The break length chosen when a Break timer starts (docs/features/time-tracking.md "Break reminders"). Device push
-- reminders are not available yet; the web app reminds while it is open. No stored row changes: existing breaks have
-- no length.

ALTER TABLE "TimeEntry" ADD COLUMN "breakMinutes" INTEGER;
-- Breaks only, 1 to 240 minutes (unknown counts as a refusal).
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_break_minutes_check" CHECK (coalesce(
  "breakMinutes" IS NULL OR ("categoryCode" = 'BREAK' AND "breakMinutes" BETWEEN 1 AND 240),
  false));
