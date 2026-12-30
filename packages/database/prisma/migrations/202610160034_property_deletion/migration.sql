-- Properties: a property can be deleted only while no request, quote, job or invoice uses it. Open Fieldwork keeps
-- business records, so the API refuses and the database backs it up: the work foreign keys are ON DELETE SET NULL and
-- would otherwise silently unlink the work.
CREATE FUNCTION "fieldwork_property_delete_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ServiceRequest" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Quote" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Job" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Invoice" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "InvoiceJob" WHERE "propertyId" = OLD.id) THEN
    RAISE EXCEPTION 'Property_delete_check: property % is used by a request, quote, job or invoice', OLD.id USING ERRCODE = '23503', CONSTRAINT = 'Property_delete_check';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER "Property_delete_guard" BEFORE DELETE ON "Property" FOR EACH ROW EXECUTE FUNCTION "fieldwork_property_delete_guard"();
