-- A company's template for the new quote and new invoice emails: a subject and a message with variables, edited by
-- administrators. Without a row the built-in default applies. Each send can still change its own message (kept with
-- the email, not here).
CREATE TABLE "EmailTemplate" (
  "companyId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "updatedById" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("companyId", "kind"),
  CONSTRAINT "EmailTemplate_company_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "EmailTemplate_editor_scope_fkey" FOREIGN KEY ("companyId", "updatedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- The two message types of this slice; a subject on one line of 1–200 characters and a message of 1–5000.
  CONSTRAINT "EmailTemplate_content_check" CHECK (
    "kind" IN ('QUOTE', 'INVOICE')
    AND char_length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]'
    AND char_length(btrim("body")) BETWEEN 1 AND 5000
  )
);
