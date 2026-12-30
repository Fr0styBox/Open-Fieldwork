-- Merging moves everything of the secondary client to the primary one. Requests, quotes, jobs, invoices, deposits,
-- payments, notes, files and treatments keep their client by design (guard triggers), and several composite keys tie
-- child rows to their client. A merge is the one sanctioned exception: inside its own transaction the API sets
-- fieldwork.client_merge to '<secondary id>><primary id>', defers the composite keys, and moves rows whose only
-- change is that client. Every other update still meets every guard.

CREATE FUNCTION "fieldwork_client_merge_move"(old_row jsonb, new_row jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('fieldwork.client_merge', true), '') <> ''
    AND current_setting('fieldwork.client_merge', true) = (old_row->>'clientId') || '>' || (new_row->>'clientId')
    AND (old_row - 'clientId') = (new_row - 'clientId')
$$;

-- Each guard below returns early for a sanctioned merge move; its body is otherwise unchanged.
DO $$
DECLARE
  name text;
  definition text;
  guards text[] := ARRAY[
    'fieldwork_attachment_owner_guard', 'fieldwork_attachment_removal_guard', 'fieldwork_chemical_treatment_guard',
    'fieldwork_client_payment_reconcile', 'fieldwork_client_payment_guard', 'fieldwork_deposit_guard', 'fieldwork_deposit_reconcile',
    'fieldwork_progress_invoice_check', 'fieldwork_invoice_source_totals', 'fieldwork_invoice_status_guard', 'fieldwork_invoice_void_guard',
    'invoice_delivery_append_only', 'fieldwork_job_quote_link_guard', 'fieldwork_job_schedule_guard', 'fieldwork_note_guard',
    'fieldwork_tax_use_guard', 'fieldwork_quote_acceptance_guard', 'fieldwork_check_quote_schedule', 'fieldwork_quote_totals',
    'fieldwork_quote_status_guard', 'fieldwork_request_status_guard'];
BEGIN
  FOREACH name IN ARRAY guards LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = name;
    IF definition IS NULL THEN RAISE EXCEPTION 'guard % not found', name; END IF;
    IF definition !~ '\mBEGIN\M' THEN RAISE EXCEPTION 'guard % has no BEGIN', name; END IF;
    definition := regexp_replace(definition, '\mBEGIN\M', E'BEGIN\n  -- A sanctioned client merge moves the row with nothing else changed.\n  IF TG_OP = ''UPDATE'' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;');
    EXECUTE definition;
  END LOOP;
END $$;

-- Composite keys that tie child rows to their parent row's client (invoice, job, property, quote, deposit) can wait for the end
-- of a merge transaction, while parents and children move one table at a time (unchanged otherwise).
ALTER TABLE "InvoiceJob" ALTER CONSTRAINT "InvoiceJob_property_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InvoiceJob" ALTER CONSTRAINT "InvoiceJob_job_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InvoiceJob" ALTER CONSTRAINT "InvoiceJob_invoice_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InvoiceDeliveryItem" ALTER CONSTRAINT "InvoiceDeliveryItem_invoice_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Deposit" ALTER CONSTRAINT "Deposit_quote_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "DepositApplication" ALTER CONSTRAINT "DepositApplication_invoice_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "DepositApplication" ALTER CONSTRAINT "DepositApplication_deposit_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "ChemicalTreatment" ALTER CONSTRAINT "ChemicalTreatment_property_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "ChemicalTreatment" ALTER CONSTRAINT "ChemicalTreatment_job_scope_fkey" DEFERRABLE INITIALLY IMMEDIATE;
