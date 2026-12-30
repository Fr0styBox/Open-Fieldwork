-- A note keeps the later record kinds it shows on: a client note on its requests, quotes, jobs and invoices; a
-- request note on its quote, job and invoices; a quote note on its job and invoices; a job note on its invoices.
-- Until now a note was linked to every later record or none, so every linked note gets every place and an unlinked
-- note none; "linked" stays as "shown anywhere". Invoices have nothing after them. Deleted notes are hidden and no
-- longer change (Note_deleted_fixed), so they keep no places and keep their old flag.

ALTER TABLE "Note" ADD COLUMN "linkedTo" TEXT[] NOT NULL DEFAULT '{}';

UPDATE "Note" SET "linkedTo" = CASE
    WHEN "clientId" IS NOT NULL THEN ARRAY['REQUEST','QUOTE','JOB','INVOICE']
    WHEN "requestId" IS NOT NULL THEN ARRAY['QUOTE','JOB','INVOICE']
    WHEN "quoteId" IS NOT NULL THEN ARRAY['JOB','INVOICE']
    WHEN "jobId" IS NOT NULL THEN ARRAY['INVOICE']
    ELSE '{}'::TEXT[] END
WHERE "linked" AND "invoiceId" IS NULL AND "deletedAt" IS NULL;

ALTER TABLE "Note" ADD CONSTRAINT "Note_linked_to_check" CHECK (
  array_position("linkedTo", NULL) IS NULL
  AND cardinality("linkedTo") <= 4
  AND (("clientId" IS NOT NULL AND "linkedTo" <@ ARRAY['REQUEST','QUOTE','JOB','INVOICE']::TEXT[])
    OR ("requestId" IS NOT NULL AND "linkedTo" <@ ARRAY['QUOTE','JOB','INVOICE']::TEXT[])
    OR ("quoteId" IS NOT NULL AND "linkedTo" <@ ARRAY['JOB','INVOICE']::TEXT[])
    OR ("jobId" IS NOT NULL AND "linkedTo" <@ ARRAY['INVOICE']::TEXT[])
    OR ("invoiceId" IS NOT NULL AND cardinality("linkedTo") = 0))
  -- "linked" means shown on some later record. Invoice notes keep their old flag (they show nowhere else), and so do
  -- deleted notes (shown nowhere).
  AND ("invoiceId" IS NOT NULL OR "deletedAt" IS NOT NULL OR "linked" = (cardinality("linkedTo") > 0))
);
