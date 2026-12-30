-- A client's signature collected on a job, kept with a snapshot of the job as it was signed, so the signed PDF never
-- changes when the job does.

-- CreateTable
CREATE TABLE "JobSignature" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "signerName" TEXT NOT NULL,
    "image" BYTEA NOT NULL,
    "imageType" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT NOT NULL,

    CONSTRAINT "JobSignature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobSignature_companyId_jobId_idx" ON "JobSignature"("companyId", "jobId");

-- AddForeignKey
ALTER TABLE "JobSignature" ADD CONSTRAINT "JobSignature_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
-- A signer name (1–120 characters, trimmed), a PNG of at most 1 MiB, and the job snapshot as an object.
ALTER TABLE "JobSignature" ADD CONSTRAINT "JobSignature_content_check" CHECK (
  length(btrim("signerName")) BETWEEN 1 AND 120 AND "signerName" = btrim("signerName")
  AND "imageType" = 'image/png' AND octet_length("image") BETWEEN 67 AND 1048576
  AND substring("image" from 1 for 8) = '\x89504e470d0a1a0a'::bytea
  AND jsonb_typeof("snapshot") = 'object');
-- The signature belongs to a job, and was recorded by a team member, of its own company.
ALTER TABLE "JobSignature" ADD CONSTRAINT "JobSignature_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "JobSignature" ADD CONSTRAINT "JobSignature_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
-- What the client signed is never edited or removed.
CREATE FUNCTION "fieldwork_job_signature_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'JobSignature_append_only_check: job signature % cannot be changed or removed', OLD.id
    USING ERRCODE = '55000', CONSTRAINT = 'JobSignature_append_only_check';
END $$;
CREATE TRIGGER "JobSignature_append_only_guard" BEFORE UPDATE OR DELETE ON "JobSignature" FOR EACH ROW EXECUTE FUNCTION "fieldwork_job_signature_guard"();
