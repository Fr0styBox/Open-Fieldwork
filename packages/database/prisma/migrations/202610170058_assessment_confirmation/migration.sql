-- The client confirms an upcoming assessment as they confirm visits. A confirmation is for the time the client saw,
-- so it needs a date; a new time or moving the assessment to "Schedule later" clears it. Existing assessments are
-- unconfirmed.

-- AlterTable
ALTER TABLE "RequestAssessment" ADD COLUMN     "clientConfirmedAt" TIMESTAMP(3);


-- Invariant Prisma cannot express.
ALTER TABLE "RequestAssessment" ADD CONSTRAINT "RequestAssessment_confirmation_check" CHECK ("clientConfirmedAt" IS NULL OR "startAt" IS NOT NULL);
