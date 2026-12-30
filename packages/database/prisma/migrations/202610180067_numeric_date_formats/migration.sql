-- The date format choices are 01/31/2026, 31/01/2026, 2026-01-31 and Jan 31, 2026. Open Fieldwork keeps its
-- month-first (Jan 31, 2026) and day-first (31 Jan 2026) formats and adds the three numeric ones: MDY_NUMERIC,
-- DMY_NUMERIC and YMD. Stored values are unchanged.

ALTER TABLE "Company" DROP CONSTRAINT "Company_regional_format_check";
ALTER TABLE "Company" ADD CONSTRAINT "Company_regional_format_check" CHECK (
  ("dateFormat" IS NULL OR "dateFormat" IN ('MDY', 'DMY', 'MDY_NUMERIC', 'DMY_NUMERIC', 'YMD'))
  AND ("timeFormat" IS NULL OR "timeFormat" IN ('12', '24')));
