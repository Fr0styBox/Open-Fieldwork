-- Website, a private address, weekly business hours shown in the client portal, the tax registration printed on
-- invoices, and regional date and time formats. Existing companies keep today's behaviour: no website, address shown,
-- no hours, no registration, automatic formats.
ALTER TABLE "Company" ADD COLUMN     "businessHours" JSONB,
ADD COLUMN     "dateFormat" TEXT,
ADD COLUMN     "keepAddressPrivate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "showBusinessHours" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "taxRegistrationName" TEXT,
ADD COLUMN     "taxRegistrationNumber" TEXT,
ADD COLUMN     "timeFormat" TEXT,
ADD COLUMN     "website" TEXT;

-- Business hours: exactly the seven weekdays, each null (closed) or {open, close} as HH:MM with open before close.
CREATE OR REPLACE FUNCTION "fieldwork_business_hours_valid"(hours jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(hours) = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(hours)) = 7
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(hours) AS day WHERE day NOT IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(hours) AS entry(day, value)
      WHERE NOT (
        jsonb_typeof(value) = 'null'
        OR (jsonb_typeof(value) = 'object'
          AND (SELECT count(*) FROM jsonb_object_keys(value)) = 2
          AND value ? 'open' AND value ? 'close'
          AND value->>'open' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND value->>'close' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND value->>'open' < value->>'close')))
$$;

-- SQL-only invariants.
ALTER TABLE "Company" ADD CONSTRAINT "Company_website_check" CHECK (website IS NULL OR (length(website) BETWEEN 8 AND 300 AND website ~* '^https?://[^[:space:]]+$'));
ALTER TABLE "Company" ADD CONSTRAINT "Company_business_hours_check" CHECK (
  ("businessHours" IS NULL OR "fieldwork_business_hours_valid"("businessHours"))
  AND (NOT "showBusinessHours" OR "businessHours" IS NOT NULL));
ALTER TABLE "Company" ADD CONSTRAINT "Company_tax_registration_check" CHECK (
  ("taxRegistrationName" IS NULL) = ("taxRegistrationNumber" IS NULL)
  AND ("taxRegistrationName" IS NULL OR length("taxRegistrationName") BETWEEN 1 AND 40)
  AND ("taxRegistrationNumber" IS NULL OR length("taxRegistrationNumber") BETWEEN 1 AND 60));
ALTER TABLE "Company" ADD CONSTRAINT "Company_regional_format_check" CHECK (
  ("dateFormat" IS NULL OR "dateFormat" IN ('MDY', 'DMY'))
  AND ("timeFormat" IS NULL OR "timeFormat" IN ('12', '24')));
