-- team-member fields. A team field is never transferable (already: only property, quote and job fields are) and never
-- client-facing; its values sit on users of the same company (entityType 'TEAM', entityId the user's id).
ALTER TABLE "CustomField" DROP CONSTRAINT "CustomField_definition_check";
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_definition_check" CHECK (
  "target" IN ('CLIENT', 'PROPERTY', 'QUOTE', 'JOB', 'INVOICE', 'TEAM')
  AND "valueType" IN ('BOOLEAN', 'NUMBER', 'AREA', 'DROPDOWN', 'TEXT')
  AND length(btrim("name")) BETWEEN 1 AND 100 AND "position" >= 0
  -- Drop downs list 1–50 options; other types have none.
  AND (("valueType" = 'DROPDOWN' AND "options" IS NOT NULL AND jsonb_typeof("options") = 'array' AND jsonb_array_length("options") BETWEEN 1 AND 50)
    OR ("valueType" <> 'DROPDOWN' AND "options" IS NULL))
  -- Values flow forward from properties, quotes and jobs only.
  AND (NOT "transferable" OR "target" IN ('PROPERTY', 'QUOTE', 'JOB'))
  -- Archived fields are not client-facing, and team fields never are.
  AND ("archivedAt" IS NULL OR NOT "clientFacing")
  AND ("target" <> 'TEAM' OR NOT "clientFacing"));

-- The value guard of migration 033, plus: a team value sits on a user of the field's company.
CREATE OR REPLACE FUNCTION "fieldwork_custom_value_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE field record;
BEGIN
  SELECT "companyId", "target", "valueType", "options", "transferable" INTO field FROM "CustomField" WHERE id = NEW."fieldId";
  IF field."companyId" <> NEW."companyId" THEN
    RAISE EXCEPTION 'CustomFieldValue_scope_check: value and field belong to different companies' USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_scope_check';
  END IF;
  IF NOT (NEW."entityType" = field."target" OR (field."transferable" AND (
      (field."target" = 'PROPERTY' AND NEW."entityType" IN ('QUOTE', 'JOB', 'INVOICE'))
      OR (field."target" = 'QUOTE' AND NEW."entityType" IN ('JOB', 'INVOICE'))
      OR (field."target" = 'JOB' AND NEW."entityType" = 'INVOICE')))) THEN
    RAISE EXCEPTION 'CustomFieldValue_target_check: field % does not apply to %', NEW."fieldId", lower(NEW."entityType") USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_target_check';
  END IF;
  IF NEW."entityType" = 'TEAM' AND NOT EXISTS (SELECT 1 FROM "User" WHERE id = NEW."entityId" AND "companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'CustomFieldValue_team_check: team field values belong to a team member of the same company' USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_team_check';
  END IF;
  IF NOT "fieldwork_custom_value_valid"(field."valueType", field."options", NEW."value") THEN
    RAISE EXCEPTION 'CustomFieldValue_type_check: the value does not match the type of field %', NEW."fieldId" USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_type_check';
  END IF;
  RETURN NEW;
END $$;
