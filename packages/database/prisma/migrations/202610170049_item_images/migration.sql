-- An image on a catalog item, which new line items take by default, and one image per quote line item, shown to the
-- client in the client hub and copied read-only to the job on conversion. Existing items have no image.

-- AlterTable
ALTER TABLE "QuoteLineItem" ADD COLUMN     "imageId" TEXT;

-- AlterTable
ALTER TABLE "JobLineItem" ADD COLUMN     "imageId" TEXT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "imageId" TEXT;

-- CreateTable
CREATE TABLE "ItemImage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "objectKey" TEXT NOT NULL,
    "sealedKey" TEXT,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ItemImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ItemImage_objectKey_key" ON "ItemImage"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "ItemImage_sealedKey_key" ON "ItemImage"("sealedKey");

-- CreateIndex
CREATE INDEX "ItemImage_companyId_createdAt_idx" ON "ItemImage"("companyId", "createdAt");

-- AddForeignKey
ALTER TABLE "QuoteLineItem" ADD CONSTRAINT "QuoteLineItem_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobLineItem" ADD CONSTRAINT "JobLineItem_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemImage" ADD CONSTRAINT "ItemImage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
-- Original limits: a validated PNG or JPEG of at most 10 MiB.
ALTER TABLE "ItemImage" ADD CONSTRAINT "ItemImage_file_check" CHECK (
  "contentType" IN ('image/png', 'image/jpeg') AND "size" BETWEEN 1 AND 10485760
  AND length("fileName") BETWEEN 1 AND 200 AND "status" IN ('PENDING', 'READY'));
ALTER TABLE "ItemImage" ADD CONSTRAINT "ItemImage_sealed_check" CHECK (
  ("status" = 'PENDING' AND "sealedKey" IS NULL AND "sha256" IS NULL AND "width" IS NULL AND "height" IS NULL AND "completedAt" IS NULL)
  OR ("status" = 'READY' AND "sealedKey" IS NOT NULL AND "sha256" ~ '^[0-9a-f]{64}$' AND "width" > 0 AND "height" > 0 AND "completedAt" IS NOT NULL));

-- A sealed image never changes and no image row is deleted (a quote keeps the exact image it was sent with); a pending
-- upload may become ready once.
CREATE FUNCTION "fieldwork_item_image_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ItemImage_append_only: item images are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'ItemImage_append_only: an image changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ItemImage_append_only_guard" BEFORE UPDATE OR DELETE ON "ItemImage" FOR EACH ROW EXECUTE FUNCTION "fieldwork_item_image_guard"();

-- A catalog item, quote line item or job line item shows only a sealed image of its own company, and a job line item
-- only an image of its converted quote's items (images on jobs are and change on the quote).
CREATE FUNCTION "fieldwork_item_image_use_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner text; source text;
BEGIN
  IF NEW."imageId" IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Product' THEN
    owner := NEW."companyId";
  ELSIF TG_TABLE_NAME = 'QuoteLineItem' THEN
    SELECT "companyId" INTO owner FROM "Quote" WHERE id = NEW."quoteId";
  ELSE
    SELECT "companyId", "quoteId" INTO owner, source FROM "Job" WHERE id = NEW."jobId";
    IF source IS NULL OR NOT EXISTS (SELECT 1 FROM "QuoteLineItem" WHERE "quoteId" = source AND "imageId" = NEW."imageId") THEN
      RAISE EXCEPTION 'JobLineItem_image_check: job line item % can only show an image from its converted quote', NEW.id
        USING ERRCODE = '23514', CONSTRAINT = 'JobLineItem_image_check';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "ItemImage" WHERE id = NEW."imageId" AND "companyId" = owner AND status = 'READY') THEN
    RAISE EXCEPTION 'ItemImage_use_check: % % can only use a sealed image of its own company', TG_TABLE_NAME, NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'ItemImage_use_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Product_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "companyId" ON "Product" FOR EACH ROW EXECUTE FUNCTION "fieldwork_item_image_use_guard"();
CREATE TRIGGER "QuoteLineItem_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "quoteId" ON "QuoteLineItem" FOR EACH ROW EXECUTE FUNCTION "fieldwork_item_image_use_guard"();
CREATE TRIGGER "JobLineItem_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "jobId" ON "JobLineItem" FOR EACH ROW EXECUTE FUNCTION "fieldwork_item_image_use_guard"();
