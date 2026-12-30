-- Assessment booking forms with bookable team members and per-member booking hours, booking approval on requests, and
-- the company service area as postal codes that a form can require.

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "serviceAreaCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "bookingHours" JSONB;

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "approvalPending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "bookedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "RequestForm" ADD COLUMN     "bookingApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "bookingBuffer" INTEGER,
ADD COLUMN     "bookingEarliestDays" INTEGER,
ADD COLUMN     "bookingInterval" INTEGER,
ADD COLUMN     "bookingKind" TEXT,
ADD COLUMN     "bookingMinutes" INTEGER,
ADD COLUMN     "serviceAreaOnly" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "RequestFormBookable" (
    "companyId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "RequestFormBookable_pkey" PRIMARY KEY ("formId","userId")
);

-- CreateIndex
CREATE INDEX "RequestFormBookable_userId_idx" ON "RequestFormBookable"("userId");

-- AddForeignKey
ALTER TABLE "RequestFormBookable" ADD CONSTRAINT "RequestFormBookable_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestFormBookable" ADD CONSTRAINT "RequestFormBookable_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
-- Service area codes: upper case without spaces, 2-12 letters, digits or dashes, optionally ending in * (a prefix).
ALTER TABLE "Company" ADD CONSTRAINT "Company_service_area_check" CHECK (
  "serviceAreaCodes" IS NOT NULL AND cardinality("serviceAreaCodes") <= 500 AND array_position("serviceAreaCodes", NULL) IS NULL
  AND array_to_string("serviceAreaCodes", ',') ~ '^([A-Z0-9-]{2,12}\*?(,[A-Z0-9-]{2,12}\*?)*)?$');
ALTER TABLE "User" ADD CONSTRAINT "User_booking_hours_check" CHECK ("bookingHours" IS NULL OR jsonb_typeof("bookingHours") = 'object');
-- A request form has no booking settings; an assessment booking form has all of them within their choices.
ALTER TABLE "RequestForm" ADD CONSTRAINT "RequestForm_booking_check" CHECK (
  ("bookingKind" IS NULL AND "bookingMinutes" IS NULL AND "bookingInterval" IS NULL AND "bookingEarliestDays" IS NULL AND "bookingBuffer" IS NULL AND NOT "bookingApproval")
  OR (coalesce("bookingKind", '') = 'ASSESSMENT'
    AND "bookingMinutes" IS NOT NULL AND "bookingMinutes" BETWEEN 15 AND 720 AND "bookingMinutes" % 15 = 0
    AND "bookingInterval" IS NOT NULL AND "bookingInterval" IN (30, 60, 120, 180, 240)
    AND "bookingEarliestDays" IS NOT NULL AND "bookingEarliestDays" BETWEEN 0 AND 30
    AND "bookingBuffer" IS NOT NULL AND "bookingBuffer" IN (0, 30, 60)));
ALTER TABLE "RequestFormBookable" ADD CONSTRAINT "RequestFormBookable_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "RequestFormBookable" ADD CONSTRAINT "RequestFormBookable_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
-- Only online submissions are booked; a pending booking is an open assessment request that nobody has approved; an
-- approval names who approved it, within the company.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_booking_check" CHECK (
  ("bookedAt" IS NOT NULL OR (NOT "approvalPending" AND "approvedAt" IS NULL))
  AND ("bookedAt" IS NULL OR "answers" IS NOT NULL)
  AND (("approvedAt" IS NULL) = ("approvedById" IS NULL))
  AND (NOT "approvalPending" OR ("approvedAt" IS NULL AND "status" = 'ASSESSMENT')));
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_approver_scope_fkey" FOREIGN KEY ("companyId", "approvedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
CREATE INDEX "ServiceRequest_pending_idx" ON "ServiceRequest"("companyId") WHERE "approvalPending";
