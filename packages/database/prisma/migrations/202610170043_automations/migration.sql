-- Rules of a quote or invoice trigger, up to six conditions and one action, and the record of each run (one per rule,
-- record and event time).

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "timing" TEXT NOT NULL,
    "days" INTEGER,
    "conditions" JSONB NOT NULL,
    "action" TEXT NOT NULL,
    "actionTagId" TEXT,
    "subject" TEXT,
    "message" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "activatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRun" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "triggerAt" TIMESTAMP(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "detail" TEXT,
    "outboxEventId" TEXT,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationRule_companyId_active_idx" ON "AutomationRule"("companyId", "active");

-- CreateIndex
CREATE INDEX "AutomationRun_companyId_ranAt_idx" ON "AutomationRun"("companyId", "ranAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRun_ruleId_entityId_eventAt_key" ON "AutomationRun"("ruleId", "entityId", "eventAt");

-- AddForeignKey
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_actionTagId_fkey" FOREIGN KEY ("actionTagId") REFERENCES "Tag"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
CREATE UNIQUE INDEX "Tag_company_id_key" ON "Tag"("companyId", id);
CREATE UNIQUE INDEX "AutomationRule_company_id_key" ON "AutomationRule"("companyId", id);
-- A rule: a trimmed title; a quote (sent, approved) or invoice (due, paid) event; days after (1–90) or that morning or
-- evening; at most six conditions; and one action with exactly its own fields (archiving is for quotes only).
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_content_check" CHECK (
  length("title") BETWEEN 1 AND 120 AND "title" = btrim("title")
  AND ("entity", "event") IN (('QUOTE', 'SENT'), ('QUOTE', 'APPROVED'), ('INVOICE', 'DUE'), ('INVOICE', 'PAID'))
  AND "timing" IN ('DAYS_AFTER', 'MORNING', 'EVENING') AND (("timing" = 'DAYS_AFTER') = ("days" IS NOT NULL)) AND ("days" IS NULL OR "days" BETWEEN 1 AND 90)
  AND jsonb_typeof("conditions") = 'array' AND jsonb_array_length("conditions") <= 6
  AND (
    ("action" = 'NOTIFY' AND "actionTagId" IS NULL AND "subject" IS NOT NULL AND "message" IS NOT NULL AND length("subject") BETWEEN 1 AND 200 AND "subject" !~ '[\r\n]' AND length("message") BETWEEN 1 AND 5000)
    OR ("action" = 'ADD_TAG' AND "actionTagId" IS NOT NULL AND "subject" IS NULL AND "message" IS NULL)
    OR ("action" = 'ARCHIVE_QUOTE' AND "entity" = 'QUOTE' AND "actionTagId" IS NULL AND "subject" IS NULL AND "message" IS NULL)
  ));
-- The tag and the author belong to the rule's company.
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_tag_scope_fkey" FOREIGN KEY ("companyId", "actionTagId") REFERENCES "Tag"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_author_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
-- A run: its outcome, a short detail, a trigger at or after its event, and the rule of its company.
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_content_check" CHECK (
  "outcome" IN ('DONE', 'SKIPPED', 'FAILED') AND coalesce(length("detail"), 1) BETWEEN 1 AND 200 AND "triggerAt" >= "eventAt");
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_rule_scope_fkey" FOREIGN KEY ("companyId", "ruleId") REFERENCES "AutomationRule"("companyId", id) ON DELETE CASCADE;
-- A run is a record of what happened: only its outbox message may be linked, once.
CREATE FUNCTION "fieldwork_automation_run_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW."companyId", NEW."ruleId", NEW."entityId", NEW."eventAt", NEW."triggerAt", NEW."outcome", NEW."detail", NEW."ranAt")
     IS DISTINCT FROM (OLD.id, OLD."companyId", OLD."ruleId", OLD."entityId", OLD."eventAt", OLD."triggerAt", OLD."outcome", OLD."detail", OLD."ranAt")
     OR (OLD."outboxEventId" IS NOT NULL AND NEW."outboxEventId" IS DISTINCT FROM OLD."outboxEventId") THEN
    RAISE EXCEPTION 'AutomationRun_append_only_check: automation run % cannot be changed', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'AutomationRun_append_only_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AutomationRun_append_only_guard" BEFORE UPDATE ON "AutomationRun" FOR EACH ROW EXECUTE FUNCTION "fieldwork_automation_run_guard"();
