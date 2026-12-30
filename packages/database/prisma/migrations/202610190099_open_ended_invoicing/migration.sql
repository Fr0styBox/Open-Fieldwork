-- A calendar invoicing plan (month end or custom) may have no end date. It then keeps a year of staff reminders ahead
-- (docs/features/invoicing.md "Plans with no end date"). A plan with an end date keeps its five-year limit. Every
-- other rule of the dates check is unchanged, and no stored plan changes.

ALTER TABLE "JobInvoicingPlan" DROP CONSTRAINT "JobInvoicingPlan_dates_check";
ALTER TABLE "JobInvoicingPlan" ADD CONSTRAINT "JobInvoicingPlan_dates_check" CHECK (
  ("startDate" IS NULL OR ("startDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "startDate"::date::text="startDate" AND "startDate" BETWEEN '1900-01-01' AND '2200-12-31')) AND
  ("endDate" IS NULL OR ("endDate" ~ '^\d{4}-\d{2}-\d{2}$' AND "endDate"::date::text="endDate" AND "endDate" BETWEEN '1900-01-01' AND '2200-12-31')) AND
  (mode IN ('MONTH_END','CUSTOM') AND "startDate" IS NOT NULL AND ("endDate" IS NULL OR ("endDate">="startDate" AND "endDate"::date<= ("startDate"::date+INTERVAL '5 years')::date)) OR
   mode='ON_CLOSE' AND "endDate" IS NULL OR mode IN ('NONE','AFTER_VISIT') AND "startDate" IS NULL AND "endDate" IS NULL));
