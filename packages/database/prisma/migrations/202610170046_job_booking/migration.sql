-- Job booking forms with bookable services copied from the catalog, and the online-booking marker on the one-off jobs
-- they create.

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "bookedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "RequestFormService" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "productId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "minutes" INTEGER NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "unitCostCents" INTEGER NOT NULL DEFAULT 0,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "allowQuantity" BOOLEAN NOT NULL DEFAULT false,
    "minQuantity" INTEGER NOT NULL DEFAULT 1,
    "maxQuantity" INTEGER NOT NULL DEFAULT 1,
    "position" INTEGER NOT NULL,

    CONSTRAINT "RequestFormService_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RequestFormService_formId_position_idx" ON "RequestFormService"("formId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "RequestFormService_formId_productId_key" ON "RequestFormService"("formId", "productId");

-- AddForeignKey
ALTER TABLE "RequestFormService" ADD CONSTRAINT "RequestFormService_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestFormService" ADD CONSTRAINT "RequestFormService_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
-- Booking forms are ASSESSMENT (with a duration and optional approval) or JOB (durations come from the services; no
-- approval); every booking form sets its interval, earliest day and buffer within their choices.
ALTER TABLE "RequestForm" DROP CONSTRAINT "RequestForm_booking_check";
ALTER TABLE "RequestForm" ADD CONSTRAINT "RequestForm_booking_check" CHECK (
  ("bookingKind" IS NULL AND "bookingMinutes" IS NULL AND "bookingInterval" IS NULL AND "bookingEarliestDays" IS NULL AND "bookingBuffer" IS NULL AND NOT "bookingApproval")
  OR (coalesce("bookingKind", '') IN ('ASSESSMENT', 'JOB')
    AND (CASE WHEN "bookingKind" = 'ASSESSMENT' THEN "bookingMinutes" IS NOT NULL AND "bookingMinutes" BETWEEN 15 AND 720 AND "bookingMinutes" % 15 = 0
      ELSE "bookingMinutes" IS NULL AND NOT "bookingApproval" END)
    AND "bookingInterval" IS NOT NULL AND "bookingInterval" IN (30, 60, 120, 180, 240)
    AND "bookingEarliestDays" IS NOT NULL AND "bookingEarliestDays" BETWEEN 0 AND 30
    AND "bookingBuffer" IS NOT NULL AND "bookingBuffer" IN (0, 30, 60)));
CREATE UNIQUE INDEX "Product_company_id_key" ON "Product"("companyId", id);
ALTER TABLE "RequestFormService" ADD CONSTRAINT "RequestFormService_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "RequestFormService" ADD CONSTRAINT "RequestFormService_product_scope_fkey" FOREIGN KEY ("companyId", "productId") REFERENCES "Product"("companyId", id) ON DELETE SET NULL ("productId");
-- A service has a trimmed name, a duration in quarter hours up to 12 hours, a price and cost within line-item limits,
-- and a quantity range of 1-99 when clients may choose a quantity (otherwise exactly 1).
ALTER TABLE "RequestFormService" ADD CONSTRAINT "RequestFormService_content_check" CHECK (
  length("name") BETWEEN 1 AND 200 AND "name" = btrim("name") AND coalesce(length("description"), 1) BETWEEN 1 AND 2000
  AND "minutes" BETWEEN 15 AND 720 AND "minutes" % 15 = 0
  AND "unitPriceCents" BETWEEN 0 AND 100000000 AND "unitCostCents" BETWEEN 0 AND 100000000 AND "position" BETWEEN 0 AND 99
  AND (("allowQuantity" AND "minQuantity" BETWEEN 1 AND 99 AND "maxQuantity" BETWEEN "minQuantity" AND 99)
    OR (NOT "allowQuantity" AND "minQuantity" = 1 AND "maxQuantity" = 1)));
