-- What a client owed before the business started using Open Fieldwork. It is outstanding on the client's account
-- (billing, statements, the client balance report) until removed, and deposits on account net against it. Recorded
-- once, never edited; removing it keeps the row (removedAt, removedById) so the audit trail and earlier statements
-- stay explainable.

CREATE TABLE "ClientInitialBalance" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "details" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedAt" TIMESTAMP(3),
  "removedById" TEXT,
  CONSTRAINT "ClientInitialBalance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClientInitialBalance_record_check" CHECK (
    "amountCents" BETWEEN 1 AND 100000000
    AND ("details" IS NULL OR (length(btrim("details")) BETWEEN 1 AND 500 AND "details" = btrim("details")))
    AND length("idempotencyKey") BETWEEN 8 AND 150
    AND (("removedAt" IS NULL) = ("removedById" IS NULL))
  )
);

CREATE UNIQUE INDEX "ClientInitialBalance_companyId_idempotencyKey_key" ON "ClientInitialBalance"("companyId", "idempotencyKey");
CREATE INDEX "ClientInitialBalance_companyId_clientId_idx" ON "ClientInitialBalance"("companyId", "clientId");

ALTER TABLE "ClientInitialBalance" ADD CONSTRAINT "ClientInitialBalance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientInitialBalance" ADD CONSTRAINT "ClientInitialBalance_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Scope keys: the client and both people belong to the balance's company.
ALTER TABLE "ClientInitialBalance" ADD CONSTRAINT "ClientInitialBalance_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientInitialBalance" ADD CONSTRAINT "ClientInitialBalance_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientInitialBalance" ADD CONSTRAINT "ClientInitialBalance_remover_scope_fkey" FOREIGN KEY ("companyId", "removedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT;

-- At most one standing initial balance per client is the API's rule (a merge may bring a second; both then count).
-- Append-only: the only change is removing it once, or a sanctioned client merge (migration 070) moving it.
CREATE FUNCTION "fieldwork_initial_balance_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ClientInitialBalance_append_only: initial balances are removed, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."removedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'ClientInitialBalance_append_only: a new initial balance cannot be removed' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."removedAt" IS NOT NULL OR NEW."removedAt" IS NULL
     OR (to_jsonb(NEW) - 'removedAt' - 'removedById') <> (to_jsonb(OLD) - 'removedAt' - 'removedById') THEN
    RAISE EXCEPTION 'ClientInitialBalance_append_only: an initial balance only changes by being removed once' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "ClientInitialBalance_append_only_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ClientInitialBalance"
  FOR EACH ROW EXECUTE FUNCTION "fieldwork_initial_balance_guard"();
