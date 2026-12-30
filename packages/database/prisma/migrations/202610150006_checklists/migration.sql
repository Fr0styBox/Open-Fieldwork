-- CreateTable
CREATE TABLE "ChecklistTemplate" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "autoAttachJobs" BOOLEAN NOT NULL DEFAULT false,
    "autoAttachAssessments" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "currentRevisionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistTemplateRevision" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "definition" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistTemplateRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobChecklistBinding" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateRevisionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobChecklistBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistInstance" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateRevisionId" TEXT NOT NULL,
    "jobId" TEXT,
    "visitId" TEXT,
    "assessmentId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistSubmission" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "answers" JSONB NOT NULL,
    "progress" JSONB NOT NULL,
    "savedById" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,

    CONSTRAINT "ChecklistSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistAsset" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sealedKey" TEXT,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ChecklistAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistEmail" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "outboxId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistTemplate_currentRevisionId_key" ON "ChecklistTemplate"("currentRevisionId");

-- CreateIndex
CREATE INDEX "ChecklistTemplate_companyId_active_idx" ON "ChecklistTemplate"("companyId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistTemplateRevision_templateId_version_key" ON "ChecklistTemplateRevision"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "JobChecklistBinding_jobId_templateId_key" ON "JobChecklistBinding"("jobId", "templateId");

-- CreateIndex
CREATE INDEX "ChecklistInstance_companyId_jobId_idx" ON "ChecklistInstance"("companyId", "jobId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistInstance_visitId_templateId_key" ON "ChecklistInstance"("visitId", "templateId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistInstance_assessmentId_templateId_key" ON "ChecklistInstance"("assessmentId", "templateId");

-- CreateIndex
CREATE INDEX "ChecklistSubmission_companyId_savedAt_idx" ON "ChecklistSubmission"("companyId", "savedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSubmission_companyId_idempotencyKey_key" ON "ChecklistSubmission"("companyId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSubmission_instanceId_version_key" ON "ChecklistSubmission"("instanceId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistAsset_objectKey_key" ON "ChecklistAsset"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistAsset_sealedKey_key" ON "ChecklistAsset"("sealedKey");

-- CreateIndex
CREATE INDEX "ChecklistAsset_companyId_instanceId_idx" ON "ChecklistAsset"("companyId", "instanceId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistEmail_outboxId_key" ON "ChecklistEmail"("outboxId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistEmail_companyId_idempotencyKey_key" ON "ChecklistEmail"("companyId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "ChecklistTemplate" ADD CONSTRAINT "ChecklistTemplate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistTemplate" ADD CONSTRAINT "ChecklistTemplate_currentRevisionId_fkey" FOREIGN KEY ("currentRevisionId") REFERENCES "ChecklistTemplateRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistTemplateRevision" ADD CONSTRAINT "ChecklistTemplateRevision_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistTemplateRevision" ADD CONSTRAINT "ChecklistTemplateRevision_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobChecklistBinding" ADD CONSTRAINT "JobChecklistBinding_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobChecklistBinding" ADD CONSTRAINT "JobChecklistBinding_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobChecklistBinding" ADD CONSTRAINT "JobChecklistBinding_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobChecklistBinding" ADD CONSTRAINT "JobChecklistBinding_templateRevisionId_fkey" FOREIGN KEY ("templateRevisionId") REFERENCES "ChecklistTemplateRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_templateRevisionId_fkey" FOREIGN KEY ("templateRevisionId") REFERENCES "ChecklistTemplateRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistSubmission" ADD CONSTRAINT "ChecklistSubmission_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistSubmission" ADD CONSTRAINT "ChecklistSubmission_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistSubmission" ADD CONSTRAINT "ChecklistSubmission_savedById_fkey" FOREIGN KEY ("savedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistAsset" ADD CONSTRAINT "ChecklistAsset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistAsset" ADD CONSTRAINT "ChecklistAsset_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistEmail" ADD CONSTRAINT "ChecklistEmail_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistEmail" ADD CONSTRAINT "ChecklistEmail_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistEmail" ADD CONSTRAINT "ChecklistEmail_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ChecklistSubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Target identity is permanent; archiving retains checklist evidence.
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_target_check" CHECK (
  ("visitId" IS NOT NULL AND "assessmentId" IS NULL AND "jobId" IS NOT NULL)
  OR ("visitId" IS NULL AND "assessmentId" IS NOT NULL AND "jobId" IS NULL)
);
ALTER TABLE "ChecklistTemplate" ADD CONSTRAINT "ChecklistTemplate_version_check" CHECK ("version" > 0);
ALTER TABLE "ChecklistTemplateRevision" ADD CONSTRAINT "ChecklistTemplateRevision_version_check" CHECK ("version" > 0);
ALTER TABLE "ChecklistInstance" ADD CONSTRAINT "ChecklistInstance_version_check" CHECK ("version" > 0);
ALTER TABLE "ChecklistSubmission" ADD CONSTRAINT "ChecklistSubmission_version_check" CHECK ("version" > 1);
ALTER TABLE "ChecklistAsset" ADD CONSTRAINT "ChecklistAsset_media_check" CHECK (
  "kind" IN ('IMAGE','SIGNATURE') AND "status" IN ('PENDING','READY')
  AND "contentType" IN ('image/png','image/jpeg') AND "size" > 0 AND "size" < 50000000
  AND ("kind" <> 'SIGNATURE' OR "size" <= 1048576)
  AND ("status" = 'PENDING' OR (
    "sealedKey" IS NOT NULL AND "sealedKey" <> "objectKey" AND "completedAt" IS NOT NULL
    AND "sha256" IS NOT NULL AND "sha256" ~ '^[a-f0-9]{64}$' AND "width" IS NOT NULL AND "height" IS NOT NULL
    AND "width" BETWEEN 1 AND 10000 AND "height" BETWEEN 1 AND 10000
    AND "width"::bigint * "height"::bigint <= 25000000
  ))
);
