-- Online request forms of sections and typed questions, published at their own link, and the answers, consent and
-- submission key kept with each submitted request.

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "answers" JSONB,
ADD COLUMN     "consentGiven" BOOLEAN,
ADD COLUMN     "formId" TEXT,
ADD COLUMN     "submissionKey" TEXT;

-- CreateTable
CREATE TABLE "RequestForm" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "sections" JSONB NOT NULL,
    "pages" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "confirmationTitle" TEXT,
    "confirmationMessage" TEXT,
    "confirmationUrl" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RequestForm_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RequestForm_slug_key" ON "RequestForm"("slug");

-- CreateIndex
CREATE INDEX "RequestForm_companyId_idx" ON "RequestForm"("companyId");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestForm" ADD CONSTRAINT "RequestForm_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
CREATE UNIQUE INDEX "RequestForm_company_id_key" ON "RequestForm"("companyId", id);
-- One default form at a time.
CREATE UNIQUE INDEX "RequestForm_one_default_key" ON "RequestForm"("companyId") WHERE "isDefault";
-- A trimmed title, an unguessable link of lowercase letters and digits, at most ten sections, and an https confirmation link.
ALTER TABLE "RequestForm" ADD CONSTRAINT "RequestForm_content_check" CHECK (
  length("title") BETWEEN 1 AND 120 AND "title" = btrim("title") AND "slug" ~ '^[a-z0-9]{10,32}$'
  AND coalesce(length("description"), 1) BETWEEN 1 AND 1000
  AND jsonb_typeof("sections") = 'array' AND jsonb_array_length("sections") <= 10
  AND coalesce(length("confirmationTitle"), 1) BETWEEN 1 AND 120 AND coalesce(length("confirmationMessage"), 1) BETWEEN 1 AND 1000
  AND ("confirmationUrl" IS NULL OR (length("confirmationUrl") <= 500 AND "confirmationUrl" ~ '^https://')));
ALTER TABLE "RequestForm" ADD CONSTRAINT "RequestForm_author_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
-- A request's form is of its company; deleting the form clears only the link, and the answers stay.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE SET NULL ("formId");
-- Answers are a list kept with the consent choice; a submission key (a UUID) only comes with answers, once per form.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_form_answers_check" CHECK (
  ("answers" IS NULL OR jsonb_typeof("answers") = 'array') AND (("answers" IS NULL) = ("consentGiven" IS NULL))
  AND ("submissionKey" IS NULL OR ("answers" IS NOT NULL AND "submissionKey" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));
CREATE UNIQUE INDEX "ServiceRequest_form_submission_key" ON "ServiceRequest"("formId", "submissionKey") WHERE "submissionKey" IS NOT NULL;
