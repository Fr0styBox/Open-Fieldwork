-- A feed of account activity behind the bell. The feed itself is read from the audit log; each person keeps the
-- notification types they hide and when they last opened the feed, so newer entries mark the bell. No hidden types
-- and never opened are the defaults.
ALTER TABLE "User"
  ADD COLUMN "activityFeedHidden" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "activityFeedSeenAt" TIMESTAMP(3);

-- Only the feed's own types, each at most once.
CREATE FUNCTION "fieldwork_activity_feed_hidden_valid"(hidden TEXT[]) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT hidden IS NOT NULL
    AND array_position(hidden, NULL) IS NULL
    AND hidden <@ ARRAY['CLIENTS', 'REQUESTS', 'QUOTES', 'JOBS', 'VISITS', 'INVOICES', 'PAYMENTS', 'NOTES', 'JOB_COSTS', 'TIMESHEETS']::TEXT[]
    AND cardinality(hidden) = (SELECT count(DISTINCT value) FROM unnest(hidden) AS value)
$$;

ALTER TABLE "User" ADD CONSTRAINT "User_activity_feed_hidden_check" CHECK ("fieldwork_activity_feed_hidden_valid"("activityFeedHidden"));
