-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "accountingCodeId" TEXT,
ADD COLUMN     "accountingCodeLabel" TEXT,
ADD COLUMN     "adjustmentReason" TEXT,
ADD COLUMN     "costBasis" TEXT NOT NULL DEFAULT 'AS_ENTERED',
ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "expenseDate" TEXT,
ADD COLUMN     "name" TEXT,
ADD COLUMN     "originalExpenseId" TEXT,
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paidById" TEXT,
ADD COLUMN     "payrollBatchId" TEXT,
ADD COLUMN     "reimbursableToId" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "updatedAt" TIMESTAMP(3),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "jobId" DROP NOT NULL;

-- Preserve every original column, including timestamp precision and unknown authors.
-- Existing TIMESTAMP values represent UTC instants; derive only the new business date.
UPDATE "Expense" e SET
  "expenseDate" = to_char((e."incurredAt" AT TIME ZONE 'UTC') AT TIME ZONE c."timeZone", 'YYYY-MM-DD'),
  "updatedAt" = e."createdAt", "source" = 'LEGACY', "costBasis" = 'UNKNOWN'
FROM "Company" c WHERE c."id" = e."companyId";
ALTER TABLE "Expense" ALTER COLUMN "expenseDate" SET NOT NULL, ALTER COLUMN "updatedAt" SET NOT NULL;

-- CreateTable
CREATE TABLE "ExpenseCode" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "normalizedLabel" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseReceipt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "objectKey" TEXT NOT NULL,
    "sealedKey" TEXT,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "pageCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,

    CONSTRAINT "ExpenseReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseMutation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseMutation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollBatch" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "throughDate" TEXT NOT NULL,
    "cutoffAt" TIMESTAMP(3) NOT NULL,
    "includeTime" BOOLEAN NOT NULL,
    "userIds" JSONB NOT NULL,
    "timeEntries" JSONB NOT NULL,
    "expenseItems" JSONB NOT NULL,
    "timeCostCents" DOUBLE PRECISION NOT NULL,
    "payableSeconds" DOUBLE PRECISION NOT NULL,
    "expenseCents" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseCode_companyId_normalizedLabel_key" ON "ExpenseCode"("companyId", "normalizedLabel");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseReceipt_objectKey_key" ON "ExpenseReceipt"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseReceipt_sealedKey_key" ON "ExpenseReceipt"("sealedKey");

-- CreateIndex
CREATE INDEX "ExpenseReceipt_companyId_expenseId_idx" ON "ExpenseReceipt"("companyId", "expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseMutation_companyId_key_key" ON "ExpenseMutation"("companyId", "key");

-- CreateIndex
CREATE INDEX "PayrollBatch_companyId_createdAt_idx" ON "PayrollBatch"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollBatch_companyId_idempotencyKey_key" ON "PayrollBatch"("companyId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "Expense_companyId_expenseDate_idx" ON "Expense"("companyId", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_companyId_createdById_idx" ON "Expense"("companyId", "createdById");

-- CreateIndex
CREATE INDEX "Expense_companyId_reimbursableToId_paidAt_idx" ON "Expense"("companyId", "reimbursableToId", "paidAt");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_reimbursableToId_fkey" FOREIGN KEY ("reimbursableToId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_accountingCodeId_fkey" FOREIGN KEY ("accountingCodeId") REFERENCES "ExpenseCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_payrollBatchId_fkey" FOREIGN KEY ("payrollBatchId") REFERENCES "PayrollBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_originalExpenseId_fkey" FOREIGN KEY ("originalExpenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseCode" ADD CONSTRAINT "ExpenseCode_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseReceipt" ADD CONSTRAINT "ExpenseReceipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseReceipt" ADD CONSTRAINT "ExpenseReceipt_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseMutation" ADD CONSTRAINT "ExpenseMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollBatch" ADD CONSTRAINT "PayrollBatch_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollBatch" ADD CONSTRAINT "PayrollBatch_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Legacy rows retain amounts that predate API bounds and may later receive signed
-- audited corrections. New manual entries and adjustments use bounded cents.
ALTER TABLE "Expense" DROP CONSTRAINT "Expense_amount_check";
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_amount_check" CHECK (
  ("source" = 'LEGACY' AND "amountCents" <> 0) OR
  ("source" <> 'LEGACY' AND "amountCents" <> 0 AND "amountCents" BETWEEN -100000000 AND 100000000));
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_state_check" CHECK (
  "version" > 0 AND "source" IN ('LEGACY', 'MANUAL', 'ADJUSTMENT') AND
  "costBasis" IN ('UNKNOWN', 'AS_ENTERED') AND
  (("source" = 'LEGACY' AND "costBasis" = 'UNKNOWN') OR ("source" <> 'LEGACY' AND "costBasis" = 'AS_ENTERED')) AND
  "expenseDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "expenseDate"::date::text = "expenseDate" AND
  (("accountingCodeId" IS NULL) = ("accountingCodeLabel" IS NULL)) AND
  ("reimbursableToId" IS NULL OR "amountCents" > 0) AND
  (("deletedAt" IS NULL) = ("deletedById" IS NULL)) AND
  (("source" = 'ADJUSTMENT' AND "originalExpenseId" IS NOT NULL AND "originalExpenseId" <> "id" AND "adjustmentReason" IS NOT NULL AND length(btrim("adjustmentReason")) > 0) OR
   ("source" <> 'ADJUSTMENT' AND "originalExpenseId" IS NULL AND "adjustmentReason" IS NULL)) AND
  (("paidAt" IS NULL AND "paidById" IS NULL AND "payrollBatchId" IS NULL) OR
   ("paidAt" IS NOT NULL AND "paidById" IS NOT NULL AND "payrollBatchId" IS NOT NULL AND "reimbursableToId" IS NOT NULL AND "amountCents" > 0 AND "deletedAt" IS NULL)));
ALTER TABLE "ExpenseCode" ADD CONSTRAINT "ExpenseCode_state_check" CHECK (
  "version" > 0 AND length(btrim("label")) BETWEEN 1 AND 100 AND length("normalizedLabel") > 0);
ALTER TABLE "ExpenseReceipt" ADD CONSTRAINT "ExpenseReceipt_state_check" CHECK (
  "size" BETWEEN 1 AND 20971520 AND "contentType" IN ('image/png', 'image/jpeg', 'application/pdf') AND
  "status" IN ('PENDING', 'READY') AND (("deletedAt" IS NULL) = ("deletedById" IS NULL)) AND
  (("status" = 'PENDING' AND "sealedKey" IS NULL AND "sha256" IS NULL AND "completedAt" IS NULL AND "width" IS NULL AND "height" IS NULL AND "pageCount" IS NULL) OR
   ("status" = 'READY' AND "sealedKey" IS NOT NULL AND "sealedKey" <> "objectKey" AND "sha256" IS NOT NULL AND "sha256" ~ '^[a-f0-9]{64}$' AND "completedAt" IS NOT NULL AND
    (("contentType" = 'application/pdf' AND "pageCount" IS NOT NULL AND "pageCount" BETWEEN 1 AND 200 AND "width" IS NULL AND "height" IS NULL) OR
     ("contentType" IN ('image/png','image/jpeg') AND "pageCount" IS NULL AND "width" IS NOT NULL AND "height" IS NOT NULL AND "width" BETWEEN 1 AND 10000 AND "height" BETWEEN 1 AND 10000 AND "width"::bigint * "height" <= 25000000)))));
-- DOUBLE PRECISION stores these integer aggregates exactly up to JS's safe limit.
-- Bounds reject fractions, NaN and infinity; receipt/expense rows retain Int cents.
ALTER TABLE "PayrollBatch" ADD CONSTRAINT "PayrollBatch_totals_check" CHECK (
  "timeCostCents" BETWEEN 0 AND 9007199254740991 AND "timeCostCents" = trunc("timeCostCents") AND
  "expenseCents" BETWEEN 0 AND 9007199254740991 AND "expenseCents" = trunc("expenseCents") AND
  "payableSeconds" BETWEEN 0 AND 9007199254740991 AND "payableSeconds" = trunc("payableSeconds"));
ALTER TABLE "PayrollBatch" ADD CONSTRAINT "PayrollBatch_selection_check" CHECK (
  length("actorName") > 0 AND jsonb_typeof("userIds") = 'array' AND jsonb_array_length("userIds") BETWEEN 1 AND 100 AND
  jsonb_typeof("timeEntries") = 'array' AND jsonb_typeof("expenseItems") = 'array' AND jsonb_array_length("expenseItems") <= 500 AND
  ("includeTime" OR (jsonb_array_length("timeEntries") = 0 AND "timeCostCents" = 0 AND "payableSeconds" = 0)) AND
  "throughDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "throughDate"::date::text = "throughDate");
