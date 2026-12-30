-- CreateTable
CREATE TABLE "QuoteVersion" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL,
    "acceptanceMethod" TEXT NOT NULL,
    "typedName" TEXT,
    "portalAccessId" TEXT,
    "acceptedById" TEXT,
    "supersededAt" TIMESTAMP(3),
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuoteVersion_companyId_quoteId_idx" ON "QuoteVersion"("companyId", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "QuoteVersion_quoteId_version_key" ON "QuoteVersion"("quoteId", "version");

-- AddForeignKey
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- SQL-only invariants. Prisma cannot model these; never regenerate this schema with
-- db push or migrate dev.
-- Scope: a version belongs to a quote of its company; staff and portal references stay inside that company.
CREATE UNIQUE INDEX "PortalAccess_company_id_key" ON "PortalAccess"("companyId", id);
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id);
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_accepted_by_scope_fkey" FOREIGN KEY ("companyId", "acceptedById") REFERENCES "User"("companyId", id);
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_superseded_by_scope_fkey" FOREIGN KEY ("companyId", "supersededById") REFERENCES "User"("companyId", id);
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_portal_scope_fkey" FOREIGN KEY ("companyId", "portalAccessId") REFERENCES "PortalAccess"("companyId", id);
-- How the client accepted: typed name in the portal, approval recorded by staff, or an approval that predates versioning.
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_record_check" CHECK (
  version >= 1 AND jsonb_typeof(snapshot) = 'object'
  AND (("acceptanceMethod" = 'PORTAL_TYPED_NAME' AND "typedName" IS NOT NULL AND length("typedName") BETWEEN 1 AND 200 AND "portalAccessId" IS NOT NULL AND "acceptedById" IS NULL)
    OR ("acceptanceMethod" = 'STAFF_RECORDED' AND "acceptedById" IS NOT NULL AND "typedName" IS NULL AND "portalAccessId" IS NULL)
    OR ("acceptanceMethod" = 'RECORDED_BEFORE_VERSIONING' AND "typedName" IS NULL AND "portalAccessId" IS NULL AND "acceptedById" IS NULL))
  AND ("supersededById" IS NULL OR "supersededAt" IS NOT NULL));
-- At most one acceptance stands for a quote.
CREATE UNIQUE INDEX "QuoteVersion_active_key" ON "QuoteVersion"("quoteId") WHERE "supersededAt" IS NULL;

-- Backfill: quotes approved before versioning keep what they show now as their accepted version, so the new item lock
-- protects them too. The snapshot uses the same fields the application records.
INSERT INTO "QuoteVersion" (id, "companyId", "quoteId", version, snapshot, "acceptedAt", "acceptanceMethod")
SELECT 'qv-backfill-' || q.id, q."companyId", q.id, 1,
  jsonb_build_object(
    'number', q.number, 'title', q.title, 'description', q.description, 'propertyId', q."propertyId",
    'subtotalCents', q."subtotalCents", 'discountCents', q."discountCents", 'taxBps', q."taxBps", 'taxCents', q."taxCents", 'totalCents', q."totalCents",
    'depositKind', q."depositKind", 'depositValue', q."depositValue", 'depositCents', q."depositCents",
    'lineItems', coalesce((SELECT jsonb_agg(jsonb_build_object('name', l.name, 'quantity', l.quantity::text, 'unitPriceCents', l."unitPriceCents", 'unitCostCents', l."unitCostCents", 'taxable', l.taxable, 'optional', l.optional, 'selected', l.selected, 'totalCents', l."totalCents", 'position', l.position) ORDER BY l.position) FROM "QuoteLineItem" l WHERE l."quoteId" = q.id), '[]'::jsonb)),
  coalesce(q."approvedAt", q."updatedAt"), 'RECORDED_BEFORE_VERSIONING'
FROM "Quote" q WHERE q.status::text IN ('APPROVED', 'CONVERTED');

-- Versions are append-only: created for an approved or converted quote, then only superseded once, never deleted.
CREATE FUNCTION "fieldwork_quote_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'QuoteVersion_append_only: accepted versions are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."supersededAt" IS NOT NULL OR (to_jsonb(NEW) - 'supersededAt' - 'supersededById') <> (to_jsonb(OLD) - 'supersededAt' - 'supersededById') THEN
      RAISE EXCEPTION 'QuoteVersion_append_only: an accepted version only changes by being superseded once' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = NEW."quoteId";
  IF target_status IS DISTINCT FROM 'APPROVED' AND target_status IS DISTINCT FROM 'CONVERTED' THEN
    RAISE EXCEPTION 'QuoteVersion_quote_check: an accepted version needs an approved quote' USING ERRCODE = '23514', CONSTRAINT = 'QuoteVersion_quote_check';
  END IF;
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'QuoteVersion_append_only: a new version starts active' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "QuoteVersion_append_only_guard" BEFORE INSERT OR UPDATE OR DELETE ON "QuoteVersion" FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_version_guard"();

-- Items (replacing the migration014 lock): an approved quote's items stay frozen while its acceptance stands; once staff
-- supersede it (removes the signature on such an edit), they can be revised. Other rules are unchanged.
CREATE OR REPLACE FUNCTION "fieldwork_quote_line_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_status text; target text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."quoteId" <> OLD."quoteId" THEN
    RAISE EXCEPTION 'Quote items cannot move between quotes' USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = target;
  IF NOT FOUND OR target_status IN ('DRAFT', 'CHANGES_REQUESTED')
     OR (target_status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = target AND "supersededAt" IS NULL)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND target_status = 'AWAITING_RESPONSE' AND OLD."optional"
     AND (to_jsonb(NEW) - 'selected') = (to_jsonb(OLD) - 'selected') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Items of quote % cannot change while it is %', target, lower(target_status)
    USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
END $$;

-- An approved quote's accepted terms (amounts, deposit, client message, client) are frozen while its acceptance stands,
-- and it returns to awaiting a response only after that acceptance was superseded.
CREATE FUNCTION "fieldwork_quote_acceptance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE standing boolean;
BEGIN
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."taxBps", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW.description, NEW."clientId")
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."taxBps", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD.description, OLD."clientId") THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Quote_acceptance_locked_guard" BEFORE UPDATE ON "Quote" FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_acceptance_guard"();
