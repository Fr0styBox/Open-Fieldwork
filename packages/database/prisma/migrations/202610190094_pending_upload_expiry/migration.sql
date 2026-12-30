-- The cleanup sweep removes an upload that was never completed. Sealed item images and logos stay append-only. Only a
-- PENDING row (no sealed file, never shown or used) may be deleted; everything else these guards refused is still
-- refused.
CREATE OR REPLACE FUNCTION "fieldwork_item_image_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PENDING' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ItemImage_append_only: item images are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'ItemImage_append_only: an image changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION "fieldwork_company_logo_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PENDING' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'CompanyLogo_append_only: logo history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'CompanyLogo_append_only: a logo changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  RETURN NEW;
END $$;
