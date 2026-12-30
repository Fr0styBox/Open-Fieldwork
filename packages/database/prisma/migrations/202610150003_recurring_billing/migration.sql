-- CreateEnum
CREATE TYPE "BillingBasis" AS ENUM ('MANUAL', 'PER_VISIT', 'FIXED_PERIOD');

-- DropIndex
DROP INDEX "Invoice_jobId_key";

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "billingBasis" "BillingBasis" NOT NULL DEFAULT 'MANUAL';

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "pricingCapturedAt" TIMESTAMP(3),
ADD COLUMN     "pricingCustomized" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "taxBps" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "billingBasis" "BillingBasis",
ADD COLUMN     "billingFingerprint" TEXT,
ADD COLUMN     "billingKey" TEXT,
ADD COLUMN     "periodEnd" TIMESTAMP(3),
ADD COLUMN     "periodStart" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "InvoiceLineItem" ADD COLUMN     "serviceDate" TIMESTAMP(3),
ADD COLUMN     "sourceVisitId" TEXT;

-- CreateTable
CREATE TABLE "VisitLineItem" (
    "id" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "unitCostCents" INTEGER NOT NULL DEFAULT 0,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "totalCents" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "VisitLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceVisit" (
    "visitId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "serviceDate" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceVisit_pkey" PRIMARY KEY ("visitId")
);

-- CreateIndex
CREATE INDEX "VisitLineItem_visitId_position_idx" ON "VisitLineItem"("visitId", "position");

-- CreateIndex
CREATE INDEX "InvoiceVisit_companyId_invoiceId_idx" ON "InvoiceVisit"("companyId", "invoiceId");

-- CreateIndex
CREATE INDEX "Invoice_companyId_jobId_periodStart_periodEnd_idx" ON "Invoice"("companyId", "jobId", "periodStart", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_companyId_billingKey_key" ON "Invoice"("companyId", "billingKey");

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_sourceVisitId_fkey" FOREIGN KEY ("sourceVisitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitLineItem" ADD CONSTRAINT "VisitLineItem_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Preserve the previous one-off idempotency guarantee after lifting jobId uniqueness.
UPDATE "Invoice" SET "billingKey" = 'single:' || "jobId" WHERE "jobId" IS NOT NULL;

-- Legacy visits did not have independent prices. Capture the current template once,
-- without pretending to reconstruct earlier visit-specific price history.
UPDATE "Visit" AS v SET "taxBps" = j."taxBps", "pricingCapturedAt" = CURRENT_TIMESTAMP
FROM "Job" AS j WHERE v."jobId" = j."id";
INSERT INTO "VisitLineItem" ("id", "visitId", "name", "quantity", "unitPriceCents", "unitCostCents", "taxable", "totalCents", "position")
SELECT 'legacy_' || md5(v."id" || ':' || l."id"), v."id", l."name", l."quantity", l."unitPriceCents", l."unitCostCents", l."taxable", l."totalCents", l."position"
FROM "Visit" AS v JOIN "JobLineItem" AS l ON l."jobId" = v."jobId";

ALTER TABLE "VisitLineItem" ADD CONSTRAINT "VisitLineItem_amounts_check" CHECK ("quantity" > 0 AND "unitPriceCents" >= 0 AND "unitCostCents" >= 0 AND "totalCents" >= 0);
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_tax_check" CHECK ("taxBps" BETWEEN 0 AND 10000);
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_period_check" CHECK (("periodStart" IS NULL AND "periodEnd" IS NULL) OR ("periodStart" IS NOT NULL AND "periodEnd" IS NOT NULL AND "periodEnd" > "periodStart"));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_fixed_period_check" CHECK ("billingBasis" IS DISTINCT FROM 'FIXED_PERIOD' OR ("periodStart" IS NOT NULL AND "periodEnd" IS NOT NULL));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_cycle_identity_check" CHECK ("billingBasis" IS NULL OR ("billingKey" IS NOT NULL AND "billingFingerprint" IS NOT NULL));
