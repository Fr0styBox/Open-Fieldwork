-- CreateTable
CREATE TABLE "InvoiceDelivery" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "attachPdf" BOOLEAN NOT NULL DEFAULT false,
    "labelFormat" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceDeliveryItem" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "statusBefore" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "outboxEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceDeliveryItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDelivery_companyId_idempotencyKey_key" ON "InvoiceDelivery"("companyId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDeliveryItem_outboxEventId_key" ON "InvoiceDeliveryItem"("outboxEventId");

-- CreateIndex
CREATE INDEX "InvoiceDeliveryItem_companyId_invoiceId_idx" ON "InvoiceDeliveryItem"("companyId", "invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDeliveryItem_deliveryId_invoiceId_key" ON "InvoiceDeliveryItem"("deliveryId", "invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDeliveryItem_deliveryId_position_key" ON "InvoiceDeliveryItem"("deliveryId", "position");

-- AddForeignKey
ALTER TABLE "InvoiceDelivery" ADD CONSTRAINT "InvoiceDelivery_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "InvoiceDelivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "OutboxEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- SQL-only invariants. Prisma cannot express these; never regenerate this schema with db push or migrate dev.
CREATE UNIQUE INDEX "InvoiceDelivery_company_id_method_key" ON "InvoiceDelivery"("companyId",id,method);
ALTER TABLE "InvoiceDelivery" ADD CONSTRAINT "InvoiceDelivery_actor_scope_fkey" FOREIGN KEY("companyId","actorId") REFERENCES "User"("companyId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceDelivery" ADD CONSTRAINT "InvoiceDelivery_method_check" CHECK((method='EMAIL' AND "labelFormat" IS NULL) OR (method='PRINT' AND NOT "attachPdf" AND "labelFormat" IN ('AVERY_5160','AVERY_7160','ENVELOPE_10')));
ALTER TABLE "InvoiceDelivery" ADD CONSTRAINT "InvoiceDelivery_record_check" CHECK(char_length("idempotencyKey") BETWEEN 8 AND 150 AND fingerprint ~ '^[a-f0-9]{64}$' AND jsonb_typeof(result)='object');
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_delivery_scope_fkey" FOREIGN KEY("companyId","deliveryId","method") REFERENCES "InvoiceDelivery"("companyId",id,method) ON DELETE RESTRICT;
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_invoice_scope_fkey" FOREIGN KEY("companyId","clientId","invoiceId") REFERENCES "Invoice"("companyId","clientId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_outbox_scope_fkey" FOREIGN KEY("companyId","outboxEventId") REFERENCES "OutboxEvent"("companyId",id) ON DELETE RESTRICT;
ALTER TABLE "InvoiceDeliveryItem" ADD CONSTRAINT "InvoiceDeliveryItem_outcome_check" CHECK(
  position BETWEEN 0 AND 99
  AND "statusBefore" IN ('DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID')
  AND ((method='EMAIL' AND outcome IN ('ISSUED_AND_QUEUED','QUEUED','SKIPPED')) OR (method='PRINT' AND outcome IN ('PRINTED','SKIPPED')))
  AND ((outcome='SKIPPED') = (reason IS NOT NULL))
  AND ((outcome IN ('ISSUED_AND_QUEUED','QUEUED')) = ("outboxEventId" IS NOT NULL))
  AND (outcome<>'ISSUED_AND_QUEUED' OR "statusBefore"='DRAFT')
  AND (outcome NOT IN ('QUEUED','PRINTED') OR "statusBefore" IN ('ISSUED','PARTIALLY_PAID'))
  AND (reason IS NULL OR reason ~ '^[A-Z_]{3,60}$'));
CREATE FUNCTION "invoice_delivery_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Invoice delivery records are append-only' USING ERRCODE = '55000', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END $$;
CREATE TRIGGER "InvoiceDelivery_append_only" BEFORE UPDATE OR DELETE ON "InvoiceDelivery" FOR EACH ROW EXECUTE FUNCTION "invoice_delivery_append_only"();
CREATE TRIGGER "InvoiceDeliveryItem_append_only" BEFORE UPDATE OR DELETE ON "InvoiceDeliveryItem" FOR EACH ROW EXECUTE FUNCTION "invoice_delivery_append_only"();
