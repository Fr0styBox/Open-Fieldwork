-- Unscheduled visits can be sorted by date, client name, value or a custom manual order: the company's manual order
-- of unscheduled visits, shared by everyone who sees the schedule's unscheduled drawer.

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "queuePosition" INTEGER;


-- Invariants Prisma cannot express. Only an unscheduled visit that is still to be done has a place in the order,
-- and places are small whole numbers (placing any other visit is refused). A visit leaves the order when it gets a date or
-- stops being scheduled work, whichever path changes it (visit edits, bulk moves, recurrence, completion or cancellation).
CREATE FUNCTION "fieldwork_visit_queue_leave"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."startAt" IS NOT NULL OR NEW."status" <> 'SCHEDULED' THEN
    NEW."queuePosition" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Visit_queue_leave" BEFORE UPDATE OF "startAt", "status" ON "Visit" FOR EACH ROW EXECUTE FUNCTION "fieldwork_visit_queue_leave"();
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_queue_position_check" CHECK ("queuePosition" IS NULL OR ("startAt" IS NULL AND "status" = 'SCHEDULED' AND "queuePosition" BETWEEN 0 AND 9999));
