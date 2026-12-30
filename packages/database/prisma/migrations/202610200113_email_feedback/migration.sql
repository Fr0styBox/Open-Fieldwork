-- Bounces and complaints that Amazon SES reports through Amazon SNS, and the addresses Open Fieldwork no longer
-- emails because of them. Each verified SNS message is recorded once (by its message id) and never changed; a
-- permanent bounce or a complaint suppresses the address for the company. An administrator can lift a suppression
-- with a reason; the lifted row is kept, and the address can be suppressed again. Existing rows are unchanged.

CREATE TABLE "EmailFeedbackEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "detail" TEXT,
    "recipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "companyId" TEXT,
    "outboxEventId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payloadSha256" TEXT NOT NULL,
    CONSTRAINT "EmailFeedbackEvent_pkey" PRIMARY KEY ("id")
);

-- One record per provider message: SNS may deliver the same message more than once.
CREATE UNIQUE INDEX "EmailFeedbackEvent_provider_providerEventId_key" ON "EmailFeedbackEvent"("provider", "providerEventId");
CREATE INDEX "EmailFeedbackEvent_companyId_receivedAt_idx" ON "EmailFeedbackEvent"("companyId", "receivedAt");
CREATE INDEX "EmailFeedbackEvent_outboxEventId_idx" ON "EmailFeedbackEvent"("outboxEventId");

ALTER TABLE "EmailFeedbackEvent" ADD CONSTRAINT "EmailFeedbackEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- The feedback outlives the outbox row it was about.
ALTER TABLE "EmailFeedbackEvent" ADD CONSTRAINT "EmailFeedbackEvent_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "OutboxEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Shape (NULL-safe: a missing value never passes by being unknown).
ALTER TABLE "EmailFeedbackEvent" ADD CONSTRAINT "EmailFeedbackEvent_record_check" CHECK (
  "provider" IN ('ses')
  AND "kind" IN ('BOUNCE', 'COMPLAINT', 'DELIVERY', 'SUBSCRIPTION', 'OTHER')
  AND length("providerEventId") BETWEEN 1 AND 200
  AND ("detail" IS NULL OR ("detail" = btrim("detail") AND length("detail") BETWEEN 1 AND 120))
  AND cardinality("recipients") <= 50
  AND array_position("recipients", NULL) IS NULL
  AND "recipients"::text = lower("recipients"::text)
  AND "payloadSha256" ~ '^[0-9a-f]{64}$'
  -- An email it is about belongs to the company it is recorded for.
  AND ("outboxEventId" IS NULL OR "companyId" IS NOT NULL)
  -- A subscription message belongs to the deployment, not to a company or an email.
  AND ("kind" <> 'SUBSCRIPTION' OR ("companyId" IS NULL AND "outboxEventId" IS NULL AND cardinality("recipients") = 0))
);

-- A recorded message never changes; only the link to a deleted outbox row is cleared (ON DELETE SET NULL). It is not
-- deleted.
CREATE FUNCTION fieldwork_email_feedback_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'EmailFeedbackEvent_fixed: feedback % is kept', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailFeedbackEvent_fixed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."outboxEventId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "OutboxEvent" e WHERE e.id = NEW."outboxEventId" AND e."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'EmailFeedbackEvent_company: feedback % names an email of another company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailFeedbackEvent_company';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."outboxEventId" IS NULL AND OLD."outboxEventId" IS NOT NULL
    AND (to_jsonb(NEW) - 'outboxEventId') = (to_jsonb(OLD) - 'outboxEventId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'EmailFeedbackEvent_fixed: feedback % is kept as received', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailFeedbackEvent_fixed';
END $$;
CREATE TRIGGER "EmailFeedbackEvent_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EmailFeedbackEvent" FOR EACH ROW EXECUTE FUNCTION fieldwork_email_feedback_guard();

CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "feedbackEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),
    "liftedById" TEXT,
    "liftReason" TEXT,
    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- At most one suppression in force per address; lifted ones stay as history.
CREATE UNIQUE INDEX "EmailSuppression_active_key" ON "EmailSuppression"("companyId", "address") WHERE "liftedAt" IS NULL;
CREATE INDEX "EmailSuppression_companyId_createdAt_idx" ON "EmailSuppression"("companyId", "createdAt");

ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_feedbackEventId_fkey" FOREIGN KEY ("feedbackEventId") REFERENCES "EmailFeedbackEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_liftedById_fkey" FOREIGN KEY ("liftedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_record_check" CHECK (
  "reason" IN ('HARD_BOUNCE', 'COMPLAINT')
  AND "address" = lower(btrim("address")) AND length("address") BETWEEN 3 AND 320 AND "address" ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+$'
  -- Lifted with when, by whom and why, all together; the reason trimmed, 1 to 500 characters.
  AND (("liftedAt" IS NULL AND "liftedById" IS NULL AND "liftReason" IS NULL)
    OR ("liftedAt" IS NOT NULL AND "liftedById" IS NOT NULL AND "liftReason" IS NOT NULL
      AND "liftReason" = btrim("liftReason") AND length("liftReason") BETWEEN 1 AND 500 AND "liftedAt" >= "createdAt"))
);

-- A suppression comes from that company's bounce or complaint naming the address. Only lifting changes it, once; it is
-- never deleted.
CREATE FUNCTION fieldwork_email_suppression_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'EmailSuppression_fixed: suppression % is kept', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailSuppression_fixed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."liftedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'EmailSuppression_lift: suppression % starts in force', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_lift';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "EmailFeedbackEvent" f WHERE f.id = NEW."feedbackEventId" AND f."companyId" = NEW."companyId"
      AND f.kind = CASE NEW.reason WHEN 'HARD_BOUNCE' THEN 'BOUNCE' ELSE 'COMPLAINT' END AND NEW.address = ANY (f.recipients)) THEN
      RAISE EXCEPTION 'EmailSuppression_source: suppression % needs a matching bounce or complaint of its company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_source';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."liftedAt" IS NULL AND NEW."liftedAt" IS NOT NULL
    AND (to_jsonb(NEW) - 'liftedAt' - 'liftedById' - 'liftReason') = (to_jsonb(OLD) - 'liftedAt' - 'liftedById' - 'liftReason') THEN
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u.id = NEW."liftedById" AND u."companyId" = NEW."companyId" AND u.role = 'ADMIN') THEN
      RAISE EXCEPTION 'EmailSuppression_lift: suppression % is lifted by an administrator of its company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_lift';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'EmailSuppression_fixed: suppression % changes only by being lifted, once', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailSuppression_fixed';
END $$;
CREATE TRIGGER "EmailSuppression_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EmailSuppression" FOR EACH ROW EXECUTE FUNCTION fieldwork_email_suppression_guard();
