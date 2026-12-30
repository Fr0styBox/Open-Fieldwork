-- Company and applicator license numbers, a chemicals list with tank mixtures, and chemical treatments recorded for
-- clients (where, which job, who and when, what and how, weather).

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "chemicalLicenseNo" TEXT,
ADD COLUMN     "chemicalTrackingEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "chemicalLicenseNo" TEXT;

-- CreateTable
CREATE TABLE "Chemical" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "registrationNo" TEXT,
    "defaultPest" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Chemical_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TankMixture" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TankMixture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TankMixtureItem" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "mixtureId" TEXT NOT NULL,
    "chemicalId" TEXT NOT NULL,
    "concentration" TEXT,
    "position" INTEGER NOT NULL,

    CONSTRAINT "TankMixtureItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChemicalTreatment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "propertyId" TEXT,
    "jobId" TEXT,
    "applicatorId" TEXT,
    "applicatorLicenseNo" TEXT,
    "companyLicenseNo" TEXT,
    "appliedOn" TEXT NOT NULL,
    "startTime" TEXT,
    "endTime" TEXT,
    "targetedPest" TEXT,
    "totalApplied" TEXT,
    "units" TEXT,
    "applicationArea" TEXT,
    "applicationRate" TEXT,
    "windDirection" TEXT,
    "windVelocity" TEXT,
    "temperature" TEXT,
    "apparatusInfo" TEXT,
    "notes" TEXT,
    "recordedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,

    CONSTRAINT "ChemicalTreatment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChemicalTreatmentItem" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "treatmentId" TEXT NOT NULL,
    "chemicalId" TEXT,
    "name" TEXT NOT NULL,
    "registrationNo" TEXT,
    "concentration" TEXT,
    "position" INTEGER NOT NULL,

    CONSTRAINT "ChemicalTreatmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Chemical_companyId_idx" ON "Chemical"("companyId");

-- CreateIndex
CREATE INDEX "TankMixture_companyId_idx" ON "TankMixture"("companyId");

-- CreateIndex
CREATE INDEX "TankMixtureItem_companyId_chemicalId_idx" ON "TankMixtureItem"("companyId", "chemicalId");

-- CreateIndex
CREATE UNIQUE INDEX "TankMixtureItem_mixtureId_position_key" ON "TankMixtureItem"("mixtureId", "position");

-- CreateIndex
CREATE INDEX "ChemicalTreatment_companyId_appliedOn_idx" ON "ChemicalTreatment"("companyId", "appliedOn");

-- CreateIndex
CREATE INDEX "ChemicalTreatment_companyId_clientId_idx" ON "ChemicalTreatment"("companyId", "clientId");

-- CreateIndex
CREATE INDEX "ChemicalTreatmentItem_companyId_chemicalId_idx" ON "ChemicalTreatmentItem"("companyId", "chemicalId");

-- CreateIndex
CREATE UNIQUE INDEX "ChemicalTreatmentItem_treatmentId_position_key" ON "ChemicalTreatmentItem"("treatmentId", "position");

-- AddForeignKey
ALTER TABLE "Chemical" ADD CONSTRAINT "Chemical_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TankMixture" ADD CONSTRAINT "TankMixture_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TankMixtureItem" ADD CONSTRAINT "TankMixtureItem_mixtureId_fkey" FOREIGN KEY ("mixtureId") REFERENCES "TankMixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TankMixtureItem" ADD CONSTRAINT "TankMixtureItem_chemicalId_fkey" FOREIGN KEY ("chemicalId") REFERENCES "Chemical"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_applicatorId_fkey" FOREIGN KEY ("applicatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatmentItem" ADD CONSTRAINT "ChemicalTreatmentItem_treatmentId_fkey" FOREIGN KEY ("treatmentId") REFERENCES "ChemicalTreatment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemicalTreatmentItem" ADD CONSTRAINT "ChemicalTreatmentItem_chemicalId_fkey" FOREIGN KEY ("chemicalId") REFERENCES "Chemical"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
-- Keys for company-scoped references, and names unique per company ignoring case.
CREATE UNIQUE INDEX "Chemical_company_id_key" ON "Chemical"("companyId", id);
CREATE UNIQUE INDEX "TankMixture_company_id_key" ON "TankMixture"("companyId", id);
CREATE UNIQUE INDEX "ChemicalTreatment_company_id_key" ON "ChemicalTreatment"("companyId", id);
CREATE UNIQUE INDEX "Chemical_company_name_key" ON "Chemical"("companyId", lower("name"));
CREATE UNIQUE INDEX "TankMixture_company_name_key" ON "TankMixture"("companyId", lower("name"));
-- License numbers: trimmed, 1–60 characters, or none.
ALTER TABLE "Company" ADD CONSTRAINT "Company_chemical_license_check" CHECK ("chemicalLicenseNo" IS NULL OR (length("chemicalLicenseNo") BETWEEN 1 AND 60 AND "chemicalLicenseNo" = btrim("chemicalLicenseNo")));
ALTER TABLE "User" ADD CONSTRAINT "User_chemical_license_check" CHECK ("chemicalLicenseNo" IS NULL OR (length("chemicalLicenseNo") BETWEEN 1 AND 60 AND "chemicalLicenseNo" = btrim("chemicalLicenseNo")));
-- Chemicals and mixtures: trimmed names of 1–120 characters; optional text is never empty.
ALTER TABLE "Chemical" ADD CONSTRAINT "Chemical_content_check" CHECK (
  length("name") BETWEEN 1 AND 120 AND "name" = btrim("name")
  AND coalesce(length("registrationNo"), 1) BETWEEN 1 AND 60 AND coalesce(length("defaultPest"), 1) BETWEEN 1 AND 120);
ALTER TABLE "TankMixture" ADD CONSTRAINT "TankMixture_content_check" CHECK (length("name") BETWEEN 1 AND 120 AND "name" = btrim("name"));
ALTER TABLE "TankMixtureItem" ADD CONSTRAINT "TankMixtureItem_content_check" CHECK ("position" BETWEEN 0 AND 19 AND coalesce(length("concentration"), 1) BETWEEN 1 AND 60);
ALTER TABLE "TankMixtureItem" ADD CONSTRAINT "TankMixtureItem_mixture_scope_fkey" FOREIGN KEY ("companyId", "mixtureId") REFERENCES "TankMixture"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "TankMixtureItem" ADD CONSTRAINT "TankMixtureItem_chemical_scope_fkey" FOREIGN KEY ("companyId", "chemicalId") REFERENCES "Chemical"("companyId", id) ON DELETE RESTRICT;
-- A treatment: a company-local date with optional times in order, bounded text, and a removal that names who removed it.
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_content_check" CHECK (
  "appliedOn" ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
  AND ("startTime" IS NULL OR "startTime" ~ '^([01]\d|2[0-3]):[0-5]\d$')
  AND ("endTime" IS NULL OR "endTime" ~ '^([01]\d|2[0-3]):[0-5]\d$')
  AND ("startTime" IS NULL OR "endTime" IS NULL OR "endTime" >= "startTime")
  AND coalesce(length("applicatorLicenseNo"), 1) BETWEEN 1 AND 60 AND coalesce(length("companyLicenseNo"), 1) BETWEEN 1 AND 60
  AND coalesce(length("targetedPest"), 1) BETWEEN 1 AND 120 AND coalesce(length("totalApplied"), 1) BETWEEN 1 AND 60
  AND coalesce(length("units"), 1) BETWEEN 1 AND 60 AND coalesce(length("applicationArea"), 1) BETWEEN 1 AND 120
  AND coalesce(length("applicationRate"), 1) BETWEEN 1 AND 120 AND coalesce(length("windDirection"), 1) BETWEEN 1 AND 60
  AND coalesce(length("windVelocity"), 1) BETWEEN 1 AND 60 AND coalesce(length("temperature"), 1) BETWEEN 1 AND 60
  AND coalesce(length("apparatusInfo"), 1) BETWEEN 1 AND 5000 AND coalesce(length("notes"), 1) BETWEEN 1 AND 5000
  AND ("deletedAt" IS NULL) = ("deletedById" IS NULL));
-- The client, service address and job belong together and to the company; the applicator, recorder and remover too.
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_property_scope_fkey" FOREIGN KEY ("companyId", "clientId", "propertyId") REFERENCES "Property"("companyId", "clientId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_job_scope_fkey" FOREIGN KEY ("companyId", "clientId", "jobId") REFERENCES "Job"("companyId", "clientId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_applicator_scope_fkey" FOREIGN KEY ("companyId", "applicatorId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatment" ADD CONSTRAINT "ChemicalTreatment_remover_scope_fkey" FOREIGN KEY ("companyId", "deletedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;
ALTER TABLE "ChemicalTreatmentItem" ADD CONSTRAINT "ChemicalTreatmentItem_content_check" CHECK (
  "position" BETWEEN 0 AND 19 AND length("name") BETWEEN 1 AND 120 AND "name" = btrim("name")
  AND coalesce(length("registrationNo"), 1) BETWEEN 1 AND 60 AND coalesce(length("concentration"), 1) BETWEEN 1 AND 60);
ALTER TABLE "ChemicalTreatmentItem" ADD CONSTRAINT "ChemicalTreatmentItem_treatment_scope_fkey" FOREIGN KEY ("companyId", "treatmentId") REFERENCES "ChemicalTreatment"("companyId", id) ON DELETE CASCADE;
ALTER TABLE "ChemicalTreatmentItem" ADD CONSTRAINT "ChemicalTreatmentItem_chemical_scope_fkey" FOREIGN KEY ("companyId", "chemicalId") REFERENCES "Chemical"("companyId", id) ON DELETE RESTRICT;
-- Records may be required for years: a treatment is never deleted, and a removed treatment (and its chemicals) never changes.
CREATE FUNCTION "fieldwork_chemical_treatment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: chemical treatment % cannot be deleted', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  IF OLD."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: removed chemical treatment % cannot be changed', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ChemicalTreatment_retention_guard" BEFORE UPDATE OR DELETE ON "ChemicalTreatment" FOR EACH ROW EXECUTE FUNCTION "fieldwork_chemical_treatment_guard"();
CREATE FUNCTION "fieldwork_chemical_treatment_item_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ChemicalTreatment" WHERE id IN (NEW."treatmentId", OLD."treatmentId") AND "deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: chemicals of a removed treatment cannot be changed'
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER "ChemicalTreatmentItem_retention_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ChemicalTreatmentItem" FOR EACH ROW EXECUTE FUNCTION "fieldwork_chemical_treatment_item_guard"();
