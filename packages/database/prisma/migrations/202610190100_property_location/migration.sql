-- Property locations (Google Maps Platform): where each property is (docs/features/maps.md). MANUAL pins are placed
-- by staff and kept; GEOCODED coordinates and NOT_FOUND lookups come from the maps provider and the API deletes them
-- after 30 days (the provider's caching terms). No stored row changes: every existing property starts with no
-- location.

ALTER TABLE "Property"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "locationSource" TEXT,
  ADD COLUMN "locatedAt" TIMESTAMP(3),
  ADD COLUMN "locationPlaceId" TEXT;

-- No location; a lookup that found nothing; or a pin with real coordinates, placed by hand or found by the provider (only
-- the provider's has a place id).
ALTER TABLE "Property" ADD CONSTRAINT "Property_location_check" CHECK (
  ("locationSource" IS NULL AND "latitude" IS NULL AND "longitude" IS NULL AND "locatedAt" IS NULL AND "locationPlaceId" IS NULL) OR
  ("locationSource" = 'NOT_FOUND' AND "latitude" IS NULL AND "longitude" IS NULL AND "locatedAt" IS NOT NULL AND "locationPlaceId" IS NULL) OR
  ("locationSource" IN ('MANUAL','GEOCODED') AND "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180 AND "locatedAt" IS NOT NULL AND
   ("locationPlaceId" IS NULL OR ("locationSource" = 'GEOCODED' AND length("locationPlaceId") BETWEEN 1 AND 512)))
);

-- A pin belongs to its address: changing the address, city or postal code clears it, on every path.
CREATE FUNCTION "Property_location_reset"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."address", NEW."city", NEW."postalCode") IS DISTINCT FROM (OLD."address", OLD."city", OLD."postalCode") THEN
    NEW."latitude" := NULL; NEW."longitude" := NULL; NEW."locationSource" := NULL; NEW."locatedAt" := NULL; NEW."locationPlaceId" := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Property_location_reset" BEFORE UPDATE OF "address", "city", "postalCode" ON "Property"
  FOR EACH ROW EXECUTE FUNCTION "Property_location_reset"();

CREATE INDEX "Property_locationSource_locatedAt_idx" ON "Property"("locationSource", "locatedAt");
