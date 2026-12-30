-- CreateTable
CREATE TABLE "InvoicingSettings" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "defaultAssigneeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoicingSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobInvoicingPlan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "origin" TEXT NOT NULL DEFAULT 'EXPLICIT',
    "mode" TEXT NOT NULL,
    "startDate" TEXT,
    "endDate" TEXT,
    "custom" JSONB,
    "timeZone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobInvoicingPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicingReminder" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "planId" TEXT,
    "planVersion" INTEGER,
    "source" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "dueDate" TEXT NOT NULL,
    "coverage" TEXT NOT NULL,
    "visitId" TEXT,
    "coverageStartDate" TEXT,
    "coverageEndDate" TEXT,
    "coverageTimeZone" TEXT,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "note" TEXT,
    "assigneeId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "manuallyEdited" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "invoiceId" TEXT,
    "resolutionReason" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoicingReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicingMutation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoicingMutation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InvoicingSettings_companyId_key" ON "InvoicingSettings"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "JobInvoicingPlan_jobId_key" ON "JobInvoicingPlan"("jobId");

-- CreateIndex
CREATE INDEX "JobInvoicingPlan_companyId_jobId_idx" ON "JobInvoicingPlan"("companyId", "jobId");

-- CreateIndex
CREATE INDEX "InvoicingReminder_companyId_state_dueDate_idx" ON "InvoicingReminder"("companyId", "state", "dueDate");

-- CreateIndex
CREATE INDEX "InvoicingReminder_companyId_jobId_state_idx" ON "InvoicingReminder"("companyId", "jobId", "state");

-- CreateIndex
CREATE INDEX "InvoicingReminder_companyId_assigneeId_idx" ON "InvoicingReminder"("companyId", "assigneeId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicingReminder_companyId_jobId_sourceKey_key" ON "InvoicingReminder"("companyId", "jobId", "sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicingMutation_companyId_key_key" ON "InvoicingMutation"("companyId", "key");

-- AddForeignKey
ALTER TABLE "InvoicingSettings" ADD CONSTRAINT "InvoicingSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_planId_fkey" FOREIGN KEY ("planId") REFERENCES "JobInvoicingPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingMutation" ADD CONSTRAINT "InvoicingMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Additive migration: no legacy plan, reminder, invoice coverage or assignee is inferred.
CREATE UNIQUE INDEX IF NOT EXISTS "User_companyId_id_key" ON "User"("companyId","id");
CREATE UNIQUE INDEX IF NOT EXISTS "Job_companyId_id_key" ON "Job"("companyId","id");
CREATE UNIQUE INDEX "Visit_companyId_jobId_id_key" ON "Visit"("companyId","jobId","id");
CREATE UNIQUE INDEX "Invoice_companyId_jobId_id_key" ON "Invoice"("companyId","jobId","id");
CREATE UNIQUE INDEX "JobInvoicingPlan_companyId_jobId_id_key" ON "JobInvoicingPlan"("companyId","jobId","id");
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_company_job_fkey" FOREIGN KEY ("companyId","jobId") REFERENCES "Job"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingSettings" ADD CONSTRAINT "InvoicingSettings_company_assignee_fkey" FOREIGN KEY ("companyId","defaultAssigneeId") REFERENCES "User"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_job_fkey" FOREIGN KEY ("companyId","jobId") REFERENCES "Job"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_plan_fkey" FOREIGN KEY ("companyId","jobId","planId") REFERENCES "JobInvoicingPlan"("companyId","jobId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_visit_fkey" FOREIGN KEY ("companyId","jobId","visitId") REFERENCES "Visit"("companyId","jobId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_invoice_fkey" FOREIGN KEY ("companyId","jobId","invoiceId") REFERENCES "Invoice"("companyId","jobId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_assignee_fkey" FOREIGN KEY ("companyId","assigneeId") REFERENCES "User"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_creator_fkey" FOREIGN KEY ("companyId","createdById") REFERENCES "User"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_company_resolver_fkey" FOREIGN KEY ("companyId","resolvedById") REFERENCES "User"("companyId","id") ON DELETE RESTRICT;
ALTER TABLE "InvoicingSettings" ADD CONSTRAINT "InvoicingSettings_version_check" CHECK (version>0);
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_identity_check" CHECK (version>0 AND origin IN ('DEFAULT','EXPLICIT') AND mode IN ('NONE','AFTER_VISIT','ON_CLOSE','MONTH_END','CUSTOM') AND length("timeZone")>0);
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_dates_check" CHECK (
  ("startDate" IS NULL OR ("startDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "startDate"::date::text="startDate" AND "startDate" BETWEEN '1900-01-01' AND '2200-12-31')) AND
  ("endDate" IS NULL OR ("endDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "endDate"::date::text="endDate" AND "endDate" BETWEEN '1900-01-01' AND '2200-12-31')) AND
  (mode IN ('MONTH_END','CUSTOM') AND "startDate" IS NOT NULL AND "endDate" IS NOT NULL AND "endDate">="startDate" AND "endDate"::date<= ("startDate"::date+INTERVAL '5 years')::date OR
   mode='ON_CLOSE' AND "endDate" IS NULL OR mode IN ('NONE','AFTER_VISIT') AND "startDate" IS NULL AND "endDate" IS NULL));
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_custom_check" CHECK ((mode='CUSTOM' AND custom IS NOT NULL AND jsonb_typeof(custom)='object') OR (mode<>'CUSTOM' AND custom IS NULL));
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_identity_check" CHECK (version>0 AND source IN ('MANUAL','AFTER_VISIT','LATE_VISIT','ON_CLOSE','CALENDAR') AND length("sourceKey") BETWEEN 1 AND 300 AND (("planId" IS NULL AND "planVersion" IS NULL) OR ("planId" IS NOT NULL AND "planVersion" IS NOT NULL AND "planVersion">0)));
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_due_date_check" CHECK ("dueDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "dueDate"::date::text="dueDate" AND "dueDate" BETWEEN '1900-01-01' AND '2200-12-31');
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_coverage_check" CHECK (
 (coverage='JOB' AND "visitId" IS NULL AND "coverageStartDate" IS NULL AND "coverageEndDate" IS NULL AND "coverageTimeZone" IS NULL AND "periodStart" IS NULL AND "periodEnd" IS NULL) OR
 (coverage='VISIT' AND "visitId" IS NOT NULL AND "coverageStartDate" IS NULL AND "coverageEndDate" IS NULL AND "coverageTimeZone" IS NULL AND "periodStart" IS NULL AND "periodEnd" IS NULL) OR
 (coverage='PERIOD' AND "visitId" IS NULL AND "coverageStartDate" IS NOT NULL AND "coverageEndDate" IS NOT NULL AND "coverageTimeZone" IS NOT NULL AND length("coverageTimeZone")>0 AND "periodStart" IS NOT NULL AND "periodEnd" IS NOT NULL AND "periodEnd">"periodStart" AND "periodEnd"-"periodStart"<=INTERVAL '366 days' AND "coverageStartDate"<"coverageEndDate" AND "coverageStartDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "coverageEndDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "coverageStartDate"::date::text="coverageStartDate" AND "coverageEndDate"::date::text="coverageEndDate" AND "coverageStartDate">='1900-01-01' AND "coverageEndDate"<='2200-12-31'));
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_source_check" CHECK ((source='CALENDAR' AND coverage='PERIOD' AND "planId" IS NOT NULL) OR (source IN ('AFTER_VISIT','LATE_VISIT') AND coverage='VISIT') OR source IN ('MANUAL','ON_CLOSE'));
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_resolution_check" CHECK (
 (state='OPEN' AND "invoiceId" IS NULL AND "resolvedAt" IS NULL AND "resolvedById" IS NULL AND "resolutionReason" IS NULL) OR
 (state='INVOICED' AND "invoiceId" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolvedById" IS NOT NULL AND "resolutionReason" IS NOT NULL AND length(btrim("resolutionReason"))>0) OR
 (state IN ('DISMISSED','CANCELED') AND "invoiceId" IS NULL AND "resolvedAt" IS NOT NULL AND "resolvedById" IS NOT NULL AND "resolutionReason" IS NOT NULL AND length(btrim("resolutionReason"))>0));
ALTER TABLE "InvoicingMutation" ADD CONSTRAINT "InvoicingMutation_request_check" CHECK (length(key) BETWEEN 8 AND 150 AND fingerprint ~ '^[a-f0-9]{64}$' AND jsonb_typeof(result)='object');
