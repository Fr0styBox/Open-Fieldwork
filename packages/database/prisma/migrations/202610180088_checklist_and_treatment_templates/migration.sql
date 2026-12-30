-- "checklist" and "chemical treatment record", email only, manual): templates for the checklist email and the
-- chemical treatment record email. Corrective for migration 087, which did not allow CHECKLIST or CHEMICAL_TREATMENT;
-- the length and line rules are unchanged and existing templates stay.
ALTER TABLE "EmailTemplate" DROP CONSTRAINT "EmailTemplate_content_check";
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_content_check" CHECK (
  "kind" IN ('QUOTE', 'INVOICE', 'RECEIPT', 'QUOTE_APPROVED', 'STATEMENT', 'SIGNED_DOCUMENT', 'BOOKING_CONFIRMED', 'REQUEST_RECEIVED', 'CHECKLIST', 'CHEMICAL_TREATMENT')
  AND char_length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]'
  AND char_length(btrim("body")) BETWEEN 1 AND 5000
);
