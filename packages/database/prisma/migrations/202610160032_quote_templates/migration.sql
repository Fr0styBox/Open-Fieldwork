-- Reusable quote starting points (title, line items, deposit, client message and disclaimer), at most 30 per company,
-- with lines following the quote item rules. New tables only.

-- CreateTable
CREATE TABLE "QuoteTemplate" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "clientMessage" TEXT,
    "disclaimer" TEXT,
    "depositKind" TEXT NOT NULL DEFAULT 'NONE',
    "depositValue" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuoteTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteTemplateLine" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "unitCostCents" INTEGER NOT NULL DEFAULT 0,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "optional" BOOLEAN NOT NULL DEFAULT false,
    "selected" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,

    CONSTRAINT "QuoteTemplateLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QuoteTemplate_companyId_name_key" ON "QuoteTemplate"("companyId", "name");

-- CreateIndex
CREATE INDEX "QuoteTemplateLine_templateId_idx" ON "QuoteTemplateLine"("templateId");

-- AddForeignKey
ALTER TABLE "QuoteTemplate" ADD CONSTRAINT "QuoteTemplate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteTemplateLine" ADD CONSTRAINT "QuoteTemplateLine_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "QuoteTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Invariants Prisma cannot express.
ALTER TABLE "QuoteTemplate" ADD CONSTRAINT "QuoteTemplate_fields_check" CHECK (
  length(btrim("name")) BETWEEN 1 AND 100 AND length(btrim("title")) BETWEEN 1 AND 500
  AND ("clientMessage" IS NULL OR length("clientMessage") BETWEEN 1 AND 4000)
  AND ("disclaimer" IS NULL OR length("disclaimer") BETWEEN 1 AND 5000)
  AND (("depositKind" = 'NONE' AND "depositValue" = 0)
    OR ("depositKind" = 'FIXED' AND "depositValue" BETWEEN 1 AND 100000000)
    OR ("depositKind" = 'PERCENT' AND "depositValue" BETWEEN 1 AND 10000)));
-- Same line rules as quote items (migrations 001, 014 and 029): positive quantity, non-negative cost, a bounded price
-- whose sign makes it a discount line, discount lines always included, and only optional items left out by default.
ALTER TABLE "QuoteTemplateLine" ADD CONSTRAINT "QuoteTemplateLine_amounts_check" CHECK (
  "quantity" > 0 AND "unitCostCents" >= 0 AND "unitPriceCents" BETWEEN -100000000 AND 100000000
  AND length(btrim("name")) BETWEEN 1 AND 500 AND "position" >= 0
  AND ("optional" OR "selected") AND ("unitPriceCents" >= 0 OR NOT "optional"));
CREATE UNIQUE INDEX "QuoteTemplateLine_position_key" ON "QuoteTemplateLine"("templateId", "position");

-- Up to 30 templates per company.
CREATE FUNCTION "fieldwork_quote_template_limit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "QuoteTemplate" WHERE "companyId" = NEW."companyId") > 30 THEN
    RAISE EXCEPTION 'QuoteTemplate_limit_check: company % has more than 30 quote templates', NEW."companyId" USING ERRCODE = '23514', CONSTRAINT = 'QuoteTemplate_limit_check';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "QuoteTemplate_limit_guard" AFTER INSERT ON "QuoteTemplate" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fieldwork_quote_template_limit"();
