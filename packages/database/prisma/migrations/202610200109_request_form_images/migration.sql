-- images a client uploads on a public request form. An image starts PENDING (a presigned upload), becomes READY once
-- its bytes are checked and a sealed copy is kept, and is claimed once by the request its submission created.
-- Unfinished and unclaimed images may be deleted (the upload sweep); a claimed image is kept with its request.

CREATE TABLE "RequestFormImage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "formId" TEXT,
    "questionId" TEXT NOT NULL,
    "requestId" TEXT,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sealedKey" TEXT,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    CONSTRAINT "RequestFormImage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RequestFormImage_objectKey_key" ON "RequestFormImage"("objectKey");
CREATE UNIQUE INDEX "RequestFormImage_sealedKey_key" ON "RequestFormImage"("sealedKey");
CREATE INDEX "RequestFormImage_companyId_requestId_idx" ON "RequestFormImage"("companyId", "requestId");
CREATE INDEX "RequestFormImage_formId_createdAt_idx" ON "RequestFormImage"("formId", "createdAt");
CREATE INDEX "RequestFormImage_status_createdAt_idx" ON "RequestFormImage"("status", "createdAt");

ALTER TABLE "RequestFormImage" ADD CONSTRAINT "RequestFormImage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RequestFormImage" ADD CONSTRAINT "RequestFormImage_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RequestFormImage" ADD CONSTRAINT "RequestFormImage_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Shape (every comparison NULL-safe: a NULL never passes a check by being unknown).
ALTER TABLE "RequestFormImage" ADD CONSTRAINT "RequestFormImage_content_check" CHECK (
  "status" IN ('PENDING', 'READY')
  AND "contentType" IN ('image/jpeg', 'image/png')
  AND "size" BETWEEN 1 AND 10485760
  AND length("fileName") BETWEEN 1 AND 200
  AND "questionId" ~ '^[a-z0-9]{4,24}$'
  AND "tokenHash" ~ '^[a-f0-9]{64}$'
);
ALTER TABLE "RequestFormImage" ADD CONSTRAINT "RequestFormImage_state_check" CHECK (
  ("status" = 'PENDING' AND "sealedKey" IS NULL AND "sha256" IS NULL AND "width" IS NULL AND "height" IS NULL
    AND "completedAt" IS NULL AND "requestId" IS NULL AND "claimedAt" IS NULL)
  OR ("status" = 'READY' AND "sealedKey" IS NOT NULL AND "sha256" IS NOT NULL AND "sha256" ~ '^[a-f0-9]{64}$'
    AND "width" IS NOT NULL AND "height" IS NOT NULL AND "width" BETWEEN 1 AND 10000 AND "height" BETWEEN 1 AND 10000
    AND "width" * "height" <= 25000000 AND "completedAt" IS NOT NULL
    AND (("requestId" IS NULL AND "claimedAt" IS NULL) OR ("requestId" IS NOT NULL AND "claimedAt" IS NOT NULL)))
);

CREATE FUNCTION fieldwork_request_form_image_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  request_company TEXT;
  request_form TEXT;
  claimed INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."requestId" IS NOT NULL OR NEW."formId" IS NULL THEN
      RAISE EXCEPTION 'A request form image starts as an unclaimed upload for a form' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "RequestForm" f WHERE f."id" = NEW."formId" AND f."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'A request form image belongs to a form of its company' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."requestId" IS NOT NULL THEN
      RAISE EXCEPTION 'A claimed request form image is kept with its request' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE: what was uploaded never changes.
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."companyId" IS DISTINCT FROM OLD."companyId"
    OR NEW."questionId" IS DISTINCT FROM OLD."questionId" OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
    OR NEW."contentType" IS DISTINCT FROM OLD."contentType" OR NEW."size" IS DISTINCT FROM OLD."size"
    OR NEW."objectKey" IS DISTINCT FROM OLD."objectKey" OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A request form image upload is immutable' USING ERRCODE = '23514';
  END IF;
  -- The form may only be cleared (the form was deleted).
  IF NEW."formId" IS DISTINCT FROM OLD."formId" AND NEW."formId" IS NOT NULL THEN
    RAISE EXCEPTION 'A request form image keeps its form' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'READY' THEN
    IF NEW."status" <> 'READY' OR NEW."sealedKey" IS DISTINCT FROM OLD."sealedKey" OR NEW."sha256" IS DISTINCT FROM OLD."sha256"
      OR NEW."width" IS DISTINCT FROM OLD."width" OR NEW."height" IS DISTINCT FROM OLD."height"
      OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt" THEN
      RAISE EXCEPTION 'A sealed request form image is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD."requestId" IS NOT NULL THEN
    IF NEW."requestId" IS DISTINCT FROM OLD."requestId" OR NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt" THEN
      RAISE EXCEPTION 'A request form image is claimed once' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."requestId" IS NOT NULL THEN
    -- A claim: an image sealed before this update, by a request submitted through the image's own form, at most ten per question.
    IF OLD."status" <> 'READY' OR OLD."formId" IS NULL OR NEW."formId" IS DISTINCT FROM OLD."formId" THEN
      RAISE EXCEPTION 'Only a sealed image of a form can be claimed' USING ERRCODE = '23514';
    END IF;
    SELECT r."companyId", r."formId" INTO request_company, request_form FROM "ServiceRequest" r WHERE r."id" = NEW."requestId";
    IF request_company IS DISTINCT FROM NEW."companyId" OR request_form IS DISTINCT FROM OLD."formId" THEN
      RAISE EXCEPTION 'A request form image is claimed by a request from its form' USING ERRCODE = '23514';
    END IF;
    SELECT count(*) INTO claimed FROM "RequestFormImage" i WHERE i."requestId" = NEW."requestId" AND i."questionId" = NEW."questionId" AND i."id" <> NEW."id";
    IF claimed >= 10 THEN
      RAISE EXCEPTION 'At most ten images per question' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "RequestFormImage_guard" BEFORE INSERT OR UPDATE OR DELETE ON "RequestFormImage"
  FOR EACH ROW EXECUTE FUNCTION fieldwork_request_form_image_guard();
