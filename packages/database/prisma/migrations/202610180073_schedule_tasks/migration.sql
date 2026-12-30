-- Scheduled time for work that is not invoiced (errands, picking up supplies, follow-ups). A task has a title,
-- optional instructions and client, a date and time or "all day" (anytime), assigned team members, an optional team
-- reminder, and can repeat (a series of tasks). Assignees mark it complete. Tasks are schedule items, not business
-- records: they go with their client when the client is deleted and move with it in a merge.

CREATE TABLE "ScheduleTask" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "clientId" TEXT,
  "title" TEXT NOT NULL,
  "instructions" TEXT,
  "startAt" TIMESTAMP(3) NOT NULL,
  "endAt" TIMESTAMP(3) NOT NULL,
  "anytime" BOOLEAN NOT NULL DEFAULT false,
  "seriesId" TEXT,
  "teamReminderMinutes" INTEGER,
  "completedAt" TIMESTAMP(3),
  "completedById" TEXT,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduleTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScheduleTask_record_check" CHECK (
    length("title") BETWEEN 1 AND 200 AND "title" = btrim("title")
    AND ("instructions" IS NULL OR (length(btrim("instructions")) BETWEEN 1 AND 5000))
    AND "endAt" > "startAt" AND "endAt" - "startAt" <= interval '7 days'
    AND ("seriesId" IS NULL OR length("seriesId") BETWEEN 1 AND 100)
    AND ("teamReminderMinutes" IS NULL OR ("teamReminderMinutes" IN (0, 30, 60, 120, 300, 1440) AND NOT "anytime"))
    AND (("completedAt" IS NULL) = ("completedById" IS NULL))
  )
);
CREATE UNIQUE INDEX "ScheduleTask_companyId_id_key" ON "ScheduleTask"("companyId", "id");
CREATE INDEX "ScheduleTask_companyId_startAt_idx" ON "ScheduleTask"("companyId", "startAt");
CREATE INDEX "ScheduleTask_companyId_clientId_idx" ON "ScheduleTask"("companyId", "clientId");
CREATE INDEX "ScheduleTask_companyId_seriesId_idx" ON "ScheduleTask"("companyId", "seriesId");

ALTER TABLE "ScheduleTask" ADD CONSTRAINT "ScheduleTask_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Scope keys: the client and the people belong to the task's company. A deleted client takes its tasks along.
ALTER TABLE "ScheduleTask" ADD CONSTRAINT "ScheduleTask_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", "id") ON DELETE CASCADE;
ALTER TABLE "ScheduleTask" ADD CONSTRAINT "ScheduleTask_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "ScheduleTask" ADD CONSTRAINT "ScheduleTask_completer_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;

CREATE TABLE "ScheduleTaskAssignment" (
  "companyId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduleTaskAssignment_pkey" PRIMARY KEY ("taskId", "userId")
);
CREATE INDEX "ScheduleTaskAssignment_companyId_userId_idx" ON "ScheduleTaskAssignment"("companyId", "userId");
ALTER TABLE "ScheduleTaskAssignment" ADD CONSTRAINT "ScheduleTaskAssignment_task_scope_fkey" FOREIGN KEY ("companyId", "taskId") REFERENCES "ScheduleTask"("companyId", "id") ON DELETE CASCADE;
ALTER TABLE "ScheduleTaskAssignment" ADD CONSTRAINT "ScheduleTaskAssignment_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
