-- Payment terms. A company has a default term for residential clients (Due upon receipt) and one for commercial
-- clients (Net 30; commercial means the company name is the client's primary name, migration 075); a client can have
-- its own term. Terms are the built-in ones (Due upon receipt, Net 7/15/30/45/60, End of the month, End of next
-- month) or the company's own named terms with a number of days. When an invoice is sent without a due date, its due
-- date follows the client's term and the invoice keeps the term's name. A term key is a built-in key or
-- "custom:<PaymentTerm id>".
ALTER TABLE "InvoicingSettings"
  ADD COLUMN "residentialTermKey" TEXT NOT NULL DEFAULT 'DUE_ON_RECEIPT',
  ADD COLUMN "commercialTermKey" TEXT NOT NULL DEFAULT 'NET_30';
ALTER TABLE "InvoicingSettings" ADD CONSTRAINT "InvoicingSettings_term_keys_check" CHECK (
  "residentialTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'
  AND "commercialTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'
);

CREATE TABLE "PaymentTerm" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "days" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentTerm_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentTerm_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentTerm_record_check" CHECK ("name" = btrim("name") AND length("name") BETWEEN 1 AND 60 AND "days" BETWEEN 0 AND 365)
);
-- One name per company, ignoring case (a built-in name is refused by the API).
CREATE UNIQUE INDEX "PaymentTerm_companyId_name_key" ON "PaymentTerm" ("companyId", lower("name"));

ALTER TABLE "Client" ADD COLUMN "paymentTermKey" TEXT;
ALTER TABLE "Client" ADD CONSTRAINT "Client_payment_term_check" CHECK (
  "paymentTermKey" IS NULL OR "paymentTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'
);

ALTER TABLE "Invoice" ADD COLUMN "paymentTermName" TEXT;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_payment_term_check" CHECK (
  "paymentTermName" IS NULL OR ("paymentTermName" = btrim("paymentTermName") AND length("paymentTermName") BETWEEN 1 AND 60)
);
