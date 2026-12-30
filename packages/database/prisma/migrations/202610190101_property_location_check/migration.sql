-- Tightens the check added by migration 100: there, a missing value could make the check unknown rather than false,
-- and a CHECK accepts unknown. So a MANUAL or GEOCODED source without coordinates, or a located time without a
-- source, could be stored. Here every part is spelled out (sources and coordinates must be present) and the whole
-- check counts unknown as a refusal. The rule is otherwise the same. No stored row changes; a row that 100 let
-- through would make this migration fail rather than be altered silently.

ALTER TABLE "Property" DROP CONSTRAINT "Property_location_check";
ALTER TABLE "Property" ADD CONSTRAINT "Property_location_check" CHECK (coalesce(
  ("locationSource" IS NULL AND "latitude" IS NULL AND "longitude" IS NULL AND "locatedAt" IS NULL AND "locationPlaceId" IS NULL) OR
  ("locationSource" IS NOT NULL AND "locationSource" = 'NOT_FOUND' AND "latitude" IS NULL AND "longitude" IS NULL AND "locatedAt" IS NOT NULL AND "locationPlaceId" IS NULL) OR
  ("locationSource" IS NOT NULL AND "locationSource" IN ('MANUAL','GEOCODED') AND "latitude" IS NOT NULL AND "longitude" IS NOT NULL AND
   "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180 AND "locatedAt" IS NOT NULL AND
   ("locationPlaceId" IS NULL OR ("locationSource" = 'GEOCODED' AND length("locationPlaceId") BETWEEN 1 AND 512))),
  false));
