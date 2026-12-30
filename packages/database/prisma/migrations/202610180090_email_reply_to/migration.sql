-- For requests, quotes, jobs and invoices, replies to client emails go to the person who sent the email (the default,
-- no row), the company email, or a chosen team member, who also gets that type's notices. Existing "Quote replies go
-- to" choices (Company.quoteReplyUserId, migration 020, which also routed new request notices) are carried over to
-- Quotes and Requests.
CREATE TABLE "EmailReplyTo" (
  "companyId" TEXT NOT NULL,
  "itemType" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "userId" TEXT,
  "updatedById" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailReplyTo_pkey" PRIMARY KEY ("companyId", "itemType"),
  CONSTRAINT "EmailReplyTo_shape_check" CHECK (
    "itemType" IN ('REQUESTS', 'QUOTES', 'JOBS', 'INVOICES')
    AND "target" IN ('COMPANY', 'USER')
    AND ("target" = 'USER') = ("userId" IS NOT NULL)
  )
);
ALTER TABLE "EmailReplyTo" ADD CONSTRAINT "EmailReplyTo_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmailReplyTo" ADD CONSTRAINT "EmailReplyTo_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "EmailReplyTo" ADD CONSTRAINT "EmailReplyTo_updater_scope_fkey" FOREIGN KEY ("companyId", "updatedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;

INSERT INTO "EmailReplyTo" ("companyId", "itemType", "target", "userId")
SELECT c."id", kind.item, 'USER', c."quoteReplyUserId"
FROM "Company" c CROSS JOIN (VALUES ('QUOTES'), ('REQUESTS')) AS kind(item)
WHERE c."quoteReplyUserId" IS NOT NULL;
