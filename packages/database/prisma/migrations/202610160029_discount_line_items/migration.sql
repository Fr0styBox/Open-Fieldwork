-- Discount line items. A line item with a negative unit price reduces the total; for tax it counts as a discount,
-- consuming tax-exempt value first and then taxable value, like the document discount. Line totals keep the sign of
-- their unit price (a tiny negative line may round to zero). Costs, quantities and document subtotals stay
-- non-negative, and the Quote/Job/Invoice money checks from migration001 still bound the document discount by the
-- subtotal.
ALTER TABLE "QuoteLineItem" DROP CONSTRAINT "QuoteLineItem_amounts_check";
ALTER TABLE "QuoteLineItem" ADD CONSTRAINT "QuoteLineItem_amounts_check" CHECK ("quantity" > 0 AND "unitCostCents" >= 0 AND "unitPriceCents" BETWEEN -100000000 AND 100000000 AND (("unitPriceCents" >= 0 AND "totalCents" >= 0) OR ("unitPriceCents" < 0 AND "totalCents" <= 0)));
ALTER TABLE "JobLineItem" DROP CONSTRAINT "JobLineItem_amounts_check";
ALTER TABLE "JobLineItem" ADD CONSTRAINT "JobLineItem_amounts_check" CHECK ("quantity" > 0 AND "unitCostCents" >= 0 AND "unitPriceCents" BETWEEN -100000000 AND 100000000 AND (("unitPriceCents" >= 0 AND "totalCents" >= 0) OR ("unitPriceCents" < 0 AND "totalCents" <= 0)));
ALTER TABLE "InvoiceLineItem" DROP CONSTRAINT "InvoiceLineItem_amounts_check";
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_amounts_check" CHECK ("quantity" > 0 AND "unitCostCents" >= 0 AND "unitPriceCents" BETWEEN -100000000 AND 100000000 AND (("unitPriceCents" >= 0 AND "totalCents" >= 0) OR ("unitPriceCents" < 0 AND "totalCents" <= 0)));
ALTER TABLE "VisitLineItem" DROP CONSTRAINT "VisitLineItem_amounts_check";
ALTER TABLE "VisitLineItem" ADD CONSTRAINT "VisitLineItem_amounts_check" CHECK ("quantity" > 0 AND "unitCostCents" >= 0 AND "unitPriceCents" BETWEEN -100000000 AND 100000000 AND (("unitPriceCents" >= 0 AND "totalCents" >= 0) OR ("unitPriceCents" < 0 AND "totalCents" <= 0)));
-- A discount line always counts: it cannot be an optional item the client leaves out.
ALTER TABLE "QuoteLineItem" ADD CONSTRAINT "QuoteLineItem_discount_line_check" CHECK ("unitPriceCents" >= 0 OR (NOT "optional" AND "selected"));

-- Same deferred guard as migration014, with discount lines: the subtotal is the sum of selected line totals (negative
-- lines included); the tax base is the selected positive taxable value minus whatever the document discount and the
-- discount lines leave after consuming the selected positive tax-exempt value. Without negative lines this equals the
-- migration014 formula, so committed quotes keep validating the same way.
CREATE OR REPLACE FUNCTION "fieldwork_check_quote_totals"(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; agg record; taxable_discount bigint; expected_tax bigint;
BEGIN
  SELECT "subtotalCents", "discountCents", "taxBps", "taxCents", "totalCents" INTO doc FROM "Quote" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("totalCents") FILTER (WHERE selected), 0)::bigint AS included,
         coalesce(sum("totalCents") FILTER (WHERE selected AND "totalCents" > 0 AND NOT taxable), 0)::bigint AS exempt,
         coalesce(sum("totalCents") FILTER (WHERE selected AND "totalCents" > 0 AND taxable), 0)::bigint AS taxed,
         coalesce(-sum("totalCents") FILTER (WHERE selected AND "totalCents" < 0), 0)::bigint AS line_discount
    INTO agg FROM "QuoteLineItem" WHERE "quoteId" = target;
  taxable_discount := greatest(0, doc."discountCents"::bigint + agg.line_discount - agg.exempt);
  expected_tax := ((agg.taxed - taxable_discount) * doc."taxBps" + 5000) / 10000;
  IF agg.included <> doc."subtotalCents" OR expected_tax <> doc."taxCents" THEN
    RAISE EXCEPTION 'Quote_selected_totals_check: quote % amounts do not equal its selected items', target
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_selected_totals_check';
  END IF;
END $$;
