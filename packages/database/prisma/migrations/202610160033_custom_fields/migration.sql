-- Company-defined fields on clients, properties, quotes, jobs and invoices with typed values, defaults, transferable
-- fields that flow forward, archiving and client-facing choice.

-- CreateTable
CREATE TABLE "CustomField" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "valueType" TEXT NOT NULL,
    "options" JSONB,
    "defaultValue" JSONB,
    "transferable" BOOLEAN NOT NULL DEFAULT false,
    "clientFacing" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomFieldValue" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomFieldValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomField_companyId_target_idx" ON "CustomField"("companyId", "target");

-- CreateIndex
CREATE UNIQUE INDEX "CustomField_companyId_target_name_key" ON "CustomField"("companyId", "target", "name");

-- CreateIndex
CREATE INDEX "CustomFieldValue_companyId_entityType_entityId_idx" ON "CustomFieldValue"("companyId", "entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomFieldValue_fieldId_entityType_entityId_key" ON "CustomFieldValue"("fieldId", "entityType", "entityId");

-- AddForeignKey
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomFieldValue" ADD CONSTRAINT "CustomFieldValue_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomFieldValue" ADD CONSTRAINT "CustomFieldValue_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "CustomField"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_definition_check" CHECK (
  "target" IN ('CLIENT', 'PROPERTY', 'QUOTE', 'JOB', 'INVOICE')
  AND "valueType" IN ('BOOLEAN', 'NUMBER', 'AREA', 'DROPDOWN', 'TEXT')
  AND length(btrim("name")) BETWEEN 1 AND 100 AND "position" >= 0
  -- Drop downs list 1–50 options; other types have none.
  AND (("valueType" = 'DROPDOWN' AND "options" IS NOT NULL AND jsonb_typeof("options") = 'array' AND jsonb_array_length("options") BETWEEN 1 AND 50)
    OR ("valueType" <> 'DROPDOWN' AND "options" IS NULL))
  -- Values flow forward from properties, quotes and jobs only.
  AND (NOT "transferable" OR "target" IN ('PROPERTY', 'QUOTE', 'JOB'))
  -- Archived fields are not client-facing.
  AND ("archivedAt" IS NULL OR NOT "clientFacing"));

-- A value (or a default) matches its field's type: true/false, a number, text, one of the drop-down options, or an area
-- with a non-negative length and width.
CREATE FUNCTION "fieldwork_custom_value_valid"(field_type text, field_options jsonb, value jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(CASE field_type
    WHEN 'BOOLEAN' THEN jsonb_typeof(value) = 'boolean'
    WHEN 'NUMBER' THEN jsonb_typeof(value) = 'number'
    WHEN 'TEXT' THEN jsonb_typeof(value) = 'string' AND length(value #>> '{}') BETWEEN 1 AND 2000
    WHEN 'DROPDOWN' THEN jsonb_typeof(value) = 'string' AND field_options @> jsonb_build_array(value)
    -- Nested CASE keeps jsonb_object_keys and the casts away from non-object values.
    WHEN 'AREA' THEN CASE WHEN jsonb_typeof(value) = 'object' AND jsonb_typeof(value -> 'length') = 'number' AND jsonb_typeof(value -> 'width') = 'number'
      THEN (value ->> 'length')::numeric >= 0 AND (value ->> 'width')::numeric >= 0 AND (SELECT count(*) FROM jsonb_object_keys(value)) = 2 ELSE false END
    ELSE false END, false)
$$;

-- The type, target and transferable choice are fixed once created; a default must be a valid value; only an
-- archived field can be deleted.
CREATE FUNCTION "fieldwork_custom_field_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."archivedAt" IS NULL THEN
      RAISE EXCEPTION 'CustomField_delete_check: archive custom field % before deleting it', OLD.id USING ERRCODE = '23514', CONSTRAINT = 'CustomField_delete_check';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."target" <> OLD."target" OR NEW."valueType" <> OLD."valueType" OR NEW."transferable" <> OLD."transferable" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'CustomField_fixed_check: a custom field keeps its target, type and transferable choice' USING ERRCODE = '23514', CONSTRAINT = 'CustomField_fixed_check';
  END IF;
  IF NEW."defaultValue" IS NOT NULL AND NOT "fieldwork_custom_value_valid"(NEW."valueType", NEW."options", NEW."defaultValue") THEN
    RAISE EXCEPTION 'CustomField_default_check: the default of custom field % does not match its type', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'CustomField_default_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomField_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CustomField" FOR EACH ROW EXECUTE FUNCTION "fieldwork_custom_field_guard"();

-- A value belongs to its field's company, sits on the field's own record type (or, for a transferable field, a later
-- one in the workflow) and matches the field's type.
CREATE FUNCTION "fieldwork_custom_value_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NOT "fieldwork_custom_value_valid"(field."valueType", field."options", NEW."value") THEN
    RAISE EXCEPTION 'CustomFieldValue_type_check: the value does not match the type of field %', NEW."fieldId" USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_type_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CustomFieldValue_guard" BEFORE INSERT OR UPDATE ON "CustomFieldValue" FOR EACH ROW EXECUTE FUNCTION "fieldwork_custom_value_guard"();
