-- A salesperson on requests, a lost outcome on requests and quotes, and internal follow-up tasks on request and quote
-- opportunities.

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "lostAt" TIMESTAMP(3),
ADD COLUMN     "lostById" TEXT,
ADD COLUMN     "lostReason" TEXT,
ADD COLUMN     "salespersonId" TEXT;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "lostAt" TIMESTAMP(3),
ADD COLUMN     "lostById" TEXT,
ADD COLUMN     "lostReason" TEXT;

-- CreateTable
CREATE TABLE "OpportunityTask" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "requestId" TEXT,
    "quoteId" TEXT,
    "title" TEXT NOT NULL,
    "instructions" TEXT,
    "ownerId" TEXT,
    "dueOn" TEXT,
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpportunityTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OpportunityTask_companyId_requestId_idx" ON "OpportunityTask"("companyId", "requestId");

-- CreateIndex
CREATE INDEX "OpportunityTask_companyId_quoteId_idx" ON "OpportunityTask"("companyId", "quoteId");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
CREATE UNIQUE INDEX "ServiceRequest_company_id_key" ON "ServiceRequest"("companyId", id);
-- The request salesperson is a team member of the request's company.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
-- Lost is an archived outcome: when and by whom together, an optional reason of 1–200 characters, by a team member of the company.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_lost_check" CHECK (
  ("lostAt" IS NULL) = ("lostById" IS NULL) AND ("lostReason" IS NULL OR "lostAt" IS NOT NULL)
  AND ("lostAt" IS NULL OR status = 'ARCHIVED') AND coalesce(length("lostReason"), 1) BETWEEN 1 AND 200);
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_lost_by_scope_fkey" FOREIGN KEY ("companyId", "lostById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_lost_check" CHECK (
  ("lostAt" IS NULL) = ("lostById" IS NULL) AND ("lostReason" IS NULL OR "lostAt" IS NOT NULL)
  AND ("lostAt" IS NULL OR status = 'ARCHIVED') AND coalesce(length("lostReason"), 1) BETWEEN 1 AND 200);
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_lost_by_scope_fkey" FOREIGN KEY ("companyId", "lostById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
-- A task belongs to exactly one request or quote of its company, with a trimmed title of 1–120 characters, instructions of
-- at most 2000, a company-local due date, and a completion that names who completed it.
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_content_check" CHECK (
  ("requestId" IS NULL) <> ("quoteId" IS NULL)
  AND length("title") BETWEEN 1 AND 120 AND "title" = btrim("title")
  AND coalesce(length("instructions"), 1) BETWEEN 1 AND 2000
  AND ("dueOn" IS NULL OR "dueOn" ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$')
  AND ("completedAt" IS NULL) = ("completedById" IS NULL));
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_request_scope_fkey" FOREIGN KEY ("companyId", "requestId") REFERENCES "ServiceRequest"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_owner_scope_fkey" FOREIGN KEY ("companyId", "ownerId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "OpportunityTask" ADD CONSTRAINT "OpportunityTask_completer_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
