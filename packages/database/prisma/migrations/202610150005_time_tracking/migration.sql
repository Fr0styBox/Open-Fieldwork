-- CreateEnum
CREATE TYPE "TimeSource" AS ENUM ('MANUAL', 'TIMER');

-- CreateEnum
CREATE TYPE "TimeReviewStatus" AS ENUM ('UNAPPROVED', 'APPROVED', 'PAID');

-- CreateEnum
CREATE TYPE "TimeDisplayFormat" AS ENUM ('HOURS_MINUTES', 'DECIMAL');

-- DropForeignKey
ALTER TABLE "TimeEntry" DROP CONSTRAINT "TimeEntry_jobId_fkey";

-- AlterTable
ALTER TABLE "TimeEntry" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "assessmentId" TEXT,
ADD COLUMN     "categoryCode" TEXT,
ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "categoryName" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paidById" TEXT,
ADD COLUMN     "payable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "source" "TimeSource" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "status" "TimeReviewStatus" NOT NULL DEFAULT 'UNAPPROVED',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "jobId" DROP NOT NULL,
ALTER COLUMN "endedAt" DROP NOT NULL,
ALTER COLUMN "durationMinutes" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "durationSeconds" SET DATA TYPE DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "TimeCategory" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "payable" BOOLEAN NOT NULL DEFAULT true,
    "builtIn" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimeSettings" (
    "companyId" TEXT NOT NULL,
    "weekStartsOn" INTEGER NOT NULL DEFAULT 1,
    "displayFormat" "TimeDisplayFormat" NOT NULL DEFAULT 'HOURS_MINUTES',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TimeSettings_pkey" PRIMARY KEY ("companyId")
);

-- CreateTable
CREATE TABLE "TimeMutation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TimeMutation_pkey" PRIMARY KEY ("id")
);

-- Backfill existing manual records without changing duration or wage snapshots.
INSERT INTO "TimeCategory" ("id", "companyId", "code", "name", "payable", "builtIn", "updatedAt")
SELECT md5('time-category:' || c."id" || ':' || b.code), c."id", b.code, b.name,
       b.code <> 'BREAK', true, CURRENT_TIMESTAMP
FROM "Company" c CROSS JOIN (VALUES
  ('JOB', 'Job'), ('VISIT', 'Visit'), ('ASSESSMENT', 'Assessment'), ('GENERAL', 'General'),
  ('DRIVING', 'Driving'), ('OFFICE', 'Office'), ('SUPPLIES', 'Supplies'), ('BREAK', 'Break')
) AS b(code, name);
UPDATE "TimeEntry" e SET "categoryCode" = CASE WHEN e."visitId" IS NULL THEN 'JOB' ELSE 'VISIT' END,
  "categoryName" = CASE WHEN e."visitId" IS NULL THEN 'Job' ELSE 'Visit' END,
  "categoryId" = md5('time-category:' || e."companyId" || ':' || CASE WHEN e."visitId" IS NULL THEN 'JOB' ELSE 'VISIT' END),
  "updatedAt" = e."createdAt";
ALTER TABLE "TimeEntry" ALTER COLUMN "categoryCode" SET NOT NULL,
  ALTER COLUMN "categoryId" SET NOT NULL, ALTER COLUMN "categoryName" SET NOT NULL,
  ALTER COLUMN "updatedAt" DROP DEFAULT;

-- A partial unique constraint protects live timer uniqueness even across processes.
CREATE UNIQUE INDEX "TimeEntry_one_active_per_employee" ON "TimeEntry" ("companyId", "userId")
WHERE "endedAt" IS NULL AND "deletedAt" IS NULL;
ALTER TABLE "TimeEntry" DROP CONSTRAINT "TimeEntry_dates_check";
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_dates_check" CHECK (
  "hourlyCostCents" >= 0 AND "durationSeconds" >= 0 AND "durationSeconds" < 9007199254740991
  AND "durationSeconds" = floor("durationSeconds") AND "durationMinutes" >= 0
  AND "durationMinutes" < 9007199254740991 AND "durationMinutes" = floor("durationMinutes")
  AND (("endedAt" IS NULL AND "source" = 'TIMER' AND "durationSeconds" = 0 AND "durationMinutes" = 0
        AND "deletedAt" IS NULL AND "status" = 'UNAPPROVED')
    OR ("endedAt" IS NOT NULL AND "endedAt" >= "startedAt"
        AND ("source" = 'TIMER' OR ("endedAt" > "startedAt" AND "durationSeconds" > 0))))
);
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_activity_check" CHECK (
  ("categoryCode" = 'JOB' AND "jobId" IS NOT NULL AND "visitId" IS NULL AND "assessmentId" IS NULL)
  OR ("categoryCode" = 'VISIT' AND "jobId" IS NOT NULL AND "visitId" IS NOT NULL AND "assessmentId" IS NULL)
  OR ("categoryCode" = 'ASSESSMENT' AND "assessmentId" IS NOT NULL AND "jobId" IS NULL AND "visitId" IS NULL)
  OR ("categoryCode" NOT IN ('JOB','VISIT','ASSESSMENT') AND "jobId" IS NULL AND "visitId" IS NULL AND "assessmentId" IS NULL)
);
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_review_check" CHECK (
  "version" > 0 AND ("status" = 'UNAPPROVED' OR ("approvedAt" IS NOT NULL AND "approvedById" IS NOT NULL))
  AND ("status" <> 'PAID' OR ("paidAt" IS NOT NULL AND "paidById" IS NOT NULL))
);
ALTER TABLE "TimeSettings" ADD CONSTRAINT "TimeSettings_week_check" CHECK ("weekStartsOn" BETWEEN 0 AND 6 AND "version" > 0);

-- CreateIndex
CREATE UNIQUE INDEX "TimeCategory_companyId_code_key" ON "TimeCategory"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "TimeMutation_companyId_key_key" ON "TimeMutation"("companyId", "key");

-- CreateIndex
CREATE INDEX "TimeEntry_companyId_status_endedAt_idx" ON "TimeEntry"("companyId", "status", "endedAt");

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "TimeCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeCategory" ADD CONSTRAINT "TimeCategory_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeSettings" ADD CONSTRAINT "TimeSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeMutation" ADD CONSTRAINT "TimeMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
