-- A client's primary contact can have a title, a first and last name and a company name; a flag marks a commercial
-- client and shows the company name instead. "name" stays the display name every list, document and email uses: when
-- any part is given it must be the name the parts make (the company name when it is primary, otherwise the first and
-- last name, otherwise the company name). Clients with only a name (created before, or imported with one name column)
-- keep it.
ALTER TABLE "Client"
  ADD COLUMN "title" TEXT,
  ADD COLUMN "firstName" TEXT,
  ADD COLUMN "lastName" TEXT,
  ADD COLUMN "companyName" TEXT,
  ADD COLUMN "companyNamePrimary" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Client" ADD CONSTRAINT "Client_name_parts_check" CHECK (
  ("title" IS NULL OR "title" IN ('MR', 'MS', 'MRS', 'MISS', 'DR'))
  AND ("firstName" IS NULL OR ("firstName" = btrim("firstName") AND length("firstName") BETWEEN 1 AND 200))
  AND ("lastName" IS NULL OR ("lastName" = btrim("lastName") AND length("lastName") BETWEEN 1 AND 200))
  AND ("companyName" IS NULL OR ("companyName" = btrim("companyName") AND length("companyName") BETWEEN 1 AND 200))
  AND (NOT "companyNamePrimary" OR "companyName" IS NOT NULL)
  AND ("title" IS NULL OR "firstName" IS NOT NULL OR "lastName" IS NOT NULL)
  AND (
    ("firstName" IS NULL AND "lastName" IS NULL AND "companyName" IS NULL)
    OR "name" = CASE WHEN "companyNamePrimary" THEN "companyName" ELSE COALESCE(NULLIF(concat_ws(' ', "firstName", "lastName"), ''), "companyName") END
  )
);
