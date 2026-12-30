-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "batchId" TEXT,
ADD COLUMN     "pricingMode" TEXT NOT NULL DEFAULT 'DOCUMENT';

-- AlterTable
ALTER TABLE "InvoiceLineItem" ADD COLUMN     "chargeId" TEXT;

-- AlterTable
ALTER TABLE "InvoiceVisit" ADD COLUMN     "chargeId" TEXT,
ADD COLUMN     "jobId" TEXT;

-- CreateTable
CREATE TABLE "InvoiceJob" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "propertyId" TEXT,
    "jobNumber" INTEGER,
    "serviceAddress" JSONB,
    "snapshotOrigin" TEXT NOT NULL,
    "subtotalCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceCharge" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "invoiceJobId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "claimKey" TEXT,
    "taxBps" INTEGER NOT NULL,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "subtotalCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceBatch" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicingReminderInvoice" (
    "companyId" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,

    CONSTRAINT "InvoicingReminderInvoice_pkey" PRIMARY KEY ("reminderId","invoiceId")
);

-- CreateIndex
CREATE INDEX "InvoiceJob_companyId_propertyId_idx" ON "InvoiceJob"("companyId", "propertyId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceJob_companyId_jobId_invoiceId_key" ON "InvoiceJob"("companyId", "jobId", "invoiceId");

-- CreateIndex
CREATE INDEX "InvoiceCharge_companyId_jobId_kind_periodStart_periodEnd_idx" ON "InvoiceCharge"("companyId", "jobId", "kind", "periodStart", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceCharge_companyId_claimKey_key" ON "InvoiceCharge"("companyId", "claimKey");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceBatch_companyId_idempotencyKey_key" ON "InvoiceBatch"("companyId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "InvoicingReminderInvoice_companyId_jobId_idx" ON "InvoicingReminderInvoice"("companyId", "jobId");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InvoiceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "InvoiceCharge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "InvoiceCharge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_invoiceJobId_fkey" FOREIGN KEY ("invoiceJobId") REFERENCES "InvoiceJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceBatch" ADD CONSTRAINT "InvoiceBatch_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminderInvoice" ADD CONSTRAINT "InvoicingReminderInvoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminderInvoice" ADD CONSTRAINT "InvoicingReminderInvoice_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "InvoicingReminder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicingReminderInvoice" ADD CONSTRAINT "InvoicingReminderInvoice_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Copy only facts present on an internally consistent historical invoice. The
-- prior schema permitted malformed scalar links; preserve those original rows,
-- but do not turn them into authorized membership or fabricated source evidence.
INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","propertyId","jobNumber","serviceAddress","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents","createdAt")
SELECT 'legacy_job_'||md5(i.id),i."companyId",i."clientId",i.id,i."jobId",i."propertyId",NULL,NULL,'LEGACY_UNKNOWN',i."subtotalCents",i."discountCents",i."taxCents",i."totalCents",i."createdAt"
FROM "Invoice" i JOIN "Job" j ON j.id=i."jobId" AND j."companyId"=i."companyId" AND j."clientId"=i."clientId"
JOIN "Client" c ON c.id=i."clientId" AND c."companyId"=i."companyId"
WHERE i."propertyId" IS NOT DISTINCT FROM j."propertyId" AND (i."propertyId" IS NULL OR EXISTS(SELECT 1 FROM "Property" p WHERE p.id=i."propertyId" AND p."companyId"=i."companyId" AND p."clientId"=i."clientId"));
INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","periodStart","periodEnd","subtotalCents","discountCents","taxCents","totalCents","createdAt")
SELECT 'legacy_charge_'||md5(i.id),i."companyId",i.id,m."jobId",m.id,CASE WHEN i."billingBasis"='FIXED_PERIOD' THEN 'FIXED_PERIOD' WHEN i."billingBasis"='PER_VISIT' THEN 'PER_VISIT' ELSE 'LEGACY' END,NULL,i."taxBps",i."periodStart",i."periodEnd",i."subtotalCents",i."discountCents",i."taxCents",i."totalCents",i."createdAt"
FROM "Invoice" i JOIN "InvoiceJob" m ON m."invoiceId"=i.id;
UPDATE "InvoiceLineItem" l SET "chargeId"=c.id FROM "InvoiceCharge" c WHERE c."invoiceId"=l."invoiceId";
UPDATE "InvoiceVisit" r SET "chargeId"=c.id,"jobId"=c."jobId" FROM "InvoiceCharge" c,"Visit" v
WHERE c."invoiceId"=r."invoiceId" AND c."companyId"=r."companyId" AND v.id=r."visitId" AND v."companyId"=c."companyId" AND v."jobId"=c."jobId";
INSERT INTO "InvoicingReminderInvoice" ("companyId","reminderId","jobId","invoiceId") SELECT r."companyId",r.id,r."jobId",r."invoiceId" FROM "InvoicingReminder" r JOIN "InvoiceJob" m ON m."companyId"=r."companyId" AND m."jobId"=r."jobId" AND m."invoiceId"=r."invoiceId" WHERE r.state='INVOICED';
DO $$ DECLARE n bigint; BEGIN SELECT count(*) INTO n FROM "Invoice" i WHERE i."jobId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "InvoiceJob" m WHERE m."invoiceId"=i.id); RAISE NOTICE 'Historical scalar invoices preserved without source enrollment: %',n; END $$;

CREATE UNIQUE INDEX "Invoice_company_client_id_key" ON "Invoice"("companyId","clientId",id);
CREATE UNIQUE INDEX "Job_company_client_id_key" ON "Job"("companyId","clientId",id);
CREATE UNIQUE INDEX "Property_company_client_id_key" ON "Property"("companyId","clientId",id);
CREATE UNIQUE INDEX "InvoiceJob_scope_id_key" ON "InvoiceJob"("companyId","invoiceId","jobId",id);
CREATE UNIQUE INDEX "InvoiceCharge_scope_id_key" ON "InvoiceCharge"("companyId","invoiceId","jobId",id);
CREATE UNIQUE INDEX "InvoiceCharge_invoice_id_key" ON "InvoiceCharge"("invoiceId",id);
CREATE UNIQUE INDEX "InvoiceBatch_company_id_key" ON "InvoiceBatch"("companyId",id);
CREATE UNIQUE INDEX "InvoicingReminder_scope_id_key" ON "InvoicingReminder"("companyId","jobId",id);
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_invoice_scope_fkey" FOREIGN KEY("companyId","clientId","invoiceId") REFERENCES "Invoice"("companyId","clientId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_job_scope_fkey" FOREIGN KEY("companyId","clientId","jobId") REFERENCES "Job"("companyId","clientId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_property_scope_fkey" FOREIGN KEY("companyId","clientId","propertyId") REFERENCES "Property"("companyId","clientId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_membership_scope_fkey" FOREIGN KEY("companyId","invoiceId","jobId","invoiceJobId") REFERENCES "InvoiceJob"("companyId","invoiceId","jobId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_charge_scope_fkey" FOREIGN KEY("invoiceId","chargeId") REFERENCES "InvoiceCharge"("invoiceId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_charge_scope_fkey" FOREIGN KEY("companyId","invoiceId","jobId","chargeId") REFERENCES "InvoiceCharge"("companyId","invoiceId","jobId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_visit_scope_fkey" FOREIGN KEY("companyId","jobId","visitId") REFERENCES "Visit"("companyId","jobId",id) ON DELETE RESTRICT;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_batch_scope_fkey" FOREIGN KEY("companyId","batchId") REFERENCES "InvoiceBatch"("companyId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceBatch" ADD CONSTRAINT "InvoiceBatch_actor_scope_fkey" FOREIGN KEY("companyId","actorId") REFERENCES "User"("companyId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminder" DROP CONSTRAINT "InvoicingReminder_company_invoice_fkey";
-- NOT VALID preserves any preexisting malformed scalar link without endorsing it.
-- PostgreSQL still enforces this foreign key for every new/changed row.
ALTER TABLE "InvoicingReminder" ADD CONSTRAINT "InvoicingReminder_membership_fkey" FOREIGN KEY("companyId","jobId","invoiceId") REFERENCES "InvoiceJob"("companyId","jobId","invoiceId") ON DELETE RESTRICT NOT VALID;
ALTER TABLE "InvoicingReminderInvoice" ADD CONSTRAINT "InvoicingReminderInvoice_reminder_scope_fkey" FOREIGN KEY("companyId","jobId","reminderId") REFERENCES "InvoicingReminder"("companyId","jobId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoicingReminderInvoice" ADD CONSTRAINT "InvoicingReminderInvoice_membership_fkey" FOREIGN KEY("companyId","jobId","invoiceId") REFERENCES "InvoiceJob"("companyId","jobId","invoiceId") ON DELETE RESTRICT;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_pricing_mode_check" CHECK(("pricingMode"='DOCUMENT' AND "batchId" IS NULL) OR ("pricingMode"='SOURCE_SUM' AND "batchId" IS NOT NULL AND "billingBasis" IS NULL));
ALTER TABLE "InvoiceVisit" ADD CONSTRAINT "InvoiceVisit_source_pair_check" CHECK(("chargeId" IS NULL AND "jobId" IS NULL) OR ("chargeId" IS NOT NULL AND "jobId" IS NOT NULL));
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_money_check" CHECK("subtotalCents">=0 AND "discountCents" BETWEEN 0 AND "subtotalCents" AND "taxCents">=0 AND "totalCents"::bigint="subtotalCents"::bigint-"discountCents"+"taxCents");
ALTER TABLE "InvoiceJob" ADD CONSTRAINT "InvoiceJob_snapshot_check" CHECK(("snapshotOrigin"='LEGACY_UNKNOWN' AND "jobNumber" IS NULL AND "serviceAddress" IS NULL) OR ("snapshotOrigin"='CREATION' AND "jobNumber" IS NOT NULL AND "jobNumber">0 AND ("serviceAddress" IS NULL OR jsonb_typeof("serviceAddress")='object')));
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_money_check" CHECK("subtotalCents">=0 AND "discountCents" BETWEEN 0 AND "subtotalCents" AND "taxCents">=0 AND "taxBps" BETWEEN 0 AND 10000 AND "totalCents"::bigint="subtotalCents"::bigint-"discountCents"+"taxCents");
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_kind_check" CHECK(kind IN ('WHOLE_JOB','PER_VISIT','FIXED_PERIOD','LEGACY') AND ((kind='WHOLE_JOB' AND "claimKey" IS NOT NULL AND "claimKey"='single:'||"jobId" AND "periodStart" IS NULL AND "periodEnd" IS NULL) OR (kind<>'WHOLE_JOB' AND "claimKey" IS NULL)));
ALTER TABLE "InvoiceCharge" ADD CONSTRAINT "InvoiceCharge_period_check" CHECK(("periodStart" IS NULL AND "periodEnd" IS NULL AND kind<>'FIXED_PERIOD') OR ("periodStart" IS NOT NULL AND "periodEnd" IS NOT NULL AND "periodStart"<"periodEnd"));
ALTER TABLE "InvoiceBatch" ADD CONSTRAINT "InvoiceBatch_request_check" CHECK(length("idempotencyKey") BETWEEN 8 AND 150 AND fingerprint ~ '^[a-f0-9]{64}$' AND jsonb_typeof(result)='object');

-- A deferred conservation guard permits transactional assembly but rejects a
-- committed SOURCE_SUM invoice with missing, inconsistent or cross-source sums.
-- Every level must reconcile exactly: lines -> charge subtotal, charges -> job
-- allocation, allocations -> invoice header. DOCUMENT invoices are unaffected.
CREATE FUNCTION fieldwork_check_invoice_sources(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE doc record; agg record; bad bigint;
BEGIN
 SELECT "pricingMode","subtotalCents","discountCents","taxCents","totalCents" INTO doc FROM "Invoice" WHERE id=target;
 IF NOT FOUND OR doc."pricingMode"<>'SOURCE_SUM' THEN RETURN; END IF;
 SELECT count(*) AS members,coalesce(sum("subtotalCents"),0) AS subtotal,coalesce(sum("discountCents"),0) AS discount,coalesce(sum("taxCents"),0) AS tax,coalesce(sum("totalCents"),0) AS total INTO agg FROM "InvoiceJob" WHERE "invoiceId"=target;
 IF agg.members=0 OR agg.subtotal<>doc."subtotalCents" OR agg.discount<>doc."discountCents" OR agg.tax<>doc."taxCents" OR agg.total<>doc."totalCents" THEN
  RAISE EXCEPTION 'Invoice_source_totals_check: source-sum invoice % does not equal its job allocations',target USING ERRCODE='23514',CONSTRAINT='Invoice_source_totals_check';
 END IF;
 SELECT count(*) INTO bad FROM "InvoiceJob" m CROSS JOIN LATERAL (SELECT count(*) AS charges,coalesce(sum(c."subtotalCents"),0) AS subtotal,coalesce(sum(c."discountCents"),0) AS discount,coalesce(sum(c."taxCents"),0) AS tax,coalesce(sum(c."totalCents"),0) AS total FROM "InvoiceCharge" c WHERE c."invoiceJobId"=m.id) s
  WHERE m."invoiceId"=target AND (s.charges=0 OR s.subtotal<>m."subtotalCents" OR s.discount<>m."discountCents" OR s.tax<>m."taxCents" OR s.total<>m."totalCents");
 IF bad>0 THEN
  RAISE EXCEPTION 'InvoiceJob_source_charges_check: an allocation on invoice % does not equal its charges',target USING ERRCODE='23514',CONSTRAINT='InvoiceJob_source_charges_check';
 END IF;
 SELECT count(*) INTO bad FROM "InvoiceLineItem" l WHERE l."invoiceId"=target AND l."chargeId" IS NULL;
 IF bad=0 THEN SELECT count(*) INTO bad FROM "InvoiceCharge" c WHERE c."invoiceId"=target AND c."subtotalCents"<>(SELECT coalesce(sum(l."totalCents"),0) FROM "InvoiceLineItem" l WHERE l."chargeId"=c.id); END IF;
 IF bad>0 THEN
  RAISE EXCEPTION 'InvoiceCharge_source_lines_check: lines on invoice % are unattributed or do not equal their charge',target USING ERRCODE='23514',CONSTRAINT='InvoiceCharge_source_lines_check';
 END IF;
END $$;
CREATE FUNCTION fieldwork_invoice_source_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 -- Branches keep each table's NEW/OLD field references apart.
 IF TG_TABLE_NAME='Invoice' THEN PERFORM fieldwork_check_invoice_sources(NEW.id);
 ELSIF TG_OP='DELETE' THEN PERFORM fieldwork_check_invoice_sources(OLD."invoiceId");
 ELSE
  PERFORM fieldwork_check_invoice_sources(NEW."invoiceId");
  IF TG_OP='UPDATE' AND OLD."invoiceId"<>NEW."invoiceId" THEN PERFORM fieldwork_check_invoice_sources(OLD."invoiceId"); END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Invoice_source_totals_guard" AFTER INSERT OR UPDATE OF "pricingMode","subtotalCents","discountCents","taxCents","totalCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();
CREATE CONSTRAINT TRIGGER "InvoiceJob_source_totals_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();
CREATE CONSTRAINT TRIGGER "InvoiceCharge_source_totals_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceCharge" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();
CREATE CONSTRAINT TRIGGER "InvoiceLineItem_source_totals_guard" AFTER INSERT OR UPDATE OR DELETE ON "InvoiceLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();
