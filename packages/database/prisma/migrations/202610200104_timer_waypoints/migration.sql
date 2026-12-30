-- The device's location is logged each time a timer starts or stops, never for manual entries. This is the web app's
-- version, by permission (docs/features/time-tracking.md "Timer locations"). Off for every company until an
-- administrator turns it on; each person's browser asks before sharing. Background tracking and native capture are
-- not available yet. No stored row changes.

ALTER TABLE "TimeSettings" ADD COLUMN "recordTimerLocation" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "TimeWaypoint" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "entryId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "latitude" DOUBLE PRECISION NOT NULL,
  "longitude" DOUBLE PRECISION NOT NULL,
  "accuracyMeters" DOUBLE PRECISION NOT NULL,
  "capturedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TimeWaypoint_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TimeWaypoint_entryId_kind_key" ON "TimeWaypoint"("entryId", "kind");
CREATE INDEX "TimeWaypoint_companyId_entryId_idx" ON "TimeWaypoint"("companyId", "entryId");
ALTER TABLE "TimeWaypoint" ADD CONSTRAINT "TimeWaypoint_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TimeWaypoint" ADD CONSTRAINT "TimeWaypoint_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "TimeEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A real place, with the accuracy the browser reported (at most 100 km), at a start or a stop (unknown counts as a refusal).
ALTER TABLE "TimeWaypoint" ADD CONSTRAINT "TimeWaypoint_check" CHECK (coalesce(
  "kind" IN ('START','STOP') AND "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180 AND
  "accuracyMeters" > 0 AND "accuracyMeters" <= 100000,
  false));

-- A waypoint belongs to a timer entry of the same company, a stop to a stopped one, and it
-- is kept as recorded: no changes, no deletes.
CREATE FUNCTION "TimeWaypoint_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Timer locations are kept as recorded' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  SELECT "companyId", "source", "endedAt" INTO entry FROM "TimeEntry" WHERE "id" = NEW."entryId";
  IF entry."companyId" IS DISTINCT FROM NEW."companyId" OR entry."source" IS DISTINCT FROM 'TIMER' THEN
    RAISE EXCEPTION 'A timer location belongs to a timer of the same company' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  IF NEW."kind" = 'STOP' AND entry."endedAt" IS NULL THEN
    RAISE EXCEPTION 'A stop location belongs to a stopped timer' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "TimeWaypoint_guard" BEFORE INSERT OR UPDATE OR DELETE ON "TimeWaypoint" FOR EACH ROW EXECUTE FUNCTION "TimeWaypoint_guard"();
