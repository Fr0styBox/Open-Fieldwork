-- Part 2: a payment schedule on the quote. It is part of the accepted terms (frozen while an acceptance stands), its
-- first installment can be the required deposit, and converting the quote copies it to the job.

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "scheduleDeposit" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "QuoteInstallment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuoteInstallment_companyId_quoteId_idx" ON "QuoteInstallment"("companyId", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "QuoteInstallment_quoteId_position_key" ON "QuoteInstallment"("quoteId", "position");

-- AddForeignKey
ALTER TABLE "QuoteInstallment" ADD CONSTRAINT "QuoteInstallment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteInstallment" ADD CONSTRAINT "QuoteInstallment_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
-- An installment: 1–20 in a schedule, a description, and a percentage (basis points) or a fixed amount (cents).
ALTER TABLE "QuoteInstallment" ADD CONSTRAINT "QuoteInstallment_definition_check" CHECK (
  "position" BETWEEN 1 AND 20 AND length(btrim("description")) BETWEEN 1 AND 200
  AND (("kind" = 'PERCENT' AND "value" BETWEEN 1 AND 9999) OR ("kind" = 'FIXED' AND "value" BETWEEN 1 AND 2000000000)));
-- An installment belongs to a quote of its own company.
ALTER TABLE "QuoteInstallment" ADD CONSTRAINT "QuoteInstallment_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", "id") ON DELETE CASCADE;

-- Like its items, a quote's schedule changes only while it is a draft, has changes requested, or is approved without a
-- standing acceptance (staff superseded it to revise the terms).
CREATE FUNCTION "fieldwork_quote_installment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text; target text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."quoteId" <> OLD."quoteId" THEN
    RAISE EXCEPTION 'QuoteInstallment_locked_check: installments cannot move between quotes' USING ERRCODE = '55000', CONSTRAINT = 'QuoteInstallment_locked_check';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = target;
  IF NOT FOUND OR target_status IN ('DRAFT', 'CHANGES_REQUESTED')
     OR (target_status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = target AND "supersededAt" IS NULL)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'QuoteInstallment_locked_check: the payment schedule of quote % cannot change while it is %', target, lower(target_status)
    USING ERRCODE = '55000', CONSTRAINT = 'QuoteInstallment_locked_check';
END $$;
CREATE TRIGGER "QuoteInstallment_locked_guard" BEFORE INSERT OR UPDATE OR DELETE ON "QuoteInstallment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_installment_guard"();

-- At commit: a schedule has 2–20 installments numbered 1..n of one kind, percentages add up to exactly 100%, and a
-- quote whose first installment is the required deposit requires exactly that deposit. (A fixed schedule's last
-- installment bills the rest of the quote total, which follows the client's optional-item choices.)
CREATE FUNCTION "fieldwork_check_quote_schedule"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text; q record; s record; first record;
BEGIN
  IF TG_TABLE_NAME = 'Quote' THEN target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN target := OLD."quoteId";
  ELSE target := NEW."quoteId";
  END IF;
  SELECT id, "scheduleDeposit", "depositKind", "depositValue" INTO q FROM "Quote" WHERE id = target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*) AS n, count(DISTINCT kind) AS kinds, coalesce(max(position), 0) AS last, min(kind) AS kind, coalesce(sum(value), 0) AS total
    INTO s FROM "QuoteInstallment" WHERE "quoteId" = target;
  IF s.n = 1 OR s.n > 20 OR s.kinds > 1 OR s.last <> s.n OR (s.kind = 'PERCENT' AND s.total <> 10000) THEN
    RAISE EXCEPTION 'Quote_schedule_check: the payment schedule of quote % needs 2 to 20 installments numbered in order, of one kind, with percentages adding up to 100%%', target
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_schedule_check';
  END IF;
  IF q."scheduleDeposit" THEN
    SELECT kind, value INTO first FROM "QuoteInstallment" WHERE "quoteId" = target AND position = 1;
    IF NOT FOUND OR q."depositKind" <> first.kind OR q."depositValue" <> first.value THEN
      RAISE EXCEPTION 'Quote_schedule_deposit_check: the required deposit of quote % is its first installment', target
        USING ERRCODE = '23514', CONSTRAINT = 'Quote_schedule_deposit_check';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "QuoteInstallment_schedule_check" AFTER INSERT OR UPDATE OR DELETE ON "QuoteInstallment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_check_quote_schedule"();
CREATE CONSTRAINT TRIGGER "Quote_schedule_deposit_guard" AFTER INSERT OR UPDATE OF "scheduleDeposit", "depositKind", "depositValue" ON "Quote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_check_quote_schedule"();

-- Whether the first installment is the deposit is an accepted term too (the schedule rows are frozen by their guard).
CREATE OR REPLACE FUNCTION "fieldwork_quote_acceptance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE standing boolean;
BEGIN
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."discountBps", NEW."taxBps", NEW."taxName", NEW."taxComponents", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW."scheduleDeposit", NEW.description, NEW."clientId", NEW."clientMessage", NEW.disclaimer)
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."discountBps", OLD."taxBps", OLD."taxName", OLD."taxComponents", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD."scheduleDeposit", OLD.description, OLD."clientId", OLD."clientMessage", OLD.disclaimer) THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;
