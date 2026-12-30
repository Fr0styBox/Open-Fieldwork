-- AlterEnum
ALTER TYPE "InvoiceStatus" ADD VALUE 'BAD_DEBT';

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "badDebtAt" TIMESTAMP(3),
ADD COLUMN     "badDebtCents" INTEGER,
ADD COLUMN     "badDebtReason" TEXT;

-- SQL-only invariants. The new enum value is compared as text because it cannot be used as an enum
-- literal in the transaction that adds it. Never regenerate this schema with db push or migrate dev.
-- A bad-debt invoice records exactly its written-off remaining balance and when; no other status carries one.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_bad_debt_check" CHECK(
  ((status::text = 'BAD_DEBT') = ("badDebtAt" IS NOT NULL))
  AND (("badDebtAt" IS NULL) = ("badDebtCents" IS NULL))
  AND ("badDebtCents" IS NULL OR ("badDebtCents" > 0 AND "badDebtCents"::bigint = "totalCents"::bigint - "paidCents"))
  AND ("badDebtReason" IS NULL OR ("badDebtAt" IS NOT NULL AND char_length("badDebtReason") BETWEEN 1 AND 500)));
-- Delivery outcomes may now record a skipped bad-debt invoice; every other rule is unchanged from migration011.
ALTER TABLE "InvoiceDeliveryItem" DROP CONSTRAINT "InvoiceDeliveryItem_outcome_check";
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_outcome_check" CHECK(
  position BETWEEN 0 AND 99
  AND "statusBefore" IN ('DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID','BAD_DEBT')
  AND ((method='EMAIL' AND outcome IN ('ISSUED_AND_QUEUED','QUEUED','SKIPPED')) OR (method='PRINT' AND outcome IN ('PRINTED','SKIPPED')))
  AND ((outcome='SKIPPED') = (reason IS NOT NULL))
  AND ((outcome IN ('ISSUED_AND_QUEUED','QUEUED')) = ("outboxEventId" IS NOT NULL))
  AND (outcome<>'ISSUED_AND_QUEUED' OR "statusBefore"='DRAFT')
  AND (outcome NOT IN ('QUEUED','PRINTED') OR "statusBefore" IN ('ISSUED','PARTIALLY_PAID'))
  AND (reason IS NULL OR reason ~ '^[A-Z_]{3,60}$'));
