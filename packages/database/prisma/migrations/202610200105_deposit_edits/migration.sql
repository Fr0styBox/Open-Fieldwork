-- A recorded deposit's details can be corrected — how it was paid, its reference and the day it was received — while
-- its amount, client and quote never change (an amount is corrected by voiding and recording again). A voided deposit
-- is not edited.
ALTER TABLE "Deposit" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_version_check" CHECK ("version" >= 1);

-- Replaces the guard of migrations 015 and 070 (the client-merge move stays first). Deposits are still never deleted.
CREATE OR REPLACE FUNCTION "fieldwork_deposit_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Deposit' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Deposit_append_only: deposits are voided, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD."voidedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'Deposit_append_only: a voided deposit does not change' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
      END IF;
      -- Either a void (only voidedAt and voidReason) or a correction of the details (method, reference, receivedAt), which
      -- raises the version by one.
      IF NEW."voidedAt" IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'voidedAt' - 'voidReason') <> (to_jsonb(OLD) - 'voidedAt' - 'voidReason') THEN
          RAISE EXCEPTION 'Deposit_append_only: a void changes nothing else' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
        END IF;
      ELSIF (to_jsonb(NEW) - 'method' - 'reference' - 'receivedAt' - 'version') <> (to_jsonb(OLD) - 'method' - 'reference' - 'receivedAt' - 'version')
        OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'Deposit_append_only: only the method, reference and date received of a deposit are corrected' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW."voidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Deposit_append_only: a new deposit cannot be void' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF NEW."version" <> 1 THEN
      RAISE EXCEPTION 'Deposit_append_only: a new deposit starts at version 1' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF NEW."quoteId" IS NOT NULL THEN
      SELECT status::text INTO target_status FROM "Quote" WHERE id = NEW."quoteId";
      IF target_status IS DISTINCT FROM 'APPROVED' AND target_status IS DISTINCT FROM 'CONVERTED' THEN
        RAISE EXCEPTION 'Deposit_quote_check: quote deposits are recorded for approved or converted quotes' USING ERRCODE = '23514', CONSTRAINT = 'Deposit_quote_check';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- DepositApplication (unchanged)
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DepositApplication_append_only: applications are released, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
  END IF;
  SELECT status::text INTO target_status FROM "Invoice" WHERE id = NEW."invoiceId";
  IF TG_OP = 'UPDATE' THEN
    IF OLD."releasedAt" IS NOT NULL OR (to_jsonb(NEW) - 'releasedAt' - 'releaseReason') <> (to_jsonb(OLD) - 'releasedAt' - 'releaseReason') THEN
      RAISE EXCEPTION 'DepositApplication_append_only: an application only changes by being released once' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
    END IF;
    IF target_status IN ('VOID', 'BAD_DEBT') THEN
      RAISE EXCEPTION 'DepositApplication_invoice_check: deposits on a % invoice cannot be released', lower(target_status) USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
    END IF;
    RETURN NEW;
  END IF;
  IF target_status IS NULL OR target_status NOT IN ('DRAFT', 'ISSUED', 'PARTIALLY_PAID') THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: deposits apply only to open invoices' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  IF EXISTS (SELECT 1 FROM "Deposit" WHERE id = NEW."depositId" AND "voidedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: a voided deposit cannot be applied' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  RETURN NEW;
END $$;
