-- company-configurable, versioned legal documents (Privacy Policy, Client Hub Terms, Data Retention and Deletion
-- Policy) and the client acknowledgment records the Client Hub Terms may require. A version starts as a draft that
-- staff edit; publishing it is an explicit act that makes it immutable from then on, effective from a company-local
-- date. Drafts are never published automatically, and a published version is never deleted. Starter drafts carry
-- [[placeholders]] that must be completed before publishing.

CREATE TABLE "LegalDocumentVersion" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "effectiveDate" TEXT,
    "requiresAcknowledgment" BOOLEAN NOT NULL DEFAULT false,
    "changeSummary" TEXT,
    "startedFrom" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "publishedById" TEXT,
    CONSTRAINT "LegalDocumentVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LegalDocumentVersion_companyId_kind_version_key" ON "LegalDocumentVersion"("companyId", "kind", "version");
-- At most one draft per document.
CREATE UNIQUE INDEX "LegalDocumentVersion_one_draft_key" ON "LegalDocumentVersion"("companyId", "kind") WHERE "status" = 'DRAFT';

ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Shape (NULL-safe: a missing value never passes by being unknown).
ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_record_check" CHECK (
  "kind" IN ('PRIVACY_POLICY', 'CLIENT_HUB_TERMS', 'DATA_RETENTION_POLICY')
  AND "status" IN ('DRAFT', 'PUBLISHED')
  AND "startedFrom" IN ('STARTER', 'BLANK', 'PREVIOUS')
  AND "version" >= 1 AND "revision" >= 1
  AND "title" = btrim("title") AND length("title") BETWEEN 1 AND 200
  AND length("body") <= 60000
  AND ("effectiveDate" IS NULL OR "effectiveDate" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$')
  AND ("changeSummary" IS NULL OR ("changeSummary" = btrim("changeSummary") AND length("changeSummary") BETWEEN 1 AND 500))
  -- Only the Client Hub Terms can ask clients to accept them.
  AND ("requiresAcknowledgment" = false OR "kind" = 'CLIENT_HUB_TERMS')
);
ALTER TABLE "LegalDocumentVersion" ADD CONSTRAINT "LegalDocumentVersion_status_check" CHECK (
  ("status" = 'DRAFT' AND "publishedAt" IS NULL AND "publishedById" IS NULL)
  OR ("status" = 'PUBLISHED' AND "publishedAt" IS NOT NULL AND "publishedById" IS NOT NULL AND "effectiveDate" IS NOT NULL
    AND length(btrim("body")) >= 1
    -- Starter placeholders are completed before anything is published.
    AND position('[[' IN "title") = 0 AND position('[[' IN "body") = 0)
);

CREATE FUNCTION fieldwork_legal_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  latest_version INTEGER;
  latest_effective TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'LegalDocumentVersion_published_immutable: a published version is kept' USING ERRCODE = '55000', CONSTRAINT = 'LegalDocumentVersion_published_immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."revision" <> 1 THEN
      RAISE EXCEPTION 'LegalDocumentVersion_draft_first: a version starts as a draft' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_draft_first';
    END IF;
    SELECT max(v."version") INTO latest_version FROM "LegalDocumentVersion" v WHERE v."companyId" = NEW."companyId" AND v."kind" = NEW."kind";
    IF NEW."version" <> coalesce(latest_version, 0) + 1 THEN
      RAISE EXCEPTION 'LegalDocumentVersion_sequence: versions are numbered in order' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_sequence';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."createdById" AND u."companyId" = NEW."companyId")
       OR NEW."updatedById" IS DISTINCT FROM NEW."createdById" THEN
      RAISE EXCEPTION 'LegalDocumentVersion_scope: the author belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_scope';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: a published version never changes; a draft keeps its identity and each save moves its revision on by one.
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'LegalDocumentVersion_published_immutable: a published version is kept as it was published' USING ERRCODE = '55000', CONSTRAINT = 'LegalDocumentVersion_published_immutable';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."companyId" <> OLD."companyId" OR NEW."kind" <> OLD."kind" OR NEW."version" <> OLD."version"
     OR NEW."startedFrom" <> OLD."startedFrom" OR NEW."createdAt" <> OLD."createdAt" OR NEW."createdById" <> OLD."createdById"
     OR NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'LegalDocumentVersion_identity: a draft keeps its document, number and author' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_identity';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."updatedById" AND u."companyId" = NEW."companyId")
     OR (NEW."publishedById" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."publishedById" AND u."companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'LegalDocumentVersion_scope: the editor belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_scope';
  END IF;
  IF NEW."status" = 'PUBLISHED' THEN
    -- Effective dates follow publication order, so the history reads in one direction.
    SELECT max(v."effectiveDate") INTO latest_effective FROM "LegalDocumentVersion" v
      WHERE v."companyId" = NEW."companyId" AND v."kind" = NEW."kind" AND v."status" = 'PUBLISHED' AND v."id" <> NEW."id";
    IF latest_effective IS NOT NULL AND NEW."effectiveDate" < latest_effective THEN
      RAISE EXCEPTION 'LegalDocumentVersion_effective_order: a new version takes effect on or after the previous one' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_effective_order';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "LegalDocumentVersion_guard" BEFORE INSERT OR UPDATE OR DELETE ON "LegalDocumentVersion"
  FOR EACH ROW EXECUTE FUNCTION fieldwork_legal_document_guard();

-- A client's acceptance of a Client Hub Terms version that asks for it, through their client hub link. Append-only, except
-- that a client merge (migration 070) moves it to the kept client; the API accepts each version once per client.
CREATE TABLE "LegalAcknowledgment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "portalAccessId" TEXT NOT NULL,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegalAcknowledgment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LegalAcknowledgment_versionId_clientId_idx" ON "LegalAcknowledgment"("versionId", "clientId");
CREATE INDEX "LegalAcknowledgment_companyId_clientId_idx" ON "LegalAcknowledgment"("companyId", "clientId");

ALTER TABLE "LegalAcknowledgment" ADD CONSTRAINT "LegalAcknowledgment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalAcknowledgment" ADD CONSTRAINT "LegalAcknowledgment_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "LegalDocumentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalAcknowledgment" ADD CONSTRAINT "LegalAcknowledgment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalAcknowledgment" ADD CONSTRAINT "LegalAcknowledgment_portalAccessId_fkey" FOREIGN KEY ("portalAccessId") REFERENCES "PortalAccess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION fieldwork_legal_acknowledgment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'LegalAcknowledgment_append_only: an acknowledgment is kept as given' USING ERRCODE = '55000', CONSTRAINT = 'LegalAcknowledgment_append_only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "LegalDocumentVersion" v WHERE v."id" = NEW."versionId" AND v."companyId" = NEW."companyId"
       AND v."status" = 'PUBLISHED' AND v."kind" = 'CLIENT_HUB_TERMS' AND v."requiresAcknowledgment") THEN
    RAISE EXCEPTION 'LegalAcknowledgment_version: only published Client Hub Terms that ask for it are acknowledged' USING ERRCODE = '23514', CONSTRAINT = 'LegalAcknowledgment_version';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Client" c WHERE c."id" = NEW."clientId" AND c."companyId" = NEW."companyId")
     OR NOT EXISTS (SELECT 1 FROM "PortalAccess" a WHERE a."id" = NEW."portalAccessId" AND a."companyId" = NEW."companyId" AND a."clientId" = NEW."clientId") THEN
    RAISE EXCEPTION 'LegalAcknowledgment_scope: the client and their client hub link belong to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalAcknowledgment_scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "LegalAcknowledgment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "LegalAcknowledgment"
  FOR EACH ROW EXECUTE FUNCTION fieldwork_legal_acknowledgment_guard();
