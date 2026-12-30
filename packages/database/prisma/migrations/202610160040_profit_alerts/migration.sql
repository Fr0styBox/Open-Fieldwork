-- An account-wide minimum profit margin for one-off jobs, the jobs currently below it, and when the daily digest last
-- went to administrators.


-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "profitAlertBps" INTEGER,
ADD COLUMN     "profitDigestSentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "JobProfitFlag" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "marginBps" INTEGER NOT NULL,
    "thresholdBps" INTEGER NOT NULL,
    "flaggedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobProfitFlag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JobProfitFlag_jobId_key" ON "JobProfitFlag"("jobId");

-- CreateIndex
CREATE INDEX "JobProfitFlag_companyId_flaggedAt_idx" ON "JobProfitFlag"("companyId", "flaggedAt");

-- AddForeignKey
ALTER TABLE "JobProfitFlag" ADD CONSTRAINT "JobProfitFlag_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobProfitFlag" ADD CONSTRAINT "JobProfitFlag_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
-- The alert is a margin between 0.01% and 100%, or off.
ALTER TABLE "Company" ADD CONSTRAINT "Company_profit_alert_check" CHECK ("profitAlertBps" IS NULL OR "profitAlertBps" BETWEEN 1 AND 10000);
-- A flag records an alert between 0.01% and 100% and a margin below it.
ALTER TABLE "JobProfitFlag" ADD CONSTRAINT "JobProfitFlag_margin_check" CHECK ("thresholdBps" BETWEEN 1 AND 10000 AND "marginBps" < "thresholdBps");
-- The flagged job belongs to the flag's company; the flag goes with the job.
ALTER TABLE "JobProfitFlag" ADD CONSTRAINT "JobProfitFlag_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", "id") ON DELETE CASCADE;
