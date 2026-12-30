-- Templates for the other client emails, beside the new quote and new invoice emails: payment receipts, quote
-- approval thanks, statements, signed jobs and booking confirmations. Corrective for migration 085, which allowed
-- only QUOTE and INVOICE; the length and line rules are unchanged and existing templates stay as they are.
ALTER TABLE "EmailTemplate" DROP CONSTRAINT "EmailTemplate_content_check";
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_content_check" CHECK (
  "kind" IN ('QUOTE', 'INVOICE', 'RECEIPT', 'QUOTE_APPROVED', 'STATEMENT', 'SIGNED_DOCUMENT', 'BOOKING_CONFIRMED')
  AND char_length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]'
  AND char_length(btrim("body")) BETWEEN 1 AND 5000
);
