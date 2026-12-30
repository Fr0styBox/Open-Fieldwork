-- A template for the client's confirmation that their request arrived. Corrective for migration 086, which did not
-- allow REQUEST_RECEIVED; the length and line rules are unchanged and existing templates stay as they are.
ALTER TABLE "EmailTemplate" DROP CONSTRAINT "EmailTemplate_content_check";
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_content_check" CHECK (
  "kind" IN ('QUOTE', 'INVOICE', 'RECEIPT', 'QUOTE_APPROVED', 'STATEMENT', 'SIGNED_DOCUMENT', 'BOOKING_CONFIRMED', 'REQUEST_RECEIVED')
  AND char_length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]'
  AND char_length(btrim("body")) BETWEEN 1 AND 5000
);
