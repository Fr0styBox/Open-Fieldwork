-- Brand colors, the current company logo with an append-only logo history, and the PDF header choices (logo size,
-- header color, which contact details show). Existing companies keep the default look: no colors, medium logo size,
-- every detail shown.

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "accentColor" TEXT,
ADD COLUMN     "brandColor" TEXT,
ADD COLUMN     "documentHeaderColor" TEXT,
ADD COLUMN     "logoId" TEXT,
ADD COLUMN     "logoSize" TEXT NOT NULL DEFAULT 'MEDIUM',
ADD COLUMN     "pdfShowClientPhone" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pdfShowCompanyEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pdfShowCompanyPhone" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pdfShowWebsite" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CompanyLogo" (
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

    CONSTRAINT "CompanyLogo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyLogo_objectKey_key" ON "CompanyLogo"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyLogo_sealedKey_key" ON "CompanyLogo"("sealedKey");

-- CreateIndex
CREATE INDEX "CompanyLogo_companyId_idx" ON "CompanyLogo"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "Company_logoId_key" ON "Company"("logoId");

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_logoId_fkey" FOREIGN KEY ("logoId") REFERENCES "CompanyLogo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLogo" ADD CONSTRAINT "CompanyLogo_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "Company" ADD CONSTRAINT "Company_branding_check" CHECK (
  ("brandColor" IS NULL OR "brandColor" ~ '^#[0-9A-F]{6}$')
  AND ("accentColor" IS NULL OR "accentColor" ~ '^#[0-9A-F]{6}$')
  AND ("documentHeaderColor" IS NULL OR "documentHeaderColor" ~ '^#[0-9A-F]{6}$')
  AND "logoSize" IN ('SMALL', 'MEDIUM', 'LARGE'));
ALTER TABLE "CompanyLogo" ADD CONSTRAINT "CompanyLogo_file_check" CHECK (
  "contentType" IN ('image/png', 'image/jpeg') AND "size" BETWEEN 1 AND 5242880
  AND length("fileName") BETWEEN 1 AND 200 AND "status" IN ('PENDING', 'READY'));
ALTER TABLE "CompanyLogo" ADD CONSTRAINT "CompanyLogo_sealed_check" CHECK (
  ("status" = 'PENDING' AND "sealedKey" IS NULL AND "sha256" IS NULL AND "width" IS NULL AND "height" IS NULL AND "completedAt" IS NULL)
  OR ("status" = 'READY' AND "sealedKey" IS NOT NULL AND "sha256" ~ '^[0-9a-f]{64}$' AND "width" > 0 AND "height" > 0 AND "completedAt" IS NOT NULL));

-- A sealed logo never changes and no logo row is deleted; a pending upload may become ready once.
CREATE FUNCTION "fieldwork_company_logo_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CompanyLogo_append_only: logo history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'CompanyLogo_append_only: a logo changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompanyLogo_append_only_guard" BEFORE UPDATE OR DELETE ON "CompanyLogo" FOR EACH ROW EXECUTE FUNCTION "fieldwork_company_logo_guard"();

-- The current logo is a sealed logo of the same company.
CREATE FUNCTION "fieldwork_company_current_logo_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."logoId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "CompanyLogo" WHERE id = NEW."logoId" AND "companyId" = NEW.id AND status = 'READY') THEN
    RAISE EXCEPTION 'Company_logo_check: company % can only use one of its own sealed logos', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Company_logo_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Company_logo_guard" BEFORE INSERT OR UPDATE OF "logoId" ON "Company" FOR EACH ROW EXECUTE FUNCTION "fieldwork_company_current_logo_guard"();
