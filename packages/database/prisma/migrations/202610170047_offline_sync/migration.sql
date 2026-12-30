-- Create notes while offline: notes, job files and checklist images or signatures made without a connection wait on
-- the device and sync later. Each keeps the idempotency key the device gave it, so a retried sync (the first attempt
-- may have reached the server before the connection dropped) returns the first record instead of adding another.

-- AlterTable
ALTER TABLE "Note" ADD COLUMN     "fingerprint" TEXT,
ADD COLUMN     "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "fingerprint" TEXT,
ADD COLUMN     "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "ChecklistAsset" ADD COLUMN     "fingerprint" TEXT,
ADD COLUMN     "idempotencyKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Note_companyId_idempotencyKey_key" ON "Note"("companyId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_companyId_idempotencyKey_key" ON "Attachment"("companyId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistAsset_companyId_idempotencyKey_key" ON "ChecklistAsset"("companyId", "idempotencyKey");


-- Invariants Prisma cannot express: a key always comes with the fingerprint of the change it was used for, and
-- keys have the length the API accepts.
ALTER TABLE "Note" ADD CONSTRAINT "Note_idempotency_check" CHECK (("idempotencyKey" IS NULL) = ("fingerprint" IS NULL) AND coalesce(length("idempotencyKey") BETWEEN 8 AND 150, true));
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_idempotency_check" CHECK (("idempotencyKey" IS NULL) = ("fingerprint" IS NULL) AND coalesce(length("idempotencyKey") BETWEEN 8 AND 150, true));
ALTER TABLE "ChecklistAsset" ADD CONSTRAINT "ChecklistAsset_idempotency_check" CHECK (("idempotencyKey" IS NULL) = ("fingerprint" IS NULL) AND coalesce(length("idempotencyKey") BETWEEN 8 AND 150, true));
