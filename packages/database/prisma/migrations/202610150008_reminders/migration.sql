-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "invoiceRemindersEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quoteFollowupsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ClientContact" ADD COLUMN     "invoiceRemindersEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quoteFollowupsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ReminderSettings" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "timeZone" TEXT NOT NULL,
    "rules" JSONB NOT NULL,
    "reconcilePending" BOOLEAN NOT NULL DEFAULT false,
    "reconcileVersion" INTEGER NOT NULL DEFAULT 1,
    "reconcileCursor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReminderSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderEpisode" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "quoteId" TEXT,
    "invoiceId" TEXT,
    "originalOutboxId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "timeZone" TEXT NOT NULL,
    "originalRecipients" JSONB NOT NULL,
    "acceptedRecipients" JSONB,
    "capturedAt" TIMESTAMP(3),
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReminderEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderOccurrence" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "checkAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueLocal" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "rule" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "reason" TEXT,
    "userCanceled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "outboxId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReminderOccurrence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderAttempt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "outboxId" TEXT NOT NULL,
    "leaseToken" TEXT NOT NULL,
    "authorizedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "recipients" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "documentStatus" TEXT NOT NULL,
    "balanceCents" INTEGER NOT NULL,
    "result" TEXT NOT NULL DEFAULT 'AUTHORIZED',
    "error" TEXT,

    CONSTRAINT "ReminderAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderMutation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReminderMutation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReminderSettings_companyId_key" ON "ReminderSettings"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderEpisode_originalOutboxId_key" ON "ReminderEpisode"("originalOutboxId");

-- CreateIndex
CREATE INDEX "ReminderEpisode_companyId_quoteId_supersededAt_idx" ON "ReminderEpisode"("companyId", "quoteId", "supersededAt");

-- CreateIndex
CREATE INDEX "ReminderEpisode_companyId_invoiceId_supersededAt_idx" ON "ReminderEpisode"("companyId", "invoiceId", "supersededAt");

-- CreateIndex
CREATE INDEX "ReminderEpisode_companyId_id_idx" ON "ReminderEpisode"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderOccurrence_outboxId_key" ON "ReminderOccurrence"("outboxId");

-- CreateIndex
CREATE INDEX "ReminderOccurrence_state_dueAt_idx" ON "ReminderOccurrence"("state", "dueAt");

-- CreateIndex
CREATE INDEX "ReminderOccurrence_state_checkAfter_idx" ON "ReminderOccurrence"("state", "checkAfter");

-- CreateIndex
CREATE INDEX "ReminderOccurrence_companyId_dueAt_idx" ON "ReminderOccurrence"("companyId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderOccurrence_episodeId_slot_key" ON "ReminderOccurrence"("episodeId", "slot");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderAttempt_leaseToken_key" ON "ReminderAttempt"("leaseToken");

-- CreateIndex
CREATE INDEX "ReminderAttempt_companyId_occurrenceId_authorizedAt_idx" ON "ReminderAttempt"("companyId", "occurrenceId", "authorizedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderMutation_companyId_key_key" ON "ReminderMutation"("companyId", "key");

-- AddForeignKey
ALTER TABLE "ReminderSettings" ADD CONSTRAINT "ReminderSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_originalOutboxId_fkey" FOREIGN KEY ("originalOutboxId") REFERENCES "OutboxEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "ReminderEpisode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "OutboxEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "ReminderOccurrence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "OutboxEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderMutation" ADD CONSTRAINT "ReminderMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing sends/outbox history remain untouched: legacy recipient evidence is
-- unknown. Only future real send transactions create episodes and occurrences.
CREATE UNIQUE INDEX "ReminderEpisode_current_quote" ON "ReminderEpisode"("companyId", "quoteId") WHERE "supersededAt" IS NULL AND "quoteId" IS NOT NULL;
CREATE UNIQUE INDEX "ReminderEpisode_current_invoice" ON "ReminderEpisode"("companyId", "invoiceId") WHERE "supersededAt" IS NULL AND "invoiceId" IS NOT NULL;
ALTER TABLE "ReminderSettings" ADD CONSTRAINT "ReminderSettings_state_check" CHECK (
  "version" > 0 AND "reconcileVersion" > 0 AND "reconcileVersion" <= "version" AND length("timeZone") > 0 AND
  COALESCE(jsonb_typeof("rules") = 'object' AND jsonb_typeof("rules"->'quoteRules') = 'array' AND jsonb_array_length("rules"->'quoteRules') = 2 AND jsonb_typeof("rules"->'invoiceRules') = 'array' AND jsonb_array_length("rules"->'invoiceRules') = 2, false));
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_state_check" CHECK (
  "version" > 0 AND length("timeZone") > 0 AND
  (("kind" = 'QUOTE' AND "quoteId" IS NOT NULL AND "invoiceId" IS NULL) OR ("kind" = 'INVOICE' AND "invoiceId" IS NOT NULL AND "quoteId" IS NULL)) AND
  jsonb_typeof("originalRecipients") = 'array' AND
  (("acceptedRecipients" IS NULL AND "capturedAt" IS NULL) OR ("acceptedRecipients" IS NOT NULL AND "capturedAt" IS NOT NULL AND jsonb_typeof("acceptedRecipients") = 'array' AND jsonb_array_length("acceptedRecipients") > 0)));
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_state_check" CHECK (
  "slot" IN (1,2) AND "version" > 0 AND "configVersion" > 0 AND length("timeZone") > 0 AND
  "state" IN ('SCHEDULED','QUEUED','DELIVERED_LOCAL','FAILED','NEEDS_CONFIGURATION','CANCELED','SKIPPED') AND
  (NOT "userCanceled" OR "state" = 'CANCELED') AND
  (("state" = 'DELIVERED_LOCAL' AND "deliveredAt" IS NOT NULL AND "outboxId" IS NOT NULL) OR ("state" <> 'DELIVERED_LOCAL' AND "deliveredAt" IS NULL)) AND
  ("state" NOT IN ('QUEUED','FAILED','NEEDS_CONFIGURATION') OR "outboxId" IS NOT NULL) AND
  ("state" <> 'SCHEDULED' OR "outboxId" IS NULL) AND
  COALESCE(jsonb_typeof("rule") = 'object' AND ("rule"->>'slot')::integer = "slot" AND jsonb_typeof("rule"->'enabled') = 'boolean' AND ("rule"->>'daysAfter')::integer BETWEEN 0 AND 90, false));
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_state_check" CHECK (
  "result" IN ('AUTHORIZED','DELIVERED_LOCAL','FAILED') AND "balanceCents" >= 0 AND
  jsonb_typeof("recipients") = 'array' AND jsonb_array_length("recipients") > 0 AND
  length("subject") BETWEEN 1 AND 1000 AND "subject" !~ E'[\\r\\n]' AND length("body") BETWEEN 1 AND 20000 AND
  (("result" = 'AUTHORIZED' AND "finishedAt" IS NULL) OR ("result" <> 'AUTHORIZED' AND "finishedAt" IS NOT NULL)));

-- Composite ownership constraints prevent cross-company graph construction even
-- through direct database writes; API relationship checks remain explicit.
CREATE UNIQUE INDEX "Quote_company_id_reminder_owner" ON "Quote"("companyId","id");
CREATE UNIQUE INDEX "Invoice_company_id_reminder_owner" ON "Invoice"("companyId","id");
CREATE UNIQUE INDEX "OutboxEvent_company_id_reminder_owner" ON "OutboxEvent"("companyId","id");
CREATE UNIQUE INDEX "ReminderEpisode_company_id_owner" ON "ReminderEpisode"("companyId","id");
CREATE UNIQUE INDEX "ReminderOccurrence_company_id_owner" ON "ReminderOccurrence"("companyId","id");
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_quote_owner" FOREIGN KEY ("companyId","quoteId") REFERENCES "Quote"("companyId","id");
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_invoice_owner" FOREIGN KEY ("companyId","invoiceId") REFERENCES "Invoice"("companyId","id");
ALTER TABLE "ReminderEpisode" ADD CONSTRAINT "ReminderEpisode_outbox_owner" FOREIGN KEY ("companyId","originalOutboxId") REFERENCES "OutboxEvent"("companyId","id");
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_episode_owner" FOREIGN KEY ("companyId","episodeId") REFERENCES "ReminderEpisode"("companyId","id");
ALTER TABLE "ReminderOccurrence" ADD CONSTRAINT "ReminderOccurrence_outbox_owner" FOREIGN KEY ("companyId","outboxId") REFERENCES "OutboxEvent"("companyId","id");
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_occurrence_owner" FOREIGN KEY ("companyId","occurrenceId") REFERENCES "ReminderOccurrence"("companyId","id");
ALTER TABLE "ReminderAttempt" ADD CONSTRAINT "ReminderAttempt_outbox_owner" FOREIGN KEY ("companyId","outboxId") REFERENCES "OutboxEvent"("companyId","id");
