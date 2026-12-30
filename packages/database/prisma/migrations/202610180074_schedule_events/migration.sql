-- Scheduled items assigned to the entire team, such as a team meeting or a company BBQ. An event has a name, details
-- and a time (or all day); it shows on everyone's schedule, greyed out once its time has passed, and keeps the whole
-- team busy for online booking.

CREATE TABLE "ScheduleEvent" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "details" TEXT,
  "startAt" TIMESTAMP(3) NOT NULL,
  "endAt" TIMESTAMP(3) NOT NULL,
  "anytime" BOOLEAN NOT NULL DEFAULT false,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduleEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScheduleEvent_record_check" CHECK (
    length("title") BETWEEN 1 AND 200 AND "title" = btrim("title")
    AND ("details" IS NULL OR (length(btrim("details")) BETWEEN 1 AND 5000))
    AND "endAt" > "startAt" AND "endAt" - "startAt" <= interval '7 days'
  )
);
CREATE INDEX "ScheduleEvent_companyId_startAt_idx" ON "ScheduleEvent"("companyId", "startAt");
ALTER TABLE "ScheduleEvent" ADD CONSTRAINT "ScheduleEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- The creator belongs to the event's company.
ALTER TABLE "ScheduleEvent" ADD CONSTRAINT "ScheduleEvent_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
