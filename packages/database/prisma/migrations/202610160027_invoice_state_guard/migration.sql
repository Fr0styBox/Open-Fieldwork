-- Invoice states agree with their amounts and move only along the matrix the API implements. SQL-only invariants; the
-- Prisma schema is unchanged. Statuses are compared as text, as in migration012. Draft (deposits may already be
-- applied) -> Awaiting payment, Partially paid or Paid when sent; Void Awaiting payment -> Partially paid | Paid |
-- Bad debt | Void Partially paid -> Paid | Awaiting payment (deposit removed) | Bad debt | Void (only deposits, which
-- voiding releases) Paid -> Partially paid | Awaiting payment (deposit removed) | Void (only deposits) Bad debt ->
-- Awaiting payment | Partially paid (reopened) Void is final (migration013), and nothing returns to Draft.

-- Each status matches the paid amount and the sent timestamp: a draft is unsent; an issued invoice has a balance and
-- nothing paid; partially paid is strictly between; paid is settled in full (a zero total is paid when sent); a bad
-- debt keeps a balance; a void invoice holds nothing.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_status_amount_check" CHECK (
  CASE status::text
    WHEN 'DRAFT' THEN "issuedAt" IS NULL
    WHEN 'ISSUED' THEN "issuedAt" IS NOT NULL AND "paidCents" = 0 AND "totalCents" > 0
    WHEN 'PARTIALLY_PAID' THEN "issuedAt" IS NOT NULL AND "paidCents" > 0 AND "paidCents" < "totalCents"
    WHEN 'PAID' THEN "issuedAt" IS NOT NULL AND "paidCents" = "totalCents"
    WHEN 'BAD_DEBT' THEN "issuedAt" IS NOT NULL AND "paidCents" < "totalCents"
    WHEN 'VOID' THEN "paidCents" = 0
    ELSE false
  END);

CREATE OR REPLACE FUNCTION "fieldwork_invoice_status_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Invoice_status_transition_check: a new invoice starts as a draft, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'Invoice_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('DRAFT', 'ISSUED'), ('DRAFT', 'PARTIALLY_PAID'), ('DRAFT', 'PAID'), ('DRAFT', 'VOID'),
    ('ISSUED', 'PARTIALLY_PAID'), ('ISSUED', 'PAID'), ('ISSUED', 'BAD_DEBT'), ('ISSUED', 'VOID'),
    ('PARTIALLY_PAID', 'PAID'), ('PARTIALLY_PAID', 'ISSUED'), ('PARTIALLY_PAID', 'BAD_DEBT'), ('PARTIALLY_PAID', 'VOID'),
    ('PAID', 'PARTIALLY_PAID'), ('PAID', 'ISSUED'), ('PAID', 'VOID'),
    ('BAD_DEBT', 'ISSUED'), ('BAD_DEBT', 'PARTIALLY_PAID')
  ) THEN
    RAISE EXCEPTION 'Invoice_status_transition_check: invoice % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'Invoice_status_transition_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Invoice_status_transition_guard" BEFORE INSERT OR UPDATE OF status ON "Invoice"
  FOR EACH ROW EXECUTE FUNCTION "fieldwork_invoice_status_guard"();
