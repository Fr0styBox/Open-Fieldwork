-- Named tax rates and groups (a group's rate is the sum of its rates), a company default tax, property custom taxes,
-- and the named tax snapshot on quotes, jobs and invoices. Existing documents keep custom rates. CreateEnum
CREATE TYPE "TaxKind" AS ENUM ('RATE', 'GROUP');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "defaultTaxId" TEXT;

-- AlterTable
ALTER TABLE "Property" ADD COLUMN     "taxId" TEXT;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "taxComponents" JSONB,
ADD COLUMN     "taxName" TEXT;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "taxComponents" JSONB,
ADD COLUMN     "taxName" TEXT;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "taxComponents" JSONB,
ADD COLUMN     "taxName" TEXT;

-- CreateTable
CREATE TABLE "Tax" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "TaxKind" NOT NULL,
    "rateBps" INTEGER,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tax_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxGroupMember" (
    "companyId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "rateId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "TaxGroupMember_pkey" PRIMARY KEY ("groupId","rateId")
);

-- CreateIndex
CREATE INDEX "Tax_companyId_idx" ON "Tax"("companyId");

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_defaultTaxId_fkey" FOREIGN KEY ("defaultTaxId") REFERENCES "Tax"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_taxId_fkey" FOREIGN KEY ("taxId") REFERENCES "Tax"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tax" ADD CONSTRAINT "Tax_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxGroupMember" ADD CONSTRAINT "TaxGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Tax"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxGroupMember" ADD CONSTRAINT "TaxGroupMember_rateId_fkey" FOREIGN KEY ("rateId") REFERENCES "Tax"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- SQL-only invariants.
-- Every reference to a tax stays inside the company.
CREATE UNIQUE INDEX "Tax_companyId_id_key" ON "Tax" ("companyId", id);
ALTER TABLE "TaxGroupMember" ADD CONSTRAINT "TaxGroupMember_group_scope_fkey" FOREIGN KEY ("companyId", "groupId") REFERENCES "Tax"("companyId", id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaxGroupMember" ADD CONSTRAINT "TaxGroupMember_rate_scope_fkey" FOREIGN KEY ("companyId", "rateId") REFERENCES "Tax"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Company" ADD CONSTRAINT "Company_default_tax_scope_fkey" FOREIGN KEY (id, "defaultTaxId") REFERENCES "Tax"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Property" ADD CONSTRAINT "Property_tax_scope_fkey" FOREIGN KEY ("companyId", "taxId") REFERENCES "Tax"("companyId", id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- A rate has a percentage; a group takes the sum of its members. Names are trimmed and unique among active taxes.
ALTER TABLE "Tax" ADD CONSTRAINT "Tax_kind_check" CHECK ((kind::text = 'RATE' AND "rateBps" IS NOT NULL AND "rateBps" BETWEEN 0 AND 10000) OR (kind::text = 'GROUP' AND "rateBps" IS NULL));
ALTER TABLE "Tax" ADD CONSTRAINT "Tax_name_check" CHECK (length(name) BETWEEN 1 AND 60 AND name = btrim(name));
CREATE UNIQUE INDEX "Tax_active_name_key" ON "Tax" ("companyId", lower(name)) WHERE NOT archived;
ALTER TABLE "TaxGroupMember" ADD CONSTRAINT "TaxGroupMember_position_check" CHECK (position BETWEEN 0 AND 19 AND "groupId" <> "rateId");

-- Groups hold active rates; archived taxes cannot be newly used, and a tax in use cannot be archived.
CREATE OR REPLACE FUNCTION "fieldwork_tax_member_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Tax" WHERE id = NEW."groupId" AND kind::text = 'GROUP') THEN
    RAISE EXCEPTION 'Tax_group_member_check: % is not a tax group', NEW."groupId" USING ERRCODE = '23514', CONSTRAINT = 'Tax_group_member_check';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Tax" WHERE id = NEW."rateId" AND kind::text = 'RATE' AND NOT archived) THEN
    RAISE EXCEPTION 'Tax_group_member_check: % is not an active tax rate', NEW."rateId" USING ERRCODE = '23514', CONSTRAINT = 'Tax_group_member_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "TaxGroupMember_guard" BEFORE INSERT OR UPDATE ON "TaxGroupMember" FOR EACH ROW EXECUTE FUNCTION "fieldwork_tax_member_guard"();

-- The trigger argument names the column holding the tax (defaultTaxId on Company, taxId on Property).
CREATE OR REPLACE FUNCTION "fieldwork_tax_use_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE chosen text; previous text;
BEGIN
  chosen := to_jsonb(NEW) ->> TG_ARGV[0];
  previous := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> TG_ARGV[0] END;
  IF chosen IS NOT NULL AND chosen IS DISTINCT FROM previous
     AND EXISTS (SELECT 1 FROM "Tax" WHERE id = chosen AND archived) THEN
    RAISE EXCEPTION 'Tax_archived_use_check: archived tax % cannot be chosen', chosen USING ERRCODE = '23514', CONSTRAINT = 'Tax_archived_use_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Company_tax_use_guard" BEFORE INSERT OR UPDATE OF "defaultTaxId" ON "Company" FOR EACH ROW EXECUTE FUNCTION "fieldwork_tax_use_guard"('defaultTaxId');
CREATE TRIGGER "Property_tax_use_guard" BEFORE INSERT OR UPDATE OF "taxId" ON "Property" FOR EACH ROW EXECUTE FUNCTION "fieldwork_tax_use_guard"('taxId');

CREATE OR REPLACE FUNCTION "fieldwork_tax_archive_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.archived AND NOT OLD.archived AND (
    EXISTS (SELECT 1 FROM "Company" WHERE "defaultTaxId" = NEW.id)
    OR EXISTS (SELECT 1 FROM "Property" WHERE "taxId" = NEW.id)
    OR EXISTS (SELECT 1 FROM "TaxGroupMember" m JOIN "Tax" g ON g.id = m."groupId" WHERE m."rateId" = NEW.id AND NOT g.archived)) THEN
    RAISE EXCEPTION 'Tax_in_use_check: tax % is the default, a property tax or part of an active group', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Tax_in_use_check';
  END IF;
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Tax_kind_change_check: a tax keeps its kind' USING ERRCODE = '23514', CONSTRAINT = 'Tax_kind_change_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Tax_archive_guard" BEFORE UPDATE ON "Tax" FOR EACH ROW EXECUTE FUNCTION "fieldwork_tax_archive_guard"();

-- Document snapshots: a named tax lists 1-10 components {name, rateBps} whose rates add up to the document's taxBps.
CREATE OR REPLACE FUNCTION "fieldwork_tax_components_valid"(components jsonb, total integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(components) = 'array'
    AND jsonb_array_length(components) BETWEEN 1 AND 10
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(components) AS item
      WHERE NOT (jsonb_typeof(item) = 'object'
        AND (SELECT count(*) FROM jsonb_object_keys(item)) = 2
        AND jsonb_typeof(item->'name') = 'string' AND length(item->>'name') BETWEEN 1 AND 60
        AND jsonb_typeof(item->'rateBps') = 'number' AND (item->>'rateBps') ~ '^[0-9]+$' AND (item->>'rateBps')::integer BETWEEN 0 AND 10000))
    AND (SELECT sum((item->>'rateBps')::integer) FROM jsonb_array_elements(components) AS item) = total
$$;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_tax_snapshot_check" CHECK (("taxName" IS NULL) = ("taxComponents" IS NULL) AND ("taxName" IS NULL OR (length("taxName") BETWEEN 1 AND 60 AND "fieldwork_tax_components_valid"("taxComponents", "taxBps"))));
ALTER TABLE "Job" ADD CONSTRAINT "Job_tax_snapshot_check" CHECK (("taxName" IS NULL) = ("taxComponents" IS NULL) AND ("taxName" IS NULL OR (length("taxName") BETWEEN 1 AND 60 AND "fieldwork_tax_components_valid"("taxComponents", "taxBps"))));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_tax_snapshot_check" CHECK (("taxName" IS NULL) = ("taxComponents" IS NULL) AND ("taxName" IS NULL OR (length("taxName") BETWEEN 1 AND 60 AND "fieldwork_tax_components_valid"("taxComponents", "taxBps"))));

-- Corrective replacement of the quote acceptance guard (as last replaced by migration 024): the named tax the client accepted
-- is frozen with the other terms while an acceptance stands.
CREATE OR REPLACE FUNCTION "fieldwork_quote_acceptance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE standing boolean;
BEGIN
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."discountBps", NEW."taxBps", NEW."taxName", NEW."taxComponents", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW.description, NEW."clientId", NEW."clientMessage", NEW.disclaimer)
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."discountBps", OLD."taxBps", OLD."taxName", OLD."taxComponents", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD.description, OLD."clientId", OLD."clientMessage", OLD.disclaimer) THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;
