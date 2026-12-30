-- AlterTable
ALTER TABLE "QuoteLineItem" ADD COLUMN     "optional" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "selected" BOOLEAN NOT NULL DEFAULT true;


-- SQL-only invariants. Prisma cannot model triggers; never regenerate this schema
-- with db push or migrate dev.
-- A required item is always included; only an optional item can be left out.
ALTER TABLE "QuoteLineItem" ADD CONSTRAINT "QuoteLineItem_optional_selection_check" CHECK ("optional" OR "selected");

-- Items are edited only on draft or changes-requested quotes. While a quote awaits a response the client may only
-- change which optional items are selected; approved, converted and archived quotes keep the scope the client saw.
-- A cascading quote deletion removes its items after the quote row itself and is not blocked here.
CREATE FUNCTION "fieldwork_quote_line_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text; target text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."quoteId" <> OLD."quoteId" THEN
    RAISE EXCEPTION 'Quote items cannot move between quotes' USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = target;
  IF NOT FOUND OR target_status IN ('DRAFT', 'CHANGES_REQUESTED') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND target_status = 'AWAITING_RESPONSE' AND OLD."optional"
     AND (to_jsonb(NEW) - 'selected') = (to_jsonb(OLD) - 'selected') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Items of quote % cannot change while it is %', target, lower(target_status)
    USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
END $$;
CREATE TRIGGER "QuoteLineItem_locked_guard" BEFORE INSERT OR UPDATE OR DELETE ON "QuoteLineItem" FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_line_guard"();

-- A deferred guard permits transactional edits but rejects a committed quote whose amounts differ from its selected
-- items: subtotal is the sum of selected item totals, and tax rounds half up on the selected taxable value after the
-- discount has consumed tax-exempt value first. Quote_money_check (migration001) already bounds the discount and
-- requires total = subtotal - discount + tax. It runs only for written rows, so historical quotes are not re-validated.
CREATE FUNCTION "fieldwork_check_quote_totals"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; agg record; taxable_discount bigint; expected_tax bigint;
BEGIN
  SELECT "subtotalCents", "discountCents", "taxBps", "taxCents", "totalCents" INTO doc FROM "Quote" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("totalCents") FILTER (WHERE selected), 0)::bigint AS included,
         coalesce(sum("totalCents") FILTER (WHERE selected AND NOT taxable), 0)::bigint AS exempt
    INTO agg FROM "QuoteLineItem" WHERE "quoteId" = target;
  taxable_discount := greatest(0, doc."discountCents"::bigint - agg.exempt);
  expected_tax := ((agg.included - agg.exempt - taxable_discount) * doc."taxBps" + 5000) / 10000;
  IF agg.included <> doc."subtotalCents" OR expected_tax <> doc."taxCents" THEN
    RAISE EXCEPTION 'Quote_selected_totals_check: quote % amounts do not equal its selected items', target
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_selected_totals_check';
  END IF;
END $$;
CREATE FUNCTION "fieldwork_quote_totals"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Branches keep each table's NEW/OLD field references apart.
  IF TG_TABLE_NAME = 'Quote' THEN PERFORM "fieldwork_check_quote_totals"(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN PERFORM "fieldwork_check_quote_totals"(OLD."quoteId");
  ELSE PERFORM "fieldwork_check_quote_totals"(NEW."quoteId");
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Quote_selected_totals_guard" AFTER INSERT OR UPDATE OF "subtotalCents", "discountCents", "taxBps", "taxCents", "totalCents" ON "Quote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_totals"();
CREATE CONSTRAINT TRIGGER "QuoteLineItem_selected_totals_guard" AFTER INSERT OR UPDATE OR DELETE ON "QuoteLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_totals"();
