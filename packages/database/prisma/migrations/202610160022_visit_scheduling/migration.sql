-- Unscheduled visits (no date or time), anytime visits (a date without a time) and who
-- completed a visit. Existing visits keep their times and are neither anytime nor unscheduled.
ALTER TABLE "Visit" ADD COLUMN     "anytime" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "completedById" TEXT,
ALTER COLUMN "startAt" DROP NOT NULL,
ALTER COLUMN "endAt" DROP NOT NULL;
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- SQL-only invariants.
-- The completing user belongs to the visit's company.
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_completed_by_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
-- Start and end are both set or both empty; an anytime visit has a date; an unscheduled visit can only wait or be
-- cancelled (it is scheduled before it is started or completed, so every worked or billed visit has a date).
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_schedule_check" CHECK (
  ("startAt" IS NULL) = ("endAt" IS NULL)
  AND (NOT anytime OR "startAt" IS NOT NULL)
  AND ("startAt" IS NOT NULL OR status::text IN ('SCHEDULED', 'CANCELLED')));
-- An anytime visit spans one local calendar day (23–25 hours across daylight-saving changes).
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_anytime_day_check" CHECK (NOT anytime OR ("endAt" - "startAt") BETWEEN interval '23 hours' AND interval '25 hours');
-- Only completed visits name who completed them.
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_completed_by_check" CHECK ("completedById" IS NULL OR status::text = 'COMPLETED');
-- The schedule's unscheduled panel lists a company's dateless visits.
CREATE INDEX "Visit_unscheduled_idx" ON "Visit" ("companyId", "createdAt") WHERE "startAt" IS NULL;
