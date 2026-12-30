-- Close collection follow-up. An authorized, audited administrative closure of the collection follow-up on an issued
-- invoice with a balance. It never changes the invoice: its status, balance, payments, receivables and reports stay
-- as they are. While a closure is open, automated collection reminders are suppressed; it can be reopened once (a
-- later closure is a new row), and every closure is kept as history.

CREATE TABLE "InvoiceCollectionClosure" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" TEXT NOT NULL,
    "reopenedAt" TIMESTAMP(3),
    "reopenedById" TEXT,
    "reopenReason" TEXT,
    CONSTRAINT "InvoiceCollectionClosure_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InvoiceCollectionClosure_companyId_invoiceId_idx" ON "InvoiceCollectionClosure"("companyId", "invoiceId");
-- At most one open closure per invoice.
CREATE UNIQUE INDEX "InvoiceCollectionClosure_one_open_key" ON "InvoiceCollectionClosure"("invoiceId") WHERE "reopenedAt" IS NULL;

ALTER TABLE "InvoiceCollectionClosure" ADD CONSTRAINT "InvoiceCollectionClosure_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceCollectionClosure" ADD CONSTRAINT "InvoiceCollectionClosure_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceCollectionClosure" ADD CONSTRAINT "InvoiceCollectionClosure_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceCollectionClosure" ADD CONSTRAINT "InvoiceCollectionClosure_reopenedById_fkey" FOREIGN KEY ("reopenedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Shape (NULL-safe: a missing value never passes by being unknown).
ALTER TABLE "InvoiceCollectionClosure" ADD CONSTRAINT "InvoiceCollectionClosure_record_check" CHECK (
  length(btrim("reason")) BETWEEN 1 AND 500 AND "reason" = btrim("reason")
  AND (("reopenedAt" IS NULL AND "reopenedById" IS NULL AND "reopenReason" IS NULL)
    OR ("reopenedAt" IS NOT NULL AND "reopenedById" IS NOT NULL AND "reopenedAt" >= "closedAt"
      AND ("reopenReason" IS NULL OR (length(btrim("reopenReason")) BETWEEN 1 AND 500 AND "reopenReason" = btrim("reopenReason")))))
);

CREATE FUNCTION fieldwork_collection_closure_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  invoice_status TEXT;
  invoice_company TEXT;
  invoice_balance INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a collection closure is kept as history' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT i."status"::text, i."companyId", i."totalCents" - i."paidCents" INTO invoice_status, invoice_company, invoice_balance FROM "Invoice" i WHERE i."id" = NEW."invoiceId";
    IF invoice_company IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the invoice belongs to another company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
    END IF;
    IF invoice_status NOT IN ('ISSUED', 'PARTIALLY_PAID') OR invoice_balance <= 0 THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_invoice: only an issued or partly paid invoice with a balance has collection follow-up' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_invoice';
    END IF;
    IF NEW."reopenedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a new closure starts open' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."closedById" AND u."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the person who closes it belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: only reopening, once; everything recorded at closing stays.
  IF OLD."reopenedAt" IS NOT NULL OR NEW."reopenedAt" IS NULL
     OR (to_jsonb(NEW) - 'reopenedAt' - 'reopenedById' - 'reopenReason') <> (to_jsonb(OLD) - 'reopenedAt' - 'reopenedById' - 'reopenReason') THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a closure only changes by being reopened once' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."reopenedById" AND u."companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the person who reopens it belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "InvoiceCollectionClosure_guard" BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceCollectionClosure"
  FOR EACH ROW EXECUTE FUNCTION fieldwork_collection_closure_guard();
