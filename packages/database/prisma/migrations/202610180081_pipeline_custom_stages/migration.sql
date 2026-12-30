-- Up to 25 custom stages per company, in the requests or quotes section, each placed after one of the built-in stages
-- (the first stage of each section, New request and Draft quote, are fixed). A card can be dropped into any custom
-- stage; when the request or quote reaches another built-in state the card returns to that stage, so a placement
-- remembers the built-in stage it was made from and only applies while that stage still holds. Deleting a stage
-- removes its placements.
CREATE TABLE "PipelineCustomStage" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "section" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "afterStage" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PipelineCustomStage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PipelineCustomStage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PipelineCustomStage_section_check" CHECK ("section" IN ('REQUEST', 'QUOTE')),
  CONSTRAINT "PipelineCustomStage_after_check" CHECK (
    ("section" = 'REQUEST' AND "afterStage" IN ('NEW_REQUEST', 'ASSESSMENT_UNSCHEDULED', 'ASSESSMENT_SCHEDULED', 'ASSESSMENT_COMPLETED'))
    OR ("section" = 'QUOTE' AND "afterStage" IN ('DRAFT_QUOTE', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED'))
  ),
  CONSTRAINT "PipelineCustomStage_name_check" CHECK ("name" = btrim("name") AND length("name") BETWEEN 1 AND 40),
  CONSTRAINT "PipelineCustomStage_position_check" CHECK ("position" >= 0)
);
CREATE UNIQUE INDEX "PipelineCustomStage_companyId_id_key" ON "PipelineCustomStage"("companyId", "id");
-- Positions are unique after each built-in stage; deferred so a reorder can swap two stages in one transaction.
ALTER TABLE "PipelineCustomStage" ADD CONSTRAINT "PipelineCustomStage_order_key" UNIQUE ("companyId", "afterStage", "position") DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION "fieldwork_pipeline_stage_limit"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "PipelineCustomStage" WHERE "companyId" = NEW."companyId") > 25 THEN
    RAISE EXCEPTION 'PipelineCustomStage_limit: a pipeline has at most 25 custom stages' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "PipelineCustomStage_limit" AFTER INSERT ON "PipelineCustomStage" FOR EACH ROW EXECUTE FUNCTION "fieldwork_pipeline_stage_limit"();

CREATE TABLE "PipelinePlacement" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "requestId" TEXT,
  "quoteId" TEXT,
  "stageId" TEXT NOT NULL,
  "systemStage" TEXT NOT NULL,
  "placedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "placedById" TEXT NOT NULL,
  CONSTRAINT "PipelinePlacement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PipelinePlacement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PipelinePlacement_one_target_check" CHECK (("requestId" IS NULL) <> ("quoteId" IS NULL)),
  CONSTRAINT "PipelinePlacement_system_stage_check" CHECK ("systemStage" IN ('NEW_REQUEST', 'ASSESSMENT_UNSCHEDULED', 'ASSESSMENT_SCHEDULED', 'ASSESSMENT_COMPLETED', 'DRAFT_QUOTE', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED')),
  CONSTRAINT "PipelinePlacement_stage_scope_fkey" FOREIGN KEY ("companyId", "stageId") REFERENCES "PipelineCustomStage"("companyId", "id") ON DELETE CASCADE,
  CONSTRAINT "PipelinePlacement_request_scope_fkey" FOREIGN KEY ("companyId", "requestId") REFERENCES "ServiceRequest"("companyId", "id") ON DELETE CASCADE,
  CONSTRAINT "PipelinePlacement_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", "id") ON DELETE CASCADE,
  CONSTRAINT "PipelinePlacement_placer_scope_fkey" FOREIGN KEY ("companyId", "placedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "PipelinePlacement_requestId_key" ON "PipelinePlacement"("requestId");
CREATE UNIQUE INDEX "PipelinePlacement_quoteId_key" ON "PipelinePlacement"("quoteId");
CREATE INDEX "PipelinePlacement_companyId_stageId_idx" ON "PipelinePlacement"("companyId", "stageId");
