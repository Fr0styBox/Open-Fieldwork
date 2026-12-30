-- Online invoice payments (migration 102): the business may let a client pay part of an invoice online, per invoice,
-- off by default and never on progress invoices. No stored row changes: every invoice keeps whole-balance online
-- payments.
ALTER TABLE "Invoice" ADD COLUMN "allowPartialOnline" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_partial_online_check" CHECK (coalesce(NOT "allowPartialOnline" OR "pricingMode"::text <> 'PROGRESS', false));
