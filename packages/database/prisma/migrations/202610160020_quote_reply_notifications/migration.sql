-- The team member who receives quote replies, and the client's latest change request on a quote.
ALTER TABLE "Company" ADD COLUMN "quoteReplyUserId" TEXT;
ALTER TABLE "Quote" ADD COLUMN "changeRequest" TEXT,
ADD COLUMN "changesRequestedAt" TIMESTAMP(3);

-- SQL-only invariants: the reply recipient is a user of the same company; a change request has its time and a bounded
-- message.
ALTER TABLE "Company" ADD CONSTRAINT "Company_quote_reply_user_fkey" FOREIGN KEY (id, "quoteReplyUserId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_change_request_check" CHECK (
  ("changeRequest" IS NULL) = ("changesRequestedAt" IS NULL)
  AND ("changeRequest" IS NULL OR length("changeRequest") BETWEEN 1 AND 2000));
